
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { SETTINGS_SPEC, SETTINGS_DEFAULTS } from './settings-spec.js'

const revisionKey = randomBytes(32)
const { GALGAME_WEB_PORT: defaultWebPort, ...fileDefaults } = SETTINGS_DEFAULTS

function webPort(value, minimum = 1) {
  const text = String(value ?? '').trim()
  const number = Number(text)
  return /^\d{1,5}$/.test(text) && number >= minimum && number <= 65535 ? String(number) : undefined
}

const SETTINGS_DIR = 'savedata'
const SETTINGS_FILE = 'settings.json'
const LEGACY_DIALOGUE_COLORS = {
  GALGAME_COLOR_DIALOGUE: '#1b1626',
  GALGAME_COLOR_UNREAD: '#f6efe4',
  GALGAME_COLOR_READ: '#bfb6a8',
  GALGAME_COLOR_VIEWPOINT: '#F5DFB6',
}

export function settingsPath(root) {
  return path.join(root, SETTINGS_DIR, SETTINGS_FILE)
}

function cleanValues(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, value] of Object.entries(raw)) {
    if (!/^GALGAME_[A-Z0-9_]+$/.test(key)) continue
    if (value === null || value === undefined) continue
    out[key] = String(value)
  }
  return out
}

function kindOf(key, defaultValue) {
  const value = String(defaultValue ?? '')
  if (value === '0' || value === '1') return 'switch'
  if (key.endsWith('KEY')) return 'secret'
  if (key.endsWith('ENDPOINT')) return 'url'
  if (/^-?\d+(\.\d+)?$/.test(value)) return 'number'
  return 'text'
}

export function buildGroups(values) {
  const mapItem = (item) => ({
    key: item.key,
    label: item.label,
    hint: item.hint ?? '',
    value: values[item.key] ?? item.default,
    default: item.default,
    kind: item.type || kindOf(item.key, item.default),
    options: item.options || null,
    restrict: item.restrict || null,
    min: item.min,
    max: item.max,
    step: item.step,
    afterPreview: Boolean(item.afterPreview),
  })
  return SETTINGS_SPEC.map((group) => {
    const sections = group.sections
      ? group.sections.map((section) => ({ title: section.title, items: section.items.map(mapItem) }))
      : null
    const items = sections ? sections.flatMap((section) => section.items) : group.items.map(mapItem)
    return { title: group.title, hint: group.hint || '', items, sections }
  })
}

async function migrateLegacy(root) {
  const values = {}
  for (const name of ['options.txt', 'key.txt']) {
    try {
      const text = await fs.readFile(path.join(root, name), 'utf8')
      for (const raw of text.split(/\r?\n/)) {
        const match = /^\s*(GALGAME_[A-Z0-9_]+)\s*=(.*)$/.exec(raw)
        if (!match) continue
        const key = match[1]
        const value = match[2].trim()
        if (name === 'key.txt' && values[key]) continue
        if (value !== '' || !values[key]) values[key] = value
      }
    } catch {   }
  }
  return values
}

export async function readSettings(root, { readOnly = false } = {}) {
  const file = settingsPath(root)
  let stored = null
  try {
    stored = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    stored = null
  }
  let migrated = false
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    stored = await migrateLegacy(root)
    migrated = true
  }
  const storedValues = cleanValues(stored)
  const hasConfiguredColors = Object.keys(LEGACY_DIALOGUE_COLORS)
    .some(key => key in storedValues || process.env[key])
  const fileValues = {
    ...fileDefaults,
    ...(hasConfiguredColors ? LEGACY_DIALOGUE_COLORS : {}),
    ...storedValues,
  }
  const values = {
    ...fileValues,
    GALGAME_WEB_PORT: webPort(fileValues.GALGAME_WEB_PORT)
      ?? webPort(process.env.GALGAME_STANDALONE_PORT, 0) ?? defaultWebPort,
  }
  const envOverrides = []
  for (const key of Object.keys(values)) {
    if (key === 'GALGAME_WEB_PORT') continue
    const env = process.env[key]
    if (typeof env === 'string' && env !== '') {
      values[key] = env
      envOverrides.push(key)
    }
  }
  if (migrated && !readOnly) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify(fileValues, null, 2), 'utf8')
  }
  const revision = createHmac('sha256', revisionKey).update(JSON.stringify([file, fileValues, values])).digest('hex')
  return { file, values, fileValues, groups: buildGroups(values), envOverrides, migrated, revision }
}

let writeChain = Promise.resolve()

export async function writeSettings(root, patch, revision) {
  const run = () => writeSettingsNow(root, patch, revision)
  const next = writeChain.then(run, run)
  writeChain = next.catch(() => {})
  return next
}

async function writeSettingsNow(root, patch, revision) {
  const current = await readSettings(root)
  if (revision !== undefined && revision !== current.revision) {
    throw Object.assign(new Error('设置已在另一处更新，请重新打开设置'), { status: 409, code: 'settings-conflict' })
  }
  const next = { ...current.fileValues }
  const changed = []
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!/^GALGAME_[A-Z0-9_]+$/.test(key)) continue
    const text = key === 'GALGAME_WEB_PORT' ? webPort(value) : String(value)
    if (text === undefined) {
      throw Object.assign(new Error('网页端端口必须是 1 到 65535 的整数'), { status: 422, code: 'web-port-invalid' })
    }
    if (next[key] !== text) {
      next[key] = text
      changed.push(key)
    }
  }
  if (changed.length === 0) return { file: current.file, changed, values: current.values, settings: current }
  const temporary = current.file + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
    await fs.rename(temporary, current.file)
  } finally {
    await fs.rm(temporary, { force: true })
  }
  const settings = await readSettings(root)
  return { file: current.file, changed, values: settings.values, settings }
}

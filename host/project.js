
import fs from 'node:fs/promises'
import path from 'node:path'
import { existsSync, constants as fsConstants } from 'node:fs'

export const NARRATOR = '旁白'
export const TIME_NAMES = ['day', 'dusk', 'night']
export const DEFAULT_SCENES = [
  'day_classroom', 'dusk_classroom', 'night_classroom',
  'day_rooftop', 'dusk_rooftop', 'night_rooftop',
  'day_gate', 'dusk_gate', 'night_gate',
  'dusk_street', 'night_street',
]

const DEFAULT_TIME_WORDS = {
  day: ['早上', '清晨', '早晨', '上午', '中午', '午休', '午饭', '白天', '早自习', '早读', '第一节课', '第二节课', '课间', '天亮', '晨光', '正午'],
  dusk: ['下午', '放学', '傍晚', '夕阳', '黄昏', '日落', '天黑前'],
  night: ['晚上', '夜里', '天黑', '晚自习', '深夜', '入夜'],
}

const STAND_KEYS = {
  id: 'id', 编号: 'id', 序号: 'id',
  衣服: 'clothes', clothing: 'clothes', clothes: 'clothes', 服装: 'clothes',
  动作: 'action', action: 'action',
  表情: 'expression', expression: 'expression',
  什么时候用: 'when', when: 'when', 场合: 'when', 使用场合: 'when',
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.tiff', '.tif'])
const AUDIO_EXT = new Set(['.mp3', '.ogg', '.wav', '.m4a', '.flac'])

export function mdSection(body, title) {
  if (!body) return ''
  const head = '## ' + title
  const idx = body.indexOf(head)
  if (idx < 0) return ''
  let part = body.slice(idx + head.length)
  const next = part.indexOf('\n## ')
  if (next >= 0) part = part.slice(0, next)
  return part.trim()
}

export function parseStandings(body) {
  const out = {}
  if (!body) return out
  const head = body.indexOf('## 立绘')
  if (head < 0) return out
  let section = body.slice(head + '## 立绘'.length)
  const next = section.indexOf('\n## ')
  if (next >= 0) section = section.slice(0, next)
  const items = []
  let cur = {}
  const flush = () => {
    if (cur.id) items.push({ ...cur })
    cur = {}
  }
  for (const raw of section.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('|')) {
      const cells = line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
      if (cells.length < 2) continue
      const first = cells[0].replace(/[`*\s]/g, '')
      if (first.toLowerCase() === 'id' || first === '' || /^[-:\s]+$/.test(first)) continue
      items.push({
        id: first,
        character: (cells[1] ?? '').replace(/[`*\s]/g, ''),
        action: cells[2] ?? '',
        expression: cells[3] ?? '',
        when: cells[4] ?? '',
      })
      continue
    }
    if (line.startsWith('#')) { flush(); continue }
    if (line.startsWith('- ')) {
      const parts = splitOnce(line.slice(2).trim())
      if (parts) items.push({ id: parts[0].replace(/[`*\s]/g, ''), expression: parts[1].trim() })
      continue
    }
    const parts = splitOnce(line)
    if (!parts) continue
    const key = parts[0].replace(/[`*\s]/g, '').toLowerCase()
    const value = parts[1].trim().replace(/^[`*]+|[`*]+$/g, '')
    const mapped = STAND_KEYS[key]
    if (!mapped) continue
    if (mapped === 'id') {
      if (cur.id) flush()
      cur.id = value
    } else {
      cur[mapped] = value
    }
  }
  flush()
  for (const item of items) {
    const sid = String(item.id ?? '').trim()
    if (!sid) continue
    out[sid] = {
      character: item.character ?? '',
      clothes: item.clothes ?? '',
      action: item.action ?? '',
      expression: item.expression ?? '',
      when: item.when ?? '',
    }
  }
  return out
}

function splitOnce(line) {
  const idx = line.indexOf('：')
  if (idx > 0) return [line.slice(0, idx), line.slice(idx + 1)]
  const idx2 = line.indexOf(':')
  if (idx2 > 0) return [line.slice(0, idx2), line.slice(idx2 + 1)]
  return null
}

function genderEn(value) {
  const g = String(value ?? '').trim().toLowerCase()
  if (['女', 'female', 'f', 'girl', 'woman'].includes(g)) return 'female'
  if (['男', 'male', 'm', 'boy', 'man'].includes(g)) return 'male'
  if (['其他', 'other', 'nonbinary', 'non-binary', 'nb'].includes(g)) return 'other'
  return g
}

function parseFrontmatter(text) {
  if (!text.startsWith('---')) return { meta: {}, body: text }
  const end = text.indexOf('---', 3)
  if (end < 0) return { meta: {}, body: text }
  const meta = {}
  for (const line of text.slice(3, end).split(/\r?\n/)) {
    const idx = line.indexOf(':')
    if (idx < 0) continue
    const value = line.slice(idx + 1).trim()
    const quote = value[0]
    const stripped = value.length > 1 && (quote === '"' || quote === "'") && value.endsWith(quote)
      ? value.slice(1, -1)
      : value
    meta[line.slice(0, idx).trim()] = stripped
  }
  return { meta, body: text.slice(end + 3).trim() }
}

function standingValue(sid) {
  const s = String(sid ?? '').trim()
  return /^\d+$/.test(s) ? Number(s) : s
}

export function isPlayerCard(entry) {
  return ['me', 'player'].includes(String(entry.id).toLowerCase()) || entry.name === '我'
}

export function isNarrator(name) {
  const s = String(name ?? '').trim().toLowerCase()
  return ['', 'null', 'none', '旁白', 'narrator', '无'].includes(s)
}

export class Project {
  constructor(root) {
    this.root = path.resolve(root)
    this.gameDir = path.join(this.root, 'game')
    this.saveRoot = path.join(this.root, 'savedata')
    this.loadedAt = 0
    this.personas = new Map()
    this.entries = []
    this.scenes = []
    this.standings = new Map()
    this.bgm = []
    this.timeWords = { ...DEFAULT_TIME_WORDS }
    this.legacyPersonaMemoryCount = 0
  }

  assetUrl(rel) {
    if (!rel) return null
    const posix = rel.split(path.sep).join('/')
    return '/galgame/asset/' + posix.split('/').map(encodeURIComponent).join('/')
  }

  relative(full) {
    return path.relative(this.root, full).split(path.sep).join('/')
  }

  saveDir(cfg) {
    if (process.env.GALGAME_SAVEDIR) return path.resolve(process.env.GALGAME_SAVEDIR)
    if (!cfg?.saveDir) return this.saveRoot
    const target = path.resolve(this.root, cfg.saveDir)
    const rel = path.relative(this.root, target)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return this.saveRoot
    return target
  }

  async ensureDirs(cfg) {
    await fs.mkdir(this.saveDir(cfg), { recursive: true })
    await fs.mkdir(path.join(this.saveDir(cfg), 'diary'), { recursive: true })
  }

  async readText(file) {
    try { return await fs.readFile(file, 'utf8') } catch { return '' }
  }

  async readJson(file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
  }

  async listDir(dir) {
    try { return await fs.readdir(dir) } catch { return [] }
  }


  async load(cfg, { readOnly = false } = {}) {
    this.loadedAt = Date.now()
    this.cfg = cfg
    this.seikai = (await this.readText(path.join(this.gameDir, 'seikai.md'))).trim()
    const [prompt, director, agents, agent] = await Promise.all(['prompt.md', 'director.md', 'agents.md', 'agent.md']
      .map(async (name) => (await this.readText(path.join(this.gameDir, name))).trim()))
    const bundled = (name) => this.readText(new URL('../template/game/' + name, import.meta.url))
    this.promptText = prompt || await bundled('prompt.md')
    this.directorText = director || await bundled('director.md')
    this.agentsText = agents || agent || await bundled('agents.md')
    this.title = this.titleOf()
    await this.loadPersonas()
    await this.loadScenes()
    await this.loadStandings()
    await this.loadBgm()
    await this.loadTimeWords()
    this.opening = await this.readJson(path.join(this.gameDir, 'opening.json'))
    this.mock = await this.readJson(path.join(this.gameDir, 'mock.json'))
    this.font = await this.loadFont()
    this.ui = await this.loadUi()
    this.heroine = this.pickHeroine(cfg)
    if (!readOnly) await this.ensureDirs(cfg)
    return this.summary()
  }

  titleOf() {
    const one = mdSection(this.seikai, '一句话')
    if (one) {
      const title = one.replace(/^[-*\s]+/, '').split(/[。\n]/)[0].trim().slice(0, 24)
      if (title && !/^一句话说清/.test(title)) return title
    }
    return path.basename(this.root) || 'GalGame'
  }

  async loadPersonas() {
    const dir = path.join(this.gameDir, 'persona')
    const files = (await this.listDir(dir)).filter(
      (fn) => fn.toLowerCase().endsWith('.md') && !fn.startsWith('_') && !fn.toLowerCase().startsWith('readme'),
    ).sort()
    this.personas = new Map()
    this.entries = []
    this.legacyPersonaMemoryCount = 0
    for (const fn of files) {
      const text = await this.readText(path.join(dir, fn))
      if (!text) continue
      const { meta, body: rawBody } = parseFrontmatter(text)
      const legacy = mdSection(rawBody, '剧情设定').split(/\r?\n/).map(line=>line.trim()).filter(line=>line.startsWith('- '))
      this.legacyPersonaMemoryCount += legacy.length
      const body = rawBody.replace(/(^|\r?\n)## 剧情设定\s*\r?\n[\s\S]*?(?=\r?\n## |$)/, '$1').trim()
      const pid = meta.id || fn.slice(0, -3)
      const name = meta.name || pid
      const aliases = String(meta.aliases ?? '')
        .replace(/^\[|\]$/g, '')
        .split(/[,，]/)
        .map((a) => a.trim().replace(/^["'\s]+|["'\s]+$/g, ''))
        .filter(Boolean)
      const lead = ['1', 'true', 'yes', '女主'].includes(String(meta.lead ?? '').toLowerCase())
      const romanceRaw = String(meta.romance ?? '').trim().toLowerCase()
      let romance = lead
      if (['1', 'true', 'yes', '可攻略'].includes(romanceRaw)) romance = true
      else if (['0', 'false', 'no', '不可攻略'].includes(romanceRaw)) romance = false
      let affection = 0
      try { affection = Number.parseInt(String(meta.affection ?? '0').trim(), 10) || 0 } catch { affection = 0 }
      affection = Math.max(0, Math.min(100, affection))
      const entry = {
        id: pid,
        name,
        gender: genderEn(meta.gender || meta['性别']),
        voice: String(meta.voice ?? '').trim() || mdSection(body, '声音'),
        voiceName: String(meta.voice_name ?? '').trim(),
        illustration: meta.illustration || pid,
        aliases,
        lead,
        romance,
        affection,
        file: fn,
        dir: pid,
        standings: parseStandings(body),
        body,
      }
      this.entries.push(entry)
      for (const key of [name, pid, name.toLowerCase(), pid.toLowerCase(), ...aliases, ...aliases.map((a) => a.toLowerCase())]) {
        if (key) this.personas.set(key, entry)
      }
    }
  }

  async loadScenes() {
    const dir = path.join(this.gameDir, 'picture', 'scene')
    const found = []
    for (const fn of (await this.listDir(dir)).sort()) {
      const ext = path.extname(fn).toLowerCase()
      if (!IMAGE_EXT.has(ext)) continue
      const stem = fn.slice(0, -ext.length)
      const [time, place] = [stem.split('_')[0], stem.split('_').slice(1).join('_')]
      if (!TIME_NAMES.includes(time) || !place) continue
      found.push({ id: stem, time, place, url: this.assetUrl(this.relative(path.join(dir, fn))) })
    }
    this.scenes = found
  }

  async loadStandings() {
    this.standings = new Map()
    const dir = path.join(this.gameDir, 'picture', 'standing')
    for (const role of await this.listDir(dir)) {
      const folder = path.join(dir, role)
      let isDir = false
      try { isDir = (await fs.stat(folder)).isDirectory() } catch { isDir = false }
      if (!isDir) continue
      const map = {}
      for (const fn of (await this.listDir(folder)).sort()) {
        const ext = path.extname(fn).toLowerCase()
        if (!IMAGE_EXT.has(ext)) continue
        map[fn.slice(0, -ext.length)] = this.assetUrl(this.relative(path.join(folder, fn)))
      }
      if (Object.keys(map).length) this.standings.set(role, map)
    }
    const all = path.join(this.gameDir, 'illustration')
    if (!this.standings.size) {
      for (const role of await this.listDir(all)) {
        const folder = path.join(all, role)
        let isDir = false
        try { isDir = (await fs.stat(folder)).isDirectory() } catch { isDir = false }
        if (!isDir) continue
        const map = {}
        for (const fn of (await this.listDir(folder)).sort()) {
          const ext = path.extname(fn).toLowerCase()
          if (!IMAGE_EXT.has(ext)) continue
          map[fn.slice(0, -ext.length)] = this.assetUrl(this.relative(path.join(folder, fn)))
        }
        if (Object.keys(map).length) this.standings.set(role, map)
      }
    }
  }

  async loadBgm() {
    const dir = path.join(this.gameDir, 'bgm')
    this.bgm = []
    for (const fn of (await this.listDir(dir)).sort()) {
      const ext = path.extname(fn).toLowerCase()
      if (!AUDIO_EXT.has(ext)) continue
      this.bgm.push({ id: fn.slice(0, -ext.length), url: this.assetUrl(this.relative(path.join(dir, fn))) })
    }
    this.bgmDoc = (await this.readText(path.join(dir, 'bgm.md'))).trim()
  }

  async loadTimeWords() {
    this.timeWords = JSON.parse(JSON.stringify(DEFAULT_TIME_WORDS))
    const data = await this.readJson(path.join(this.gameDir, 'time_words.json'))
    if (data) {
      for (const [key, words] of Object.entries(data)) {
        const list = Array.isArray(words) ? words.map((w) => String(w).trim()).filter(Boolean) : []
        if (key && list.length) this.timeWords[key] = list
      }
    }
  }

  async loadFont() {
    const dir = path.join(this.gameDir, 'fonts')
    const files = (await this.listDir(dir)).filter((fn) => /\.(ttf|otf|ttc|woff2?)$/i.test(fn))
    if (!files.length) return null
    const wanted = this.cfg?.font || ''
    const pick = files.find((fn) => fn === wanted) || files[0]
    return { name: pick, url: this.assetUrl(this.relative(path.join(dir, pick))) }
  }

  async loadUi() {
    const dir = path.join(this.gameDir, 'picture', 'ui')
    const map = {}
    for (const name of ['choice', 'dialogue', 'title']) {
      for (const ext of IMAGE_EXT) {
        const full = path.join(dir, name + ext)
        if (existsSync(full)) { map[name] = this.assetUrl(this.relative(full)); break }
      }
    }
    return map
  }

  pickHeroine(cfg) {
    if (cfg?.heroine) {
      const p = this.resolvePersona(cfg.heroine)
      if (p) return p
    }
    const pool = this.entries.filter((e) => !isPlayerCard(e))
    if (cfg?.heroineAuto && pool.length) {
      const ranked = [...pool].sort((a, b) => (b.affection - a.affection) || (Number(b.lead) - Number(a.lead)))
      return ranked[0]
    }
    const lead = this.entries.find((e) => e.lead)
    if (lead) return lead
    if (pool.length) return [...pool].sort((a, b) => a.id.localeCompare(b.id))[0]
    return null
  }

  safeId(value) {
    const text = String(value ?? '').trim().toLowerCase()
    return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(text) ? text : ''
  }

  resolvePersona(name) {
    if (!name) return null
    const key = String(name).trim()
    return this.personas.get(key) ?? this.personas.get(key.toLowerCase()) ?? null
  }

  personaEntries() {
    return this.entries
  }

  romanceEntries() {
    return this.entries.filter((e) => this.isRomance(e))
  }

  isRomance(persona) {
    if (!persona) return false
    if (persona.lead) return Boolean(persona.romance ?? true)
    return Boolean(persona.romance)
  }

  standingIds(persona) {
    if (persona && persona.standings && Object.keys(persona.standings).length) return Object.keys(persona.standings)
    return []
  }

  defaultStanding(persona) {
    const ids = this.standingIds(persona)
    return ids.length ? ids[0] : '1'
  }

  sceneUrl(sceneId) {
    const hit = this.scenes.find((s) => s.id === sceneId)
    return hit ? hit.url : null
  }

  standingUrl(role, sid) {
    const map = this.standings.get(role)
    if (!map) return null
    const direct = map[String(sid)]
    if (direct) return direct
    const first = Object.keys(map)[0]
    return first ? map[first] : null
  }

  bgmUrl(id) {
    if (id === null || id === undefined || id === '' || id === 0 || id === '0') return null
    const hit = this.bgm.find((b) => String(b.id) === String(id))
    return hit ? hit.url : null
  }

  timePlace() {
    const list = this.scenes.map((s) => [s.time, s.place])
    return list.length ? list : DEFAULT_SCENES.map((s) => [s.split('_')[0], s.split('_').slice(1).join('_')])
  }

  defaultScene() {
    return this.scenes.length ? this.scenes[0].id : DEFAULT_SCENES[0]
  }

  voiceUrl(roleDir, index) {
    return this.assetUrl(`game/voice/${roleDir}/${index}.${this.cfg?.voiceFormat || 'wav'}`)
  }

  summary() {
    return {
      root: this.root,
      title: this.title,
      personaCount: this.entries.length,
      legacyPersonaMemoryCount: this.legacyPersonaMemoryCount,
      heroine: this.heroine ? { id: this.heroine.id, name: this.heroine.name } : null,
      cast: this.entries.map((e) => ({
        id: e.id, name: e.name, lead: e.lead, romance: e.romance, affection: e.affection,
        gender: e.gender, standings: Object.keys(e.standings), player: isPlayerCard(e),
      })),
      scenes: this.scenes.map((s) => ({ id: s.id, time: s.time, place: s.place, url: s.url })),
      timePlace: this.timePlace(),
      bgm: this.bgm.map((b) => b.id),
      bgmDoc: this.bgmDoc ?? '',
      hasOpening: Boolean(this.opening),
      hasMock: Boolean(this.mock),
      font: this.font,
      ui: this.ui,
      seikaiSections: ['一句话', '时代与地点', '世界规则', '主要场所', '人物关系', '禁忌与尺度', '当前局势']
        .map((t) => ({ title: t, body: mdSection(this.seikai, t) }))
        .filter((s) => s.body),
      loadedAt: this.loadedAt,
    }
  }


  async writeSeikaiSituation(summary) {
    const file = path.join(this.gameDir, 'seikai.md')
    let text = await this.readText(file)
    if (!text) return false
    const body = '- ' + summary.trim()
    if (text.includes('## 当前局势')) {
      const [head, rest] = text.split('## 当前局势', 2)
      let tail = rest
      const nextSection = tail.indexOf('\n## ')
      const after = nextSection >= 0 ? tail.slice(nextSection) : ''
      text = head + '## 当前局势\n\n' + body + '\n' + after
    } else {
      text = text.trimEnd() + '\n\n## 当前局势\n\n' + body + '\n'
    }
    await fs.writeFile(file, text, 'utf8')
    this.seikai = text
    return true
  }


  async readPersonaDetails(name) {
    const persona = this.resolvePersona(name)
    if (!persona) return []
    const text = await this.readText(path.join(this.gameDir, 'persona', persona.file))
    const section = mdSection(text, '剧情设定')
    return section.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim())
  }

  async writePersonaFile(info, { commit = () => true } = {}) {
    if (!/^[a-z][a-z0-9_]{1,23}$/.test(String(info.id))) throw new Error('角色id不合法')
    const file = path.join(this.gameDir, 'persona', info.id + '.md')
    const lines = ['---', 'id: ' + info.id, 'name: ' + info.name]
    if (info.gender) lines.push('gender: ' + info.gender)
    if (info.voice) lines.push('voice: ' + info.voice)
    if (info.voiceName) lines.push('voice_name: ' + info.voiceName)
    if (info.romance) lines.push('romance: true')
    if (info.aliases?.length) lines.push('aliases: [' + info.aliases.join(', ') + ']')
    lines.push('---', '', '# ' + info.name, '')
    if (info.oneLine) lines.push(info.oneLine, '')
    lines.push('## 角色详细介绍', '')
    for (const x of info.speech ?? []) lines.push('- 说话方式：' + x)
    for (const x of info.taboo ?? []) lines.push('- 雷区：' + x)
    lines.push('', '## 外貌与身体语言', '')
    for (const x of info.appearance ?? []) lines.push('- ' + x)
    lines.push('', '## 立绘', '')
    for (const [sid, row] of Object.entries(info.standings ?? {})) {
      lines.push('### 立绘 ' + sid, '', 'id：' + sid,
        '衣服：' + (row.clothes ?? ''), '动作：' + (row.action ?? '自然站立'),
        '表情：' + (row.expression ?? ''), '什么时候用：' + (row.when ?? '默认'), '')
    }
    lines.push('## 剧情设定', '', '- 由模型在剧情中新增。', '')
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(16).slice(2)
    try {
      await fs.writeFile(tmp, lines.join('\n') + '\n', 'utf8')
      if (commit()) await fs.rename(tmp, file)
    } finally { await fs.rm(tmp, { force: true }).catch(() => {}) }
    return file
  }

  registerPersona(info) {
    const standings = info.standings ?? {}
    const entry = {
      id: info.id,
      name: info.name,
      gender: info.gender ?? '',
      voice: info.voice ?? '',
      voiceName: info.voiceName ?? '',
      illustration: info.id,
      aliases: info.aliases ?? [],
      lead: false,
      romance: Boolean(info.romance),
      affection: 0,
      file: info.id + '.md',
      dir: info.id,
      standings,
      body: '',
    }
    this.entries.push(entry)
    for (const key of [entry.name, entry.id, entry.name.toLowerCase(), entry.id.toLowerCase(), ...entry.aliases, ...entry.aliases.map((a) => a.toLowerCase())]) {
      if (key) this.personas.set(key, entry)
    }
    return entry
  }
}

export async function ensureProjectRoot(root, exampleDir) {
  const target = path.resolve(root)
  try {
    const info = await fs.stat(path.join(target, 'game', 'seikai.md'))
    if (info.isFile()) return { root: target, created: false }
  } catch {
  }
  await fs.mkdir(path.join(target, 'game'), { recursive: true })
  if (exampleDir && existsSync(exampleDir)) {
    await copyDir(exampleDir, target)
  } else {
    try {
      await fs.writeFile(path.join(target, 'game', 'seikai.md'), '# 新的故事\n\n## 一句话\n\n一个还没写设定的小故事。\n', { encoding: 'utf8', flag: 'wx' })
    } catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  return { root: target, created: true }
}

async function copyDir(from, to) {
  await fs.mkdir(to, { recursive: true })
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name)
    const dst = path.join(to, entry.name)
    if (entry.isDirectory()) await copyDir(src, dst)
    else if (entry.isFile()) {
      try { await fs.copyFile(src, dst, fsConstants.COPYFILE_EXCL) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
    }
  }
}

export { standingValue, genderEn }

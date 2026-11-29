import {
  DIRECTOR_OUTPUT, EVENT_OPEN_OUTPUT, ROLE_OUTPUT, STORY_OUTPUT, ModelOutputError,
  arrangeDirectorBatch, assertNarrationText, roleLines, storyEventSchema, validateOutput, validateTogether,
} from './model-output.js'
import { currentStoryEvent, nextStoryEvent, openStoryEvent, storyEventControlRule } from './story-event.js'
import { randomUUID } from 'node:crypto'
import { traceModelRequest } from './diagnostics.js'
import { lineageRecords, onLineage, positionOf } from './timeline.js'

import { NARRATOR, TIME_NAMES, isNarrator, isPlayerCard, standingValue } from './project.js'

const NARRATOR_LIMIT = 30


function stripFence(text) {
  let s = String(text ?? '').trim()
  s = s.replace(/^\uFEFF/, '')
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(s)
  if (fence) s = fence[1].trim()
  return s
}

function repairJson(text) {
  let s = text
  s = s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")
  s = s.replace(/,\s*([}\]])/g, '$1')
  let out = ''
  let inString = false
  let escaped = false
  for (const ch of s) {
    if (inString) {
      if (escaped) { out += ch; escaped = false; continue }
      if (ch === '\\') { out += ch; escaped = true; continue }
      if (ch === '"') { out += ch; inString = false; continue }
      if (ch === '\n') { out += '\\n'; continue }
      if (ch === '\r') continue
      if (ch === '\t') { out += '\\t'; continue }
      out += ch
      continue
    }
    if (ch === '"') { inString = true; out += ch; continue }
    out += ch
  }
  return out
}

export function extractJson(text) {
  let s = stripFence(text)
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  s = s.slice(start, end + 1)
  try { return JSON.parse(s) } catch {  }
  try { return JSON.parse(repairJson(s)) } catch { return null }
}


function normalizeBgm(raw) {
  if (raw === null || raw === undefined) return null
  const s = String(raw).trim().toLowerCase()
  if (s === '' || s === 'null' || s === 'none') return null
  if (s === '0' || s === 'stop' || s === '静音') return 0
  const m = /(\d+)/.exec(s)
  return m ? Number(m[1]) : null
}

function parseCast(beat) {
  const raw = beat.character ?? beat.speaker
  if (isNarrator(raw)) return { names: [NARRATOR], display: NARRATOR }
  const text = String(raw).trim()
  if (text === '全员') return { names: ['全员'], display: '全员' }
  const names = text.split('&').map((x) => x.trim()).filter(Boolean)
  if (names.length > 3) names.length = 3
  return { names: names.length ? names : [NARRATOR], display: names.join('&') || NARRATOR }
}

export function sanitizeBatch(batch, state, project, cfg) {
  if (!batch || typeof batch !== 'object') return batch
  const beats = Array.isArray(batch.beats) ? batch.beats : []
  const recent = new Set()
  for (const rec of lineageRecords(state).slice(-NARRATOR_LIMIT)) {
    const key = String(rec.text ?? '').replace(/\s+/g, '')
    if (key.length >= 12) recent.add(key)
  }
  const kept = []
  for (const beat of beats) {
    const key = String(beat.text ?? '').replace(/\s+/g, '')
    if (key.length >= 12 && recent.has(key)) continue
    if (key.length >= 12) recent.add(key)
    kept.push(beat)
  }
  batch.beats = kept

  if (!Array.isArray(batch.new_characters)) batch.new_characters = []

  const valid = new Set(project.timePlace().map(([t, p]) => t + '_' + p))
  const prev = state.scene ?? project.defaultScene()
  let current = valid.has(prev)
    ? [prev.split('_')[0], prev.split('_').slice(1).join('_')]
    : [project.timePlace()[0]?.[0] ?? 'day', project.timePlace()[0]?.[1] ?? 'classroom']
  let lastSwitch = state._scene_pos ?? positionOf(state, state._scene_turn ?? -99)
  let bgm = state.bgm ?? null
  let bgmTurn = state._bgm_pos ?? positionOf(state, state._bgm_turn ?? -99)
  const batchBgm = normalizeBgm(batch.bgm)
  let changed = false

  for (let i = 0; i < batch.beats.length; i += 1) {
    const b = batch.beats[i]
    const transition = Array.isArray(batch.scene_plan) ? batch.scene_plan.find(p => Number(p.at) === i && TIME_NAMES.includes(p.time) && valid.has(p.time+'_'+p.place)) : null
    const time = transition ? transition.time : current[0]
    const place = transition ? transition.place : current[1]
    let cand = [TIME_NAMES.includes(time) ? time : current[0], place]
    if (!valid.has(cand.join('_'))) {
      if (valid.has(cand[0] + '_' + current[1])) cand = [cand[0], current[1]]
      else if (valid.has(current[0] + '_' + cand[1])) cand = [current[0], cand[1]]
      else cand = [...current]
    }
    const turn = positionOf(state) + i + 1
    if (cfg.sceneLock) {
      const differs = cand[0] !== current[0] || cand[1] !== current[1]
      if (differs && !changed && turn - lastSwitch >= cfg.sceneMinStay) {
        current = cand
        lastSwitch = turn
        changed = true
      }
    } else if (cand[0] !== current[0] || cand[1] !== current[1]) {
      current = cand
      lastSwitch = turn
    }
    b.scene = current[0] + '_' + current[1]

    const rawBgm = b.bgm !== undefined ? b.bgm : batchBgm
    let candBgm = rawBgm === null || rawBgm === undefined || rawBgm === '' ? bgm : normalizeBgm(rawBgm)
    if (candBgm === null) candBgm = bgm
    if (candBgm !== bgm) {
      if (turn - bgmTurn < cfg.bgmMinStay) candBgm = bgm
      else { bgm = candBgm; bgmTurn = turn }
    }
    b.bgm = bgm
    b._scene_pos = lastSwitch
    b._bgm_pos = bgmTurn

    let { names, display } = parseCast(b)
    if (!names.length) { names = [NARRATOR]; display = NARRATOR }
    if (display === '全员') {
      let sid = b.standing
      if (b.standings && b.standings['全员'] !== undefined) sid = b.standings['全员']
      if (sid === null || sid === undefined) sid = 1
      sid = standingValue(sid)
      if (typeof sid !== 'number') sid = 1
      Object.assign(b, { character: '全员', characters: ['全员'], speaker: '全员', portrait: '全员', standings: { 全员: sid }, standing: sid, mood: sid })
    } else if (names.length === 1 && isNarrator(names[0])) {
      Object.assign(b, { character: NARRATOR, characters: [], speaker: '', portrait: NARRATOR, standings: {}, standing: null, mood: null, is_speech: false })
    } else {
      const given = {}
      const givenCi = {}
      if (b.standings && typeof b.standings === 'object') {
        for (const [k, v] of Object.entries(b.standings)) { given[String(k).trim()] = v; givenCi[String(k).trim().toLowerCase()] = v }
      }
      const norm = []
      const cast = {}
      for (const n of names) {
        const p = project.resolvePersona(n)
        const name = p ? p.name : n
        if (!norm.includes(name)) norm.push(name)
        let sid = given[n] ?? givenCi[String(n).toLowerCase()] ?? given[name] ?? givenCi[String(name).toLowerCase()]
        if (sid === undefined && names.length === 1) sid = b.standing ?? b.mood
        if (!p) {
          const proposal = batch.new_characters.find((item) => item && (item.name === n || item.id === n))
          const fallback = proposal?.standings?.[0]?.id ?? 1
          cast[name] = proposal ? standingValue(sid ?? b.standing ?? fallback) : null
          continue
        }
        if (name === '我' && !cfg.playerSprite) { cast[name] = null; continue }
        const allowed = project.standingIds(p)
        const val = sid === null || sid === undefined ? '' : String(sid).trim()
        cast[name] = standingValue(allowed.includes(val) ? val : project.defaultStanding(p))
      }
      const cleaned = Object.fromEntries(Object.entries(cast).filter(([, v]) => v !== null))
      display = norm.join('&')
      const first = norm[0]
      Object.assign(b, {
        character: display, characters: norm, speaker: display, portrait: display,
        standings: cleaned, standing: cleaned[first] ?? null, mood: cleaned[first] ?? null,
      })
    }
    if (b.character !== NARRATOR && b.is_speech === undefined) b.is_speech = true
    if (b.is_speech) {
      const t = String(b.text ?? '').trim()
      if (t.startsWith('「') && t.endsWith('」')) b.text = t.slice(1, -1)
    }
  }

  const cast = []
  for (const b of batch.beats) {
    if (b.standing !== null && b.standing !== undefined && !cast.includes(b.standing)) cast.push(b.standing)
  }
  batch.cast = cast.slice(0, 4)
  batch.scenes = [...new Set(batch.beats.map((b) => b.scene))]
  batch._bgm_pos = bgmTurn
  batch._scene_pos = lastSwitch

  const gap = positionOf(state) - positionOf(state, state.last_choice_turn ?? -99)
  if (cfg.choiceMax <= 0) batch.choices = []
  else if (Array.isArray(batch.choices) && gap < cfg.choiceGap) batch.choices = []
  if (!Array.isArray(batch.choices)) batch.choices = []
  batch.choices = batch.choices.slice(0, cfg.choiceMax).map((c) => ({
    label: String(c.label ?? '继续').slice(0, 8),
    hint: String(c.hint ?? '').slice(0, 30),
    add: Number(c.add ?? 0) || 0,
    target: c.target ? String(c.target) : undefined,
    flag: c.flag ? String(c.flag).replace(/\s+/g, '_') : undefined,
    react: String(c.react ?? ''),
  }))
  return batch
}

export async function applyNewCharacters(batch, project, cfg, commit = () => true) {
  const items = batch.new_characters
  if (!Array.isArray(items) || !items.length) { batch.new_characters = []; return [] }
  batch.new_characters = []
  if (!cfg.autoCharacter) return []
  const made = []
  let tempCount = 0
  for (const item of items) {
    if (!commit()) return made
    if (!item || typeof item !== 'object') continue
    const isTemp = ['1', 'true', 'yes'].includes(String(item.temporary ?? '').toLowerCase())
    const name = String(item.name ?? '').trim()
    if (!name) continue
    if (isTemp) {
      if (tempCount >= cfg.tempCastMax) continue
      tempCount += 1
      makeTempCharacter(item, name)
      continue
    }
    if (made.length >= cfg.autoCharacterMax) continue
    const id = String(item.id ?? '').trim().toLowerCase()
    if (!/^[a-z][a-z0-9_]{1,23}$/.test(id)) continue
    if (project.resolvePersona(id)) continue
    const standings = {}
    for (const row of Array.isArray(item.standings) ? item.standings : []) {
      const sid = String(row?.id ?? '').trim()
      if (!sid) continue
      standings[sid] = {
        clothes: String(row.clothes ?? ''),
        action: String(row.action ?? '自然站立'),
        expression: String(row.expression ?? ''),
        when: String(row.when ?? '默认'),
      }
    }
    if (!Object.keys(standings).length) standings['1'] = { clothes: '日常服装', action: '自然站立', expression: '', when: '默认' }
    const info = {
      id, name,
      gender: String(item.gender ?? 'female'),
      voice: String(item.voice ?? ''),
      aliases: Array.isArray(item.aliases) ? item.aliases.map(String) : [],
      oneLine: String(item.one_line ?? ''),
      speed: item.speed,
      appearance: Array.isArray(item.appearance) ? item.appearance.map(String) : [],
      speech: Array.isArray(item.speech) ? item.speech.map(String) : [],
      taboo: Array.isArray(item.taboo) ? item.taboo.map(String) : [],
      romance: Boolean(item.romance),
      standings,
    }
    await project.writePersonaFile(info, { commit })
    if (!commit()) return made
    made.push(project.registerPersona(info))
  }
  return made
}

function makeTempCharacter(item, name) {
  const key = '__temp__' + name
  if (globalThis.__galgameTempCast) globalThis.__galgameTempCast.set(key, { name, voicePrompt: item.voice_prompt ?? '' })
  else globalThis.__galgameTempCast = new Map([[key, { name, voicePrompt: item.voice_prompt ?? '' }]])
}


export class Generator {
  constructor({ project, cfg, llm, selection, log }) {
    this.project = project
    this.cfg = cfg
    this.llm = llm
    this.selection = selection
    this.log = log ?? (() => {})
  }

  get harnessAvailable() {
    return Boolean(this.llm && this.selection && this.selection.provider && this.selection.model)
  }

  get mode() {
    if (this.cfg.mock && !this.harnessAvailable) return 'mock'
    if (this.cfg.usingHarness !== false && this.harnessAvailable) return 'harness'
    if (this.cfg.endpoint && this.cfg.model && this.cfg.key) return 'http'
    return this.harnessAvailable ? 'harness' : 'mock'
  }

  async batch(state, count, stages = {}, context = {}) {
    const n = Math.max(1, Number(count) || this.cfg.planAhead)
    if (this.mode === 'mock') return sanitizeBatch(mockBatch(state, this.project, this.cfg), state, this.project, this.cfg)
    const batchId = randomUUID()
    const cue = stages.cue ??= currentStoryEvent(state) ?? await this.planEvent(state, n, batchId, context)
    return this.cfg.subagents ? this.subagentBatch(state, n, batchId, cue, stages, context)
      : this.modelBatch(state, n, batchId, cue, context)
  }

  async planEvent(state, count, batchId, context) {
    const { Prompter } = await import('./prompt.js')
    const prompter = new Prompter(this.project, this.cfg)
    const system = [prompter.worldPrompt(true), prompter.writingPrompt(count, true), this.project.directorText,
      prompter.personaPrompt(state),
      '本轮只规划下一件事的具体起因，使用 {"cause":"可立即演出的起因"}。省略台词、旁白、选项和收笔。']
      .filter(Boolean).join('\n\n')
    const user = prompter.sceneBrief(state) + prompter.choiceContext(state)
      + '\n最近发生：\n' + prompter.historyText(state, this.cfg.historyFeed ?? 20)
    return this.requestJson({ system, user, maxTokens: 600, temperature: 0.5, batchId, context, purpose: 'director-plan' }, {
      schema: EVENT_OPEN_OUTPUT, accept: ({ cause }) => openStoryEvent(cause), useFallbackModel: !this.cfg.subagents,
    })
  }

  async modelBatch(state, count, batchId, cue, context) {
    const { Prompter } = await import('./prompt.js')
    const prompter = new Prompter(this.project, this.cfg)
    const chapters = state.chapters ?? null
    const diaries = state.diaries ?? {}
    const full = needReinject(state, this.cfg, this.modelLabel)
    const system = prompter.systemPrompt(state, full, count, { diaries, personaDetails: state.personaDetails ?? {} })
    const user = prompter.userPrompt(state, count, chapters) + '\n\n' + storyEventControlRule(cue)
    const maxTokens = Math.max(1200, Math.round(count * this.cfg.beatMax * 3))
    const batch = await this.requestJson({ system, user, maxTokens, temperature: 0.75, batchId, context, purpose: 'story' }, {
      schema: storyEventSchema(STORY_OUTPUT, cue),
      accept: value => {
        if (!value.beats.length || value.beats.some(beat => !beat.text.trim())) {
          throw new ModelOutputError('剧情拍为空或缺少正文')
        }
        const next = validateTogether(check => {
          for (const [index, beat] of value.beats.entries()) {
            if (parseCast(beat).names.every(isNarrator) || beat.is_speech === false) {
              check(() => assertNarrationText(beat.text, index + 1))
            }
          }
          return check(() => nextStoryEvent(cue, value.event_control))
        })
        const length = value.beats.length
        const normalized = sanitizeBatch(value, state, this.project, this.cfg)
        if (!normalized.beats.length) throw new ModelOutputError('模型没有给出新的剧情拍')
        if (value.event_control && normalized.beats.length !== length) {
          throw new ModelOutputError('重复剧情拍会影响事件交接，请改写本批重复的拍')
        }
        normalized.gal_next_event = next
        return normalized
      },
      useFallbackModel: true,
    })
    if (full) {
      state._full_inject = true
      batch._full_inject = true
    }
    return batch
  }

  async collectRoles(prompter, state, count, batchId, cue, context) {
    const cast = (this.project.entries ?? []).filter((entry) => entry?.name && !isPlayerCard(entry))
    let lines = null
    if (this.orchestrator?.available && this.mode === 'harness') {
      try {
        lines = await this.orchestrator.dispatch(state, count, batchId, cue, context)
      } catch (error) {
        this.log('subagent dispatch failed, falling back: ' + (error?.message ?? error))
      }
    }
    if (lines == null) {
      lines = []
      const settled = await Promise.allSettled(cast.map(async (entry) => {
        const system = prompter.roleSystemPrompt(entry, state, state.diaries ?? {})
        const user = prompter.roleUserPrompt(entry, state, cue, count)
        return this.requestJson({
          system, user, maxTokens: 800, temperature: 0.8, model: this.cfg.subagentModel || undefined,
          batchId, context, purpose: 'role', characterId: entry.id,
        }, {
          schema: ROLE_OUTPUT,
          accept: value => roleLines(value, entry, this.project.defaultStanding(entry)),
        })
      }))
      for (let i = 0; i < settled.length; i += 1) {
        const result = settled[i]
        if (result.status === 'fulfilled') lines.push(...result.value)
        else this.log('subagent ' + cast[i].name + ' failed: ' + (result.reason?.message ?? result.reason))
      }
      if (settled.length && settled.every(result => result.status === 'rejected')) {
        throw new Error('角色台词请求均未成功，请重试当前事件')
      }
    }
    return lines
  }

  async subagentBatch(state, count, batchId, cue, stages = {}, context) {
    const NL = String.fromCharCode(10)
    const { Prompter } = await import('./prompt.js')
    const prompter = new Prompter(this.project, this.cfg)
    const lines = stages.lines ??= await this.collectRoles(prompter, state, count, batchId, cue, context)
    const material = lines.map((line, index) => ({ line_id: index + 1, ...line }))
    const orders = new Map()
    for (const line of material) {
      if (!orders.has(line.character)) orders.set(line.character, [])
      orders.get(line.character).push(line.line_id)
    }
    const orderRule = [...orders].map(([character, ids]) => character + '：' + ids.join('→')).join('；')
    const full = needReinject(state, this.cfg, this.modelLabel)
    const system = prompter.systemPrompt(state, full, count, { diaries: state.diaries ?? {}, director: true })
    const user = prompter.userPrompt(state, count, state.chapters ?? null) + NL + NL + storyEventControlRule(cue) + NL + NL
      + '【本批角色台词候选】' + NL + JSON.stringify(material) + NL
      + '【各角色允许的编号顺序】' + orderRule + NL
      + '从候选中选台词，用 line_id 引用原文，同一编号最多用一次。同一角色只能按上述顺序选用，允许跳过，禁止倒序；不同角色可以交替发言。'
      + (lines.length === 0 ? '角色这一轮没有发言，只用旁白推进，不得补造对白。'
        : count > 1 ? '至少引用一条台词，并补写至少一拍旁白。' : '本次只需要一条原台词。')
    const batch = await this.requestJson({
      system, user, maxTokens: Math.max(1200, count * this.cfg.beatMax * 3),
      temperature: 0.7, reasoningEffort: await this.lowestEffort(), batchId, context, purpose: 'director',
    }, {
      schema: storyEventSchema(DIRECTOR_OUTPUT, cue),
      accept: value => {
        const { next, arranged } = validateTogether(check => ({
          next: check(() => nextStoryEvent(cue, value.event_control)),
          arranged: check(() => arrangeDirectorBatch(value, lines, count, NARRATOR)),
        }))
        const normalized = sanitizeBatch(arranged, state, this.project, this.cfg)
        if (!normalized.beats.length || normalized.beats.length !== value.beats.length) {
          throw new ModelOutputError('导演编排里含有与最近剧情重复的台词或旁白，请改选编号或更新旁白')
        }
        normalized.gal_next_event = next
        return normalized
      },
    })
    if (full) {
      state._full_inject = true
      batch._full_inject = true
    }
    return batch
  }

  get modelLabel() {
    return this.mode === 'http' ? (this.cfg.model || 'http') : this.mode === 'harness' && this.selection ? `${this.selection.provider}/${this.selection.model}` : 'mock'
  }

  async lowestEffort() {
    if (this._lowEffortReady) return this._lowEffort
    this._lowEffortReady = true
    this._lowEffort = null
    try {
      const info = await this.llm?.resolveModelInfo?.(this.selection.provider, this.selection.model)
      const efforts = info?.reasoning?.efforts ?? []
      const ids = efforts.map((e) => (typeof e === 'string' ? e : e?.id)).filter(Boolean)
      if (ids.length) this._lowEffort = ids.find((id) => /none|off|minimal|low/i.test(id)) ?? ids[0]
    } catch {   }
    return this._lowEffort
  }

  async requestJson(args, { schema, accept = value => value, useFallbackModel = false }) {
    const { batchId = randomUUID(), purpose = 'auxiliary', characterId } = args
    const trace = { ...args.context, batchId, purpose, characterId, attempt: 1 }
    const tool = this.mode === 'harness' ? {
      name: 'submit_galgame_output',
      description: '提交本次任务的最终 JSON 数据。',
      parameters: schema,
    } : undefined
    const read = result => accept(validateOutput(
      typeof result === 'string' ? extractJson(result) : result,
      schema,
    ))
    try {
      return read(await this.complete({ ...args, tool, trace }))
    } catch (error) {
      if (/超时/.test(error.message) || error.code === 'content-filter') throw error
      const retry = {
        ...args,
        trace: { ...trace, attempt: 2 },
        maxTokens: Math.ceil(args.maxTokens * 1.8),
        reasoningEffort: await this.lowestEffort() ?? args.reasoningEffort,
      }
      if (!(error instanceof ModelOutputError) && useFallbackModel && this.cfg.fallbackModel) {
        this.log('切换到备用模型', { ...trace, event: 'model.transport-fallback', failure: error.message })
        return read(await this.completeHttp({
          ...retry,
          model: this.cfg.fallbackModel,
          endpoint: this.cfg.fallbackEndpoint || this.cfg.endpoint,
          key: this.cfg.fallbackKey || this.cfg.key,
        }))
      }
      if (!(error instanceof ModelOutputError)) throw error

      const plain = error.code === 'tool-missing' || error.code === 'tool-unsupported'
      this.log('invalid model output, retry once: ' + error.message, { ...trace, event: 'model.validation-retry', code: error.code })
      retry.user += '\n\n上一次输出无效：' + error.message + '。请重新提交完整 JSON。'
      try {
        return read(await this.complete({ ...retry, tool: plain ? undefined : tool }))
      } catch (failure) {
        this.log('model validation exhausted: ' + failure.message, { ...retry.trace, event: 'model.validation-failed', code: failure.code })
        throw failure
      }
    }
  }

  async complete(args) {
    return this.mode === 'http' ? this.completeHttp(args) : this.completeHarness(args)
  }

  async completeHarness({ system, user, maxTokens, temperature, reasoningEffort, timeoutMs, model, tool, trace }) {
    if (!this.harnessAvailable) throw new Error('当前没有可用的 Harness 模型')
    const chunks = []
    const toolCalls = []
    const limit = Math.max(5000, Number(timeoutMs ?? (this.cfg.harnessTimeout ?? 45) * 1000))
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), limit)
    let provider = this.selection.provider
    let modelId = this.selection.model
    if (model) {
      const text = String(model)
      const slash = text.indexOf('/')
      if (slash > 0) {
        provider = text.slice(0, slash)
        modelId = text.slice(slash + 1)
      } else {
        modelId = text
      }
    }
    const options = {
      provider,
      model: modelId,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: tool
        ? user + '\n\n请只调用 ' + tool.name + ' 一次，把最终 JSON 对象作为工具参数。'
        : user }] }],
      temperature,
      maxTokens,
      signal: controller.signal,
    }
    if (tool) options.tools = [tool]
    if (reasoningEffort) options.reasoningEffort = reasoningEffort
    const { signal, ...requestBody } = options
    return traceModelRequest(this.log, {
      ...trace, mode: 'harness', model: provider + '/' + modelId, requestBody,
    }, async capture => {
      let finish = null
      const run = (async () => {
        for await (const chunk of this.llm.stream(options)) {
          if (chunk.type === 'text-delta') chunks.push(chunk.text)
          if (tool && chunk.type === 'block-end' && chunk.block.type === 'tool-call') toolCalls.push(chunk.block)
          if (chunk.type !== 'finish') continue
          finish = { reason: chunk.reason, usage: chunk.usage }
          const kind = finishKind(chunk.reason)
          if (kind === 'error' || kind === 'aborted') {
            const failure = finishFailure(chunk.reason)
            if (tool && /(?:tools?|tool.calling).*(?:not supported|unsupported)|(?:not supported|unsupported).*(?:tools?|tool.calling)/i.test(failure)) {
              throw new ModelOutputError('当前模型不支持工具调用', 'tool-unsupported')
            }
            throw new Error(
              kind === 'aborted'
                ? '生成超时'
                : '模型流结束：' + (failure ? failure + '（' + kind + '）' : kind),
            )
          }
          if (kind === 'max-tokens') throw new ModelOutputError('模型输出被 token 上限截断', 'output-truncated')
          if (kind === 'content-filter') throw new ModelOutputError('模型输出被内容过滤器拦截', 'content-filter')
        }
        return chunks.join('')
      })()
      let guardTimer = null
      const guard = new Promise((_, reject) => {
        guardTimer = setTimeout(() => {
          if (controller.signal.aborted) reject(new Error('生成超时（' + Math.round(limit / 1000) + 's）'))
        }, limit + 250)
      })
      let text = ''
      try {
        text = await Promise.race([run, guard])
      } catch (error) {
        if (controller.signal.aborted || /超时/.test(String(error?.message ?? ''))) {
          throw new Error('生成超时（' + Math.round(limit / 1000) + 's）')
        }
        throw error
      } finally {
        capture({ text: chunks.join(''), toolCalls: [...toolCalls], finish })
        clearTimeout(timer)
        if (guardTimer) clearTimeout(guardTimer)
      }
      if (tool) {
        if (!toolCalls.length) {
          throw new ModelOutputError(text.trim() ? '模型只返回正文，没有提交工具参数' : '模型没有提交内容',
            text.trim() ? 'tool-missing' : 'empty-output')
        }
        if (toolCalls.length !== 1 || toolCalls[0].name !== tool.name) {
          throw new ModelOutputError('模型必须提交一次指定工具调用')
        }
        try { return JSON.parse(toolCalls[0].arguments) } catch {
          throw new ModelOutputError('模型工具参数不是完整 JSON')
        }
      }
      if (!text.trim()) throw new ModelOutputError('模型返回了空内容', 'empty-output')
      return text
    })
  }

  async completeHttp({ system, user, maxTokens, temperature, timeoutMs, model, endpoint: endpointOverride, key: keyOverride, trace }) {
    const configuredEndpoint = endpointOverride || this.cfg.endpoint
    await this.authorizeEndpoint?.(configuredEndpoint)
    const endpoint = chatUrl(configuredEndpoint)
    const body = {
      model: model || this.cfg.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      stream: false,
    }
    if (this.cfg.thinking > 0) {
      body.enable_thinking = true
      body.thinking_budget = this.cfg.thinking
    } else {
      body.enable_thinking = false
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(5000, Number(timeoutMs ?? (this.cfg.timeout ?? 60) * 1000)))
    return traceModelRequest(this.log, {
      ...trace, mode: 'http', model: body.model, requestBody: body,
    }, async capture => {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (keyOverride || this.cfg.key) },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
        capture(null, res.status)
        const raw = await res.text()
        let data = null
        try { data = JSON.parse(raw) }
        catch {
          capture(raw, res.status)
          if (res.ok) throw Object.assign(new Error('模型响应体不是 JSON'), { code: 'invalid-response' })
        }
        if (data !== null) capture(data, res.status)
        if (!res.ok) {
          const code = String(data?.error?.code || data?.code || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64)
          throw new Error('模型请求 HTTP ' + res.status + (code ? ' ' + code : ''))
        }
        const choice = data?.choices?.[0]
        if (choice?.finish_reason === 'length') throw new ModelOutputError('模型输出被 token 上限截断', 'output-truncated')
        if (choice?.finish_reason === 'content_filter') throw new ModelOutputError('模型输出被内容过滤器拦截', 'content-filter')
        const text = choice?.message?.content
        if (typeof text !== 'string' || !text.trim()) {
          throw new ModelOutputError('模型返回了空内容', 'empty-output')
        }
        return text
      } catch (error) {
        if (controller.signal.aborted) throw new Error('生成超时')
        throw error
      } finally {
        clearTimeout(timer)
      }
    })
  }

  async json({ schema, system, user, maxTokens = 500, temperature = 0.4 }) {
    if (this.mode === 'mock') return null
    return this.requestJson({ system, user, maxTokens, temperature }, { schema })
  }
}

export function finishKind(reason) {
  if (typeof reason === 'string') return reason
  if (reason && typeof reason === 'object' && typeof reason.kind === 'string') return reason.kind
  return ''
}

export function finishFailure(reason) {
  if (!reason || typeof reason !== 'object') return ''
  const failure = reason.failure
  const message = failure && typeof failure === 'object' ? failure.message : failure
  return typeof message === 'string' && message.trim() ? message.trim() : ''
}

function chatUrl(endpoint) {
  const url = String(endpoint).trim()
  if (/\/chat\/completions\/?$/.test(url)) return url
  return url.replace(/\/$/, '') + '/chat/completions'
}

export function needReinject(state, cfg, modelLabel) {
  if (!state._inject_model) return true
  if (state._inject_model !== modelLabel) return true
  return positionOf(state) - positionOf(state, state._injected_at ?? 0) >= cfg.reinjectEvery
}


export function mockBatch(state, project, cfg) {
  const nodes = project.mock?.nodes ?? project.mock ?? null
  if (nodes && typeof nodes === 'object') {
    const node = nodes[state.last] ?? nodes.p01 ?? Object.values(nodes)[0]
    if (node) {
      return {
        ...node,
        _mock: true,
        beats: (node.beats ?? []).map((b) => ({ ...b, scene: b.scene ?? state.scene ?? project.defaultScene() })),
      }
    }
  }
  const heroine = project.heroine?.name ?? '她'
  const scene = state.scene ?? project.defaultScene()
  const [time, place] = scene.includes('_') ? [scene.split('_')[0], scene.split('_').slice(1).join('_')] : ['day', 'classroom']
  const placeName = { classroom: '教室', rooftop: '天台', gate: '校门', street: '街道' }[place] ?? place
  const lines = [
    { character: NARRATOR, is_speech: false, text: `这是离线占位剧情：${placeName}里还没有设定。在设置里接上 Harness 模型后，这里会换成实时生成的故事。` },
    { character: heroine, is_speech: true, standing: project.heroine ? standingValue(project.defaultStanding(project.heroine)) : 1, text: '主角的名字、性格和说话方式写在 game/persona/ 里，世界观写在 game/seikai.md。' },
    { character: NARRATOR, is_speech: false, text: '背景由时间和地点组成，立绘按人物卡的立绘 id 显示。选项、存读档、章节和日记都能用。' },
    { character: heroine, is_speech: true, standing: project.heroine ? standingValue(project.defaultStanding(project.heroine)) : 1, text: '……你打算先设置什么？' },
  ]
  return {
    plan: '离线占位：验证界面和存档',
    chapter: state.chapter || '第一章 起点',
    scene_plan: [{ at: 0, time, place }],
    beats: lines.map((b) => ({ ...b, time, place, scene, bgm: null })),
    choices: [
      { label: '继续', hint: '看下一段占位剧情', add: 1, react: '占位剧情继续。' },
      { label: '打开设置', hint: '配置模型与开关', add: 0, react: '右上角可以打开设置。' },
    ],
    _mock: true,
  }
}

export function safeBatch(state, project, cfg) {
  const heroine = project.heroine?.name ?? '她'
  const scene = state.scene ?? project.defaultScene()
  const [time, place] = scene.includes('_') ? [scene.split('_')[0], scene.split('_').slice(1).join('_')] : ['day', 'classroom']
  return {
    plan: '安全过渡',
    chapter: state.chapter || '第一章',
    scene_plan: [{ at: 0, time, place }],
    beats: [
      { character: NARRATOR, is_speech: false, standing: null, text: '那句话之后，屋里安静了一会儿。窗外的光落在桌角，尘埃慢慢浮动。' },
      { character: heroine, is_speech: true, standing: project.defaultStanding(project.heroine), text: '……我还在想刚才的事。' },
      { character: NARRATOR, is_speech: false, standing: null, text: '她没有抬头，只是把手里那本书翻过一页，纸页的声音很轻。' },
    ].map((b) => ({ ...b, time, place, scene, bgm: state.bgm ?? null })),
    choices: [],
    _safe: true,
  }
}

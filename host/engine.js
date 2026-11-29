import { CHAPTER_OUTPUT, DETAIL_OUTPUT, DIARY_OUTPUT } from './model-output.js'
import { normalizeSave, validateSave, mergeContinuation } from './continuation.js'
import { emptyRouteMemory, hydrateRouteMemory, mergeRouteMemory, routeMemoryAt, updateRouteMemory } from './route-memory.js'
import { appendEvent, beijingTime, redact, redactBody, tailLog, analyzeLogText } from './diagnostics.js'
import { VOICE_PROVIDERS, voiceRequest, audioPayload, readVoiceStream, safeProviderError } from './voice-providers.js'
import { ALL_SLOTS as SLOTS, normalizeSlot, isManualSlot, slotLabel } from './save-slots.js'
import { downloadPublicMedia } from './media-download.js'
import { branchChoices, choiceReadKey, lineageRecords, onLineage, positionOf, recordKey } from './timeline.js'
const BEAT_VIEW_ID = /^[a-z0-9-]{1,70}-[a-z0-9]{1,10}$/

function imageExtension(bytes) {
  if (!Buffer.isBuffer(bytes)) bytes=Buffer.from(bytes??[])
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png'
  if (bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff) return 'jpg'
  if (bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP') return 'webp'
  if (['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString())) return 'gif'
  if (bytes.subarray(0,2).toString()==='BM') return 'bmp'
  if (bytes.subarray(4,8).toString()==='ftyp'&&/^(avif|avis)$/.test(bytes.subarray(8,12).toString())) return 'avif'
  return null
}


import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { NARRATOR, Project, isNarrator } from './project.js'
import { Generator, needReinject, applyNewCharacters } from './generator.js'
import { chapterOf } from './prompt.js'
import { makeConfig } from './options.js'
import { readSettings, writeSettings } from './settings.js'
import { SubagentOrchestrator } from './subagent-orchestrator.js'
import { cloneVoice } from './voice-clone.js'
import { PacingAdvisor } from './pacing.js'

function maskSecretGroups(groups) {
  const maskItem = (item) => ((item?.kind === 'secret' || item?.type === 'secret') && item.value ? { ...item, value: '********' } : item)
  return (groups ?? []).map((group) => ({
    ...group,
    items: (group.items ?? []).map(maskItem),
    ...(group.sections ? { sections: group.sections.map((sec) => ({ ...sec, items: (sec.items ?? []).map(maskItem) })) } : {}),
  }))
}

async function dealpha(file, cfg = {}) {
  if(cfg.dealphaEnabled === false)return 0
  try {
    const { spawn } = await import('node:child_process')
    const script = new URL('./tools/dealpha.py', import.meta.url).pathname
    const local = process.platform === 'win32' ? decodeURIComponent(script.replace(/^\//, '')) : decodeURIComponent(script)
    const candidates = process.env.GALGAME_PYTHON ? [process.env.GALGAME_PYTHON] : process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']
    for (const bin of candidates) {
      const code = await new Promise((resolve) => {
        const child = spawn(bin, ['-c', 'import PIL'], { stdio: 'ignore' })
        child.on('error', () => resolve(-1))
        child.on('exit', (c) => resolve(c ?? -1))
      })
      if (code !== 0) continue
      const result = await new Promise((resolve) => {
        const child = spawn(bin, [local, file, '--near', String(cfg.dealphaNear ?? 24), '--far', String(cfg.dealphaFar ?? 46)], { stdio: 'ignore' })
        child.on('error', () => resolve(-1))
        child.on('exit', (c) => resolve(c ?? -1))
      })
      return result
    }
  } catch {  }
  return -1
}

function imageUrl(endpoint) {
  const raw = String(endpoint || '').trim()
  if (!raw) return raw
  if (/\/images?\//i.test(raw) || /image-synthesis/i.test(raw)) return raw
  return raw.replace(/\/+$/, '') + '/images/generations'
}

async function writeFileAtomic(file, data, encoding = 'utf8', commit = () => true, mode = 0o666, { requireSync = false } = {}) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  let handle = null
  try {
    handle = await fs.open(tmp, 'w', mode)
    await handle.writeFile(data, encoding)
    try { await handle.sync() } catch (error) { if (requireSync) throw error }
    await handle.close()
    handle = null
    if (!commit()) { await fs.rm(tmp, { force: true }); return false }
    await fs.rename(tmp, file)
    return true
  } catch (error) {
    if (handle) { try { await handle.close() } catch {  } }
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}



export class Engine {
  constructor({ root, exampleDir, llm, selection, log, ctx }) {
    this.root = path.resolve(root)
    this.exampleDir = exampleDir
    this.llm = llm
    this.selection = selection
    this.logger = log ?? (() => {})
    this.ctx = ctx ?? null
    this.orchestrator = null
    this.project = new Project(this.root)
    this.cfg = null
    this.settings = null
    this.generator = null
    this.state = null
    this.prefetch = null
    this.prefetchPath = null
    this.busy = null
    this.pacing = new PacingAdvisor({ log: (m) => this.logger(m) })
    this.cfgBase = null
    this._lastLatency = 0
    this.lastBatchInfo = null
    this.epoch = 0
    this.branchBatch = new Map()
  }

  dispose() {
    clearInterval(this._diagnosticTimer)
    this.disposed = true
    this.bumpEpoch()
    try { this.orchestrator?.dispose?.() } catch {  }
    this.orchestrator = null
    this.state = null
    this.busy = null
    this.prefetch = null
    this.prefetchPath = null
    this.prefetchPromise = null
    this.prefetchEpoch = null
  }

  bumpEpoch({ keepJobs = false, keepBranches = false } = {}) {
    this._prefetchFailureKey = null
    this._prefetchFailures = 0
    this._prefetchError = null
    this.epoch = (this.epoch ?? 0) + 1
    if (!keepBranches) {
      this.branchBatch = new Map()
      this.branchJobs = new Map()
    }
    this.choiceReceipt = null
    this._chapterTask = null
    this._maintenanceAt = null
    if(!keepJobs) { this.generationJobs = new Map(); this.orchestrator?.cancelPending?.() }
    this.prefetch = null
    this.prefetchPath = null
    this.prefetchPromise = null
    this.prefetchEpoch = null
    this.busy = null
    this._prefetchPending = false
    this._nextPromise = null
    return this.epoch
  }

  assertCurrent(state, epoch) {
    if (this.disposed || this.epoch !== epoch || this.state !== state) {
      throw new Error('剧情状态已切换，请使用当前进度重试')
    }
  }

  generationState(state) {
    const history = lineageRecords(state, { throughCursor: false })
    const last = history.at(-1)
    const memoryCursor = Math.max(last?.turn ?? 0, state.cursor ?? 0)
    const memory = routeMemoryAt(state, state.path, memoryCursor)
    const snapshot = JSON.parse(JSON.stringify({ ...state, history, _branchChoices: branchChoices(state),
      diaries: memory.diaries, personaDetails: memory.personaDetails, chapters: memory.chapters, _memoryCursor: memoryCursor }))
    if (last) {
      snapshot.cursor = last.turn
      if (last.path?.length === state.path?.length) {
        snapshot.last = last._nextHint ?? state._frontierLast ?? state.last
        snapshot.flags = last._flags ?? snapshot.flags
        snapshot.affections = last._affections ?? snapshot.affections
        snapshot.affection = last._affection ?? snapshot.affection
      }
      snapshot.scene = last.scene ?? snapshot.scene
      snapshot.bgm = last.bgm ?? snapshot.bgm
      snapshot.chapter = last.chapter ?? snapshot.chapter
      snapshot._scene_pos = last._scene_pos ?? positionOf(snapshot, snapshot._scene_turn ?? -99)
      snapshot._bgm_pos = last._bgm_pos ?? positionOf(snapshot, snapshot._bgm_turn ?? -99)
    }
    return snapshot
  }

  frontierKey(state = this.state, snapshot = state && this.generationState(state)) {
    if (!state) return ''
    return createHash('sha256').update(JSON.stringify({
      run: snapshot._runId ?? '', path: snapshot.path ?? [], decisions: snapshot._branchChoices,
      history: snapshot.history.map((r) => [r.turn, r.path, r.text, r.choices, r.scene, r.bgm, r.gal_next_event]),
      flags: snapshot.flags, affections: snapshot.affections, last: snapshot.last,
      memory: [snapshot.diaries, snapshot.personaDetails, snapshot.chapters],
      model: this.generator?.modelLabel ?? '',
      config: Object.fromEntries(Object.entries(this.cfg||{}).filter(([k])=>!(/^(voice|image|genScene|genStanding|genUi|font|textCps|titleBgm|debug|host|doctor|logDoctor|dealpha)/.test(k)||['timeout','harnessTimeout','pacingDoctor'].includes(k)))),
      world: this.project.seikai ?? '', prompt: this.project.promptText ?? '', director: this.project.directorText ?? '',
      agents: this.project.agentsText ?? '', personas: (this.project.entries||[]).map(p=>[p.id,p.name,p.body]),
    })).digest('hex')
  }

  restoreRecord(state, record) {
    state.cursor = Number(record.turn)
    if (record._affections && typeof record._affections === 'object') state.affections = { ...record._affections }
    if (record._affection !== undefined) state.affection = Number(record._affection)
    if (Array.isArray(record._flags)) state.flags = [...record._flags]
    state.scene = record.scene ?? state.scene
    state.bgm = record.bgm ?? state.bgm
    state.chapter = record.chapter ?? state.chapter
    state._scene_pos = record._scene_pos ?? positionOf(state, state._scene_turn ?? -99)
    state._bgm_pos = record._bgm_pos ?? positionOf(state, state._bgm_turn ?? -99)
  }

  replayAhead(state) {
    const pathKey = JSON.stringify(state.path ?? [])
    const list = lineageRecords(state, { throughCursor: false }).filter((r) => JSON.stringify(r.path ?? []) === pathKey
      && r.turn > Number(state.cursor ?? 0))
    const stop = list.findIndex((r) => Array.isArray(r.choices) && r.choices.length)
    return stop < 0 ? list : list.slice(0, stop + 1)
  }

  async adoptCharacters(batch, state, epoch) {
    if (!batch?.new_characters?.length) return
    this.assertCurrent(state, epoch)
    await applyNewCharacters({ new_characters: batch.new_characters }, this.project, this.cfg,
      () => !this.disposed && this.epoch === epoch && this.state === state)
    this.assertCurrent(state, epoch)
  }

  async advanceTo(turn, { views, surface } = {}) {
    const state = await this.ensureState()
    const epoch = this.epoch
    const readKey = Array.isArray(views) ? views.at(-1)?.readKey : undefined
    const candidates = lineageRecords(state, { throughCursor: false }).filter(r => r.turn === Number(turn))
    const record = (readKey && candidates.find(r => readKey === recordKey(r))) || candidates[0]
    if (!record) throw new Error('找不到当前分支中的这一拍')
    if (JSON.stringify(record.path ?? []) !== JSON.stringify(state.path ?? [])) {
      if (Number(record.turn) !== Number(state.cursor)) throw new Error('回退到祖先分支请使用历史跳转')
      await this.logBeatViews(state, record, views, surface)
      return { state: this.publicState() }
    }
    this.restoreRecord(state, record)
    await this.writeHistory({ required: true })
    this.assertCurrent(state, epoch)
    await this.logBeatViews(state, record, views, surface)
    if (this._maintenanceAt?.turn === record.turn) {
      const { batch } = this._maintenanceAt
      this._maintenanceAt = null
      this.afterBatch(state, batch).catch(error => this.recordError(error, { operation: 'after-batch' }))
      await this.saveAuto(epoch)
    }
    this.primePlayback()
    return { state: this.publicState() }
  }


  branchKey(basePath, index) {
    return JSON.stringify(basePath) + '|' + index
  }

  onLineage(record, state) { return onLineage(record, state) }


  lineRecords(state, limit) {
    const list = lineageRecords(state)
    return limit ? list.slice(-limit) : list
  }


  recordError(error, context = {}) {
    return this.log(error?.message ?? error, 'errors', { ...context, event: 'operation.error',
      code: error?.code ?? context.code, status: error?.status ?? context.status })
  }

  log(message, channel = 'engine', extra = {}) {
    if(this.cfg && !this.cfg.debug && channel !== 'errors')return
    const secrets=Object.entries(this.cfg||{}).filter(([k])=>/key|token|password/i.test(k)).map(([,v])=>v)
    const safe=redact(message,secrets)
    this.logger(safe)
    try {
      const dir=this.project.saveDir(this.cfg)
      const { requestBody, responseBody, ...metadata } = extra
      const clean = Object.fromEntries(Object.entries(metadata).map(([k, v]) => [k, typeof v === 'string' ? redact(v, secrets) : v]))
      const event = { epoch: this.epoch, ...clean, at: beijingTime(), event: clean.event || 'message', message: safe }
      this._logChain = (this._logChain ?? Promise.resolve()).then(async () => {
        await appendEvent(dir, channel, event)
        if (requestBody !== undefined) await appendEvent(dir, 'requests', { ...event, requestBody: redactBody(requestBody, secrets) })
        if (responseBody !== undefined) await appendEvent(dir, 'requests', { ...event, responseBody: redactBody(responseBody, secrets) })
      }).catch(() => this.logger(event.at + ' 写入插件日志失败'))
      return this._logChain
    } catch { if (channel === 'errors') this.logger(beijingTime() + ' ' + safe) }
  }

  updateBeatLog(update) {
    if (this.cfg && !this.cfg.debug) return
    const file = path.join(this.project.saveDir(this.cfg), 'game_beats.log')
    const write = async () => {
      let text = ''
      try { text = await fs.readFile(file, 'utf8') }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      const rows = []
      const badLines = []
      const lines = text.trimEnd()
      for (const [index, line] of (lines ? lines.split('\n') : []).entries()) {
        let row
        try { row = JSON.parse(line) } catch {   }
        if (row?.event === 'beat.shown' && Number.isSafeInteger(row.turn) && typeof row.readKey === 'string'
          && typeof row.viewId === 'string' && BEAT_VIEW_ID.test(row.viewId)) rows.push(row)
        else badLines.push(index + 1)
      }
      const next = await update(rows)
      if (next || badLines.length) {
        await writeFileAtomic(file, (next ?? rows).slice(-100).map(row => JSON.stringify(row) + '\n').join(''), 'utf8', undefined, 0o600)
        if (badLines.length) this.logger(`逐拍日志已跳过 ${badLines.length} 条坏记录，前 10 个坏行号：${badLines.slice(0, 10).join(', ')}`)
      }
    }
    this._beatLogChain = (this._beatLogChain ?? Promise.resolve()).then(write)
      .catch(() => this.logger('写入逐拍日志失败'))
    return this._beatLogChain
  }

  logBeatViews(state, current, views, surface) {
    if ((this.cfg && !this.cfg.debug) || !Array.isArray(views) || views.at(-1)?.turn !== current.turn) return
    const receivedAt = Date.now()
    const currentKey = recordKey(current)
    const turns = new Set(views.map(view => view?.turn))
    const records = new Map([[currentKey, current]])
    if (views.length > 1) {
      for (const record of state.history) {
        if (turns.has(record.turn) && onLineage(record, state)) records.set(recordKey(record), record)
      }
    }
    return this.updateBeatLog(async rows => {
      const latestViews = new Map()
      const acceptView = viewId => {
        const separator = viewId.lastIndexOf('-')
        const client = viewId.slice(0, separator)
        const serial = Number.parseInt(viewId.slice(separator + 1), 36)
        if (!Number.isSafeInteger(serial) || serial <= (latestViews.get(client) ?? 0)) return false
        latestViews.set(client, serial)
        return true
      }
      for (const row of rows) acceptView(row.viewId)
      const readKeys = new Set(await this.loadReadKeys())
      const added = []
      for (const view of views) {
        const record = records.get(view?.readKey)
        if (!record || record.turn !== view.turn || typeof view.readAtEntry !== 'boolean' || typeof view.viewId !== 'string'
          || !BEAT_VIEW_ID.test(view.viewId) || !acceptView(view.viewId)) continue
        const readKey = recordKey(record)
        const shownAt = Number.isSafeInteger(view.shownAt) && view.shownAt >= Date.UTC(2000, 0, 1)
          && view.shownAt <= receivedAt + 5 * 60 * 1000 ? view.shownAt : receivedAt
        added.push({
          at: beijingTime(shownAt), event: 'beat.shown', viewId: view.viewId, surface, runId: state._runId,
          presentation: view.presentation === 'choices' ? 'choices' : 'dialogue',
          turn: record.turn, path: record.path ?? [], readKey,
          readAtEntry: view.readAtEntry, read: view.readAtEntry || readKeys.has(readKey),
          scene: record.scene ?? null, sceneAvailable: Boolean(this.project.sceneUrl(record.scene)),
          character: record.character ?? null, characters: record.characters ?? [],
          standing: record.standing ?? null, standings: record.standings ?? {}, standingAsset: this.standingUrlFor(record),
          voiceId: typeof record.voice === 'string' && record.voice ? path.parse(record.voice).name : null, voice: record.voice ?? null,
          voiceReadyAtEntry: view.voiceReadyAtEntry === true,
          chapter: record.chapter ?? '', bgm: record.bgm ?? null,
          isSpeech: Boolean(record.is_speech), viewpointChanged: record.viewpoint_changed === true,
          choiceCount: record.choices?.length ?? 0, textPreview: String(record.text ?? '').slice(0, 120),
        })
      }
      return added.length ? [...rows, ...added] : null
    })
  }

  async diagnoseLogs({ harness = false } = {}) {
    const dir=this.project.saveDir(this.cfg)
    const text=(await tailLog(path.join(dir,'ai_debug.log')))+'\n'+(await tailLog(path.join(dir,'engine_debug.log')))
    const result={at:Date.now(),...analyzeLogText(text),harnessAdvice:null}
    if(harness && this.selection && this.llm && !this.busy && !this._diagnosisBusy){
      this._diagnosisBusy=true
      try { result.harnessAdvice=redact(await this.generator.completeHarness({system:'根据脱敏计数给最多三条诊断建议，不改代码、不编造请求结果。',user:JSON.stringify(result),maxTokens:200,temperature:0.2,timeoutMs:5000})).slice(0,600) }
      catch(error){result.harnessUnavailable=redact(error.message)}finally{this._diagnosisBusy=false}
    }
    this.lastDiagnostic=result
    return result
  }

  updateSelection(selection, llm) {
    this.selection = selection
    this.llm = llm ?? this.llm
    if (this.generator) {
      this.generator.selection = selection
      this.generator.llm = this.llm
    }
  }

  async loadProject(settings) {
    if (this.disposed) throw new Error('作品已关闭')
    this.bumpEpoch()
    this.settings = settings ?? await readSettings(this.root)
    this.cfg = makeConfig(this.settings.values)
    const summary = await this.project.load(this.cfg)
    this.voiceFailures?.clear()
    const logModel = (message, meta) => {
      this.log(message, 'ai', meta)
      if (meta?.stage === 'failed' || ['model.validation-retry', 'model.validation-failed', 'model.transport-fallback'].includes(meta?.event)) {
        const { requestBody, responseBody, failure, ...details } = meta
        this.recordError(failure ?? message, { ...details, operation: meta.purpose || 'model' })
      }
    }
    this.generator = new Generator({
      project: this.project,
      cfg: this.cfg,
      llm: this.llm,
      selection: this.selection,
      log: logModel,
    })
    if (this.orchestrator) {
      try { this.orchestrator.dispose() } catch {  }
      this.orchestrator = null
    }
    this.orchestrator = new SubagentOrchestrator({
      ctx: this.ctx,
      project: this.project,
      cfg: this.cfg,
      root: this.root,
      log: logModel,
      getState: () => {
        if(!this.state)return null
        const state=this.generationState(this.state),memory=routeMemoryAt(this.state,this.state.path,this.state.cursor)
        state.diaries=memory.diaries;state.personaDetails=memory.personaDetails;state.chapters=memory.chapters
        return state
      },
      complete: (args) => this.generator.complete(args),
    })
    this.generator.orchestrator = this.orchestrator
    this.orchestrator.install()
    this.cfgBase = {
      contextRatio: this.cfg.contextRatio,
      harnessTimeout: this.cfg.harnessTimeout,
    }
    this.pacing.enabled = Boolean(this.cfg.pacingDoctor)
    if (!this.pacing.enabled) this.pacing.reset()
    this.applyPacing()
    clearInterval(this._diagnosticTimer)
    if(this.cfg.logDoctor){this._diagnosticTimer=setInterval(()=>{if(!this.disposed)this.diagnoseLogs({harness:this.cfg.doctor}).catch(()=>{})},this.cfg.logDoctorInterval*1000);this._diagnosticTimer.unref?.()}
    this.log('project loaded')
    return summary
  }

  async legacyMemoryStatus() {
    const dir=this.project.saveDir(this.cfg)
    const diaryNames=(await fs.readdir(path.join(dir,'diary')).catch(()=>[])).filter(name=>name.endsWith('.json'))
    return { personaDetails:Number(this.project.legacyPersonaMemoryCount||0), diaryFiles:diaryNames.length, hasLegacyChapters:existsSync(path.join(dir,'chapters.json')) }
  }

  async legacyMemoryStatus() {
    const directory=this.project.saveDir(this.cfg)
    const diaries=(await fs.readdir(path.join(directory,'diary')).catch(()=>[])).filter(name=>name.endsWith('.json')).length
    return { personaDetails:Number(this.project.legacyPersonaMemoryCount||0), diaryFiles:diaries, hasLegacyChapters:existsSync(path.join(directory,'chapters.json')) }
  }

  async bootstrap() {
    return {
      pluginVersion: '1.0-b',
      voiceProviders: VOICE_PROVIDERS,
      project: {
        ...this.project.summary(),
        legacyMemory: await this.legacyMemoryStatus(),
        legacyMemory: await this.legacyMemoryStatus(),
        textCps: this.cfg.textCps,
        beatMax: this.cfg.beatMax,
        planAhead: this.cfg.planAhead,
        playerSprite: this.cfg.playerSprite,
        titleBgmUrl: this.cfg.titleBgm ? this.project.bgmUrl(this.cfg.titleBgm) : null,
      },
      view: { textCps: this.cfg.textCps, beatMax: this.cfg.beatMax, planAhead: this.cfg.planAhead },
      framing: await this.readFraming(),
      doctorOn: Boolean(this.cfg.doctor),
      settings: { groups: maskSecretGroups(this.settings.groups), envOverrides: this.settings.envOverrides, file: this.settings.file, revision: this.settings.revision },
      mode: this.generator.mode,
      model: this.generator.modelLabel,
      saves: this.listSavesSync(),
      hasSave: this.listSavesSync().some((s) => s.slot === 'quick' && s.exists),
      state: this.state ? this.publicState() : null,
      epoch: this.epoch,
      livePlayback: this.canResumePlayback(),
      autostart: Boolean(this.cfg.autostart),
      host: this.cfg.host || 'harness',
      endpointTrust: await this.endpointTrust(),
      readKeys: await this.loadReadKeys(),
    }
  }

  activeEndpoints() {
    return {
      endpoint: this.generator?.mode === 'http' || (!this.generator?.mode && this.cfg.usingHarness === false) ? this.cfg.endpoint || '' : '',
      fallbackEndpoint: this.cfg.fallbackModel ? this.cfg.fallbackEndpoint || this.cfg.endpoint || '' : '',
      voiceEndpoint: this.cfg.voice ? this.cfg.voiceEndpoint || '' : '',
      imageEndpoint: [this.cfg.genScene, this.cfg.genStanding, this.cfg.genUiChoice, this.cfg.genUiDialogue, this.cfg.genUiTitle]
        .some((value) => [1, 2].includes(value)) ? this.cfg.imageEndpoint || '' : '',
    }
  }

  endpointFingerprint() { return JSON.stringify(this.activeEndpoints()) }

  endpointTrustPath() {
    return path.join(this.project.saveDir(this.cfg), '.endpoint-trust.json')
  }

  async endpointTrust() { return { changed: false, disabled: true, fingerprint: '', ...this.activeEndpoints() } }
  async assertEndpointsTrusted() {}
  async assertTextEndpointTrusted() {}
  async trustEndpoints() { return { ok: true, disabled: true } }


  heroAffection() {
    const h = this.project.heroine
    return h ? Number(h.affection ?? 0) : 0
  }

  newState() {
    const affections = {}
    for (const e of this.project.romanceEntries()) affections[e.name] = Number(e.affection ?? 0)
    return {
      _runId: randomUUID(),
      _schemaVersion: 1,
      turn: 0,
      affection: this.heroAffection(),
      affections,
      flags: [],
      history: [],
      scene: this.project.defaultScene(),
      mood: null,
      bgm: null,
      _bgm_turn: -99,
      _scene_turn: -99,
      chapter: '第一章',
      cursor: 0,
      path: [],
      chapter_start: 1,
      last: null,
      last_choice_turn: -99,
      _detail_at: 0,
      summary: '',
      diaries: {},
      chapters: { current: 1, chapters: [] },
      personaDetails: {},
      routeMemory: emptyRouteMemory(),
    }
  }

  publicState() {
    const s = this.state
    if (!s) return null
    return {
      epoch: this.epoch, turn: s.turn, affection: s.affection, affections: s.affections, flags: s.flags,
      scene: s.scene, bgm: s.bgm, chapter: s.chapter, cursor: s.cursor, path: s.path,
      last_choice_turn: s.last_choice_turn, records: s.history.length,
    }
  }

  async newGame({ opening = true } = {}) {
    return this.prepareNew({ opening })
  }

  async ensureState() {
    if (this.disposed) throw new Error('作品已关闭')
    const epoch = this.epoch
    if (this.state) return this.state
    const latest = await this.latestSave()
    if (this.disposed || this.epoch !== epoch) throw new Error('剧情状态已切换')
    if (this.state) return this.state
    if (latest) {
      const data = await this.readSlot(latest)
      if (this.disposed || this.epoch !== epoch) throw new Error('剧情状态已切换')
      if (this.state) return this.state
      if (data) {
        this.state = hydrateRouteMemory(this.stripMeta(data))
        return this.state
      }
    }
    this.state = this.newState()
    return this.state
  }


  async generateNext(plotPath, state, count, source = 'manual') {
    const epoch = this.epoch
    this.assertCurrent(state, epoch)
    await this.assertEndpointsTrusted('text')
    this.assertCurrent(state, epoch)
    const snapshot = this.generationState(state)
    const key = this.frontierKey(state, snapshot)
    const jobs = this.generationJobs ??= new Map()
    let job = jobs.get(key)
    if (!job) {
      job = { stages: {}, promise: null, count: Number(count) > 0 ? Number(count) : this.cfg.planAhead }
      jobs.set(key, job)
    }
    const trace = { source, frontier: key.slice(0, 16), turn: snapshot.cursor, path: [...(plotPath ?? snapshot.path)], epoch }
    if (!job.promise) {
      const generator = this.generator
      job.settled = false
      job.promise = Promise.resolve().then(() => generator.batch(snapshot, job.count, job.stages, trace))
      job.promise.then(() => { job.settled = true }, () => { job.settled = true; job.promise = null })
      for (const [oldKey, oldJob] of jobs) {
        if (jobs.size > 16 && oldJob.settled && oldKey !== key) jobs.delete(oldKey)
      }
    } else this.log('复用同一剧情生成任务', 'engine', { ...trace, event: 'generation.join' })
    const promise = job.promise
    this.busy = { epoch, key, promise }
    try {
      const batch = await promise
      this.assertCurrent(state, epoch)
      if (this.frontierKey(state) !== key) {
        this.log('生成输入已变化，保留旧结果供匹配时复用', 'engine', { ...trace, event: 'generation.stale' })
        throw Object.assign(new Error('生成输入已变化，请使用当前进度重试'), { code: 'generation-stale' })
      }
      return batch
    } finally {
      if (this.busy?.promise === promise && this.busy.epoch === epoch) this.busy = null
      if (epoch === this.epoch && this._prefetchPending) {
        this._prefetchPending = false
        setImmediate(() => { if (epoch === this.epoch) this.prefetchNext() })
      }
    }
  }


  applyPacing() {
    const base = this.cfgBase
    if (!base || !this.cfg) return
    const pacing = this.pacing
    this.cfg.contextRatio = pacing.ctxRatio ? Math.max(0.3, base.contextRatio * pacing.ctxRatio) : base.contextRatio
    this.cfg.harnessTimeout = base.harnessTimeout * pacing.timeoutScale
    if (this.generator) this.generator.cfg = this.cfg
    if (this.orchestrator) this.orchestrator.castChunk = pacing.castChunk
  }

  async saveAuto(epoch) {
    if (!this.state) return
    const state = this.state
    const ownedEpoch = epoch ?? this.epoch
    const current = () => !this.disposed && this.state === state && this.epoch === ownedEpoch
    if (epoch !== undefined && epoch !== this.epoch) return
    try {
      const data = JSON.parse(JSON.stringify(this.state))
      data._time = Date.now() / 1000
      data._affection = this.state.affection ?? 0
      data._chapter = this.state.chapter ?? ''
      const file = path.join(this.project.saveDir(this.cfg), 'slot_auto.json')
      await fs.mkdir(path.dirname(file), { recursive: true })
      await writeFileAtomic(file, JSON.stringify(data), 'utf8', current)
    } catch (error) {
      this.recordError(error, { operation: 'auto-save' })
    }
  }

  async nextBatch(commit, owner) {
    if (this._nextPromise && this._nextOwner === owner) return this._nextPromise
    const promise = this.nextBatchOnce(commit)
    this._nextPromise = promise
    this._nextOwner = owner
    try { return await promise } finally { if (this._nextPromise === promise) this._nextPromise = null }
  }

  async nextPosition() {
    const state = await this.ensureState()
    return { state, epoch: this.epoch, cursor: state.cursor }
  }

  assertNextPosition({ state, epoch, cursor }) {
    this.assertCurrent(state, epoch)
    if (state.cursor !== cursor) throw Object.assign(new Error('当前播放位置已变化'), { code: 'play-position-stale', status: 409 })
  }

  async nextBatchOnce(commit = run => run()) {
    const prepared = await this.prepareNext(await this.nextPosition())
    return commit(() => this.commitNext(prepared))
  }

  async prepareNext(position) {
    const { state, epoch } = position
    this.assertNextPosition(position)
    const pathKey = JSON.stringify(state.path ?? [])
    const decisions = branchChoices(state)
    const branchJob = this.branchJobs?.get(JSON.stringify([decisions.at(-1), state.path]))
    if (branchJob && !this.replayAhead(state).length) {
      await branchJob
      this.assertNextPosition(position)
    }
    const ahead = this.replayAhead(state)
    if (ahead.length) return { position, ahead }
    const choice = this.choicesOf(state)
    if (choice.choices.length) return { position, choices: choice.choices }
    const key = this.frontierKey(state)
    const startedAt = Date.now()
    const readyAtDemand = Boolean(this.prefetch && this.prefetchKey === key && this.prefetchEpoch === epoch)
    if (this.prefetchPromise && this.prefetchPath === pathKey && this.prefetchEpoch === epoch) {
      const failure = await this.prefetchPromise
      this.assertCurrent(state, epoch)
      if (failure && this.frontierKey(state) === key) { this._prefetchError = null; throw failure }
    }
    const hit = Boolean(this.prefetch && this.prefetchPath === pathKey && this.prefetchEpoch === epoch && this.prefetchKey === key)
    if (this._prefetchFailureKey === key && this._prefetchError) {
      const error = this._prefetchError
      this._prefetchError = null
      throw error
    }
    const activeKey = this.frontierKey(state)
    const batch = hit && activeKey === key ? this.prefetch : await this.generateNext(state.path, state)
    this.assertNextPosition(position)
    return { position, batch, activeKey, sourceKey: activeKey, startedAt, readyAtDemand }
  }

  async commitNext(prepared, { holdCursor = false } = {}) {
    const { position, ahead, choices, batch, activeKey, sourceKey, startedAt, readyAtDemand } = prepared
    const { state, epoch } = position
    this.assertNextPosition(position)
    if (ahead) {
      for (const record of ahead) {
        if (record._newCharacters?.length) await this.adoptCharacters({ new_characters: record._newCharacters }, state, epoch)
      }
      this.assertNextPosition(position)
      this.primePlayback(ahead.length)
      return { state: this.publicState(), batch: { beats: ahead.map(r => this.recordView(r)), choices: ahead.at(-1).choices ?? [] } }
    }
    if (choices) return { state: this.publicState(), batch: { beats: [], choices } }
    if (this.frontierKey(state) !== activeKey) {
      throw Object.assign(new Error('剧情生成输入已变化'), { code: 'generation-stale' })
    }
    this.prefetch = null; this.prefetchPath = null; this.prefetchPromise = null
    if (!holdCursor) await this.clearFuture()
    this.assertNextPosition(position)
    let applied
    if (holdCursor) {
      if (batch.new_characters?.length && !prepared.adopted) {
        await this.adoptCharacters(batch, state, epoch)
        this.assertNextPosition(position)
        prepared.adopted = true
        prepared.activeKey = this.frontierKey(state)
      }
      let finishWrite
      this._nextWrite = new Promise(resolve => { finishWrite = resolve })
      try {
        applied = await this.appendBatch(state, batch, state.path, { holdCursor: true })
        this._maintenanceAt = { turn: applied.to, batch }
      } finally {
        this._nextWrite = null
        finishWrite()
      }
      await this.clearFuture()
    } else {
      applied = await this.appendBatch(state, batch, state.path)
    }
    this.generationJobs?.delete(sourceKey)
    this.assertCurrent(state, epoch)
    if (this.cfg.voice) this.ensureVoice(state).catch(error => this.recordError(error, { operation: 'voice-prepare' }))
    await this.saveAuto(epoch)
    this.assertCurrent(state, epoch)
    this.pacing.record({ waitMs: Date.now() - startedAt, latencyMs: this._lastLatency, hit: readyAtDemand })
    this.applyPacing()
    this.primePlayback(applied.beats.length)
    return { state: this.publicState(), batch: applied }
  }

  primePlayback(remaining) {
    const state = this.state
    if (!state?.history?.length || this.disposed) return
    const frontier = this.generationState(state)
    const { record, choices } = this.choicesOf(frontier)
    if (record && choices.length) {
      this.warmBranches(record, choices, -1, frontier, true)
      return
    }
    const available = Number.isFinite(remaining) ? remaining : this.replayAhead(state).length + 1
    const target = available <= 5 ? 8 : available <= 10 ? 12 : this.cfg.planAhead
    this.prefetchNext(Math.min(this.cfg.planAhead, target))
  }

  prefetchStatus() {
    return {
      phase: this.prefetch ? 'ready' : this.prefetchPromise ? 'running'
        : this._prefetchFailures ? 'failed' : 'idle',
      bufferedBeats: this.prefetch?.beats?.length ?? 0,
      failures: this._prefetchFailures ?? 0,
      latencyMs: this._lastLatency ?? 0,
    }
  }

  prefetchNext(count) {
    const state = this.state
    if (this.disposed || !state || this._chapterTask) return
    const frontier = this.generationState(state)
    if (this.choicesOf(frontier).choices.length) return
    const pathKey = JSON.stringify(state.path ?? [])
    const key = this.frontierKey(state)
    const epoch = this.epoch
    if (this.prefetch && this.prefetchKey === key && this.prefetchEpoch === epoch) return
    if (this.prefetch) this.prefetch = null
    if (this.prefetchPromise) {
      if (this.prefetchKey !== key || this.prefetchEpoch !== epoch) this._prefetchPending = true
      return
    }
    if (this._prefetchFailureKey !== key) {
      this._prefetchFailureKey = key
      this._prefetchFailures = 0
      this._prefetchError = null
    }
    if ((this._prefetchFailures ?? 0) > 0) return
    if (this.busy) { this._prefetchPending = true; return }
    this.prefetchPath = pathKey
    this.prefetchKey = key
    this.prefetchEpoch = epoch
    const startedAt = Date.now()
    const pending = (async () => {
      try {
        const batch = await this.generateNext(state.path, state, count, 'prefetch')
        this.assertCurrent(state, epoch)
        if (this.prefetchPath !== pathKey || this.frontierKey(state) !== key) return
        this._lastLatency = Date.now() - startedAt
        this._prefetchFailures = 0
        this.prefetch = batch
        await this.saveFuture(batch, pathKey, key, epoch)
      } catch (error) {
        if (epoch !== this.epoch || state !== this.state || this.disposed) return
        if (this.frontierKey(state) !== key) return
        this._prefetchFailures = 1
        this._prefetchError = error
        this.recordError(error, { operation: 'prefetch', frontier: key.slice(0, 16), path: [...state.path] })
        return error
      }
    })()
    this.prefetchPromise = pending
    pending.finally(() => {
      if (this.prefetchPromise !== pending) return
      this.prefetchPromise = null
      if (this._prefetchPending && epoch === this.epoch && !this.disposed) {
        this._prefetchPending = false
        this.prefetchNext()
      }
    })
  }

  async appendBatch(state, batch, plotPath, { background = false, deferMaintenance = false, holdCursor = false } = {}) {
    const owner = state
    let original
    const visible = holdCursor ? Object.fromEntries([
      'cursor', 'affections', 'affection', 'flags', 'scene', 'bgm', 'chapter', '_scene_pos', '_bgm_pos',
    ].map(key => [key, state[key]])) : null
    const epoch = this.epoch
    const recent = new Set()
    for (const r of lineageRecords(state, { throughCursor: false }).slice(-30)) {
      const key = String(r.text ?? '').replace(/\s+/g, '')
      if (key.length >= 12) recent.add(key)
    }
    const sourceBeats = Array.isArray(batch.beats) ? batch.beats : []
    const beats = sourceBeats.filter(beat => {
      const key = String(beat.text ?? '').replace(/\s+/g, '')
      if (key.length < 12) return true
      if (recent.has(key)) return false
      recent.add(key)
      return true
    })
    if (holdCursor && !beats.length) throw new Error('本段没有新的剧情拍')
    if (!background) {
      this.assertCurrent(state, epoch)
      if (!holdCursor) await this.adoptCharacters(batch, state, epoch)
    }
    if (holdCursor) {
      original = { ...owner }
      state = { ...original, history: [...original.history] }
    }
    const start = (state.history ?? []).reduce((max, r) => Math.max(max, Number(r.turn ?? 0)), 0) + 1
    const newRecords = []
    let effectiveBgm = state.bgm ?? null
    let effectiveScene = state.scene ?? this.project.defaultScene()
    const basePosition = lineageRecords(state, { throughCursor: false }).length
    let scenePosition = state._scene_pos ?? positionOf(state, state._scene_turn ?? -99)
    let bgmPosition = state._bgm_pos ?? positionOf(state, state._bgm_turn ?? -99)
    for (const b of beats) {
      const sequence = basePosition + newRecords.length + 1
      if (b.bgm !== null && b.bgm !== undefined) {
        if (b.bgm !== effectiveBgm) { bgmPosition = sequence; state._bgm_turn = start + newRecords.length }
        effectiveBgm = b.bgm
      }
      if (b.scene !== null && b.scene !== undefined) {
        if (b.scene !== effectiveScene) { scenePosition = sequence; state._scene_turn = start + newRecords.length }
        effectiveScene = b.scene
      }
      scenePosition = b._scene_pos ?? scenePosition
      bgmPosition = b._bgm_pos ?? bgmPosition
      let character = b.character ?? b.speaker
      if (isNarrator(character)) character = NARRATOR
      else character = String(character).trim()
      const record = {
        turn: start + newRecords.length,
        path: [...plotPath],
        character,
        characters: Array.isArray(b.characters) ? b.characters : [],
        speaker: character === NARRATOR ? '' : character,
        standings: b.standings ?? {},
        is_speech: b.is_speech ?? (character !== NARRATOR),
        viewpoint_changed: b.viewpoint_changed === true && character !== NARRATOR && b.is_speech !== false,
        portrait: b.portrait ?? character,
        standing: b.standing ?? null,
        text: String(b.text ?? ''),
        scene: effectiveScene,
        mood: b.standing ?? b.mood ?? state.mood ?? null,
        shot: b.shot ?? 'medium',
        bgm: effectiveBgm,
        affection: state.affection ?? 0,
        flags: [...(state.flags ?? [])],
        chapter: state.chapter,
        bgmUrl: this.project.bgmUrl(effectiveBgm),
        _affections: { ...(state.affections ?? {}) },
        _branchChoices: branchChoices(state),
        _flags: [...(state.flags ?? [])],
        _affection: state.affection ?? 0,
        _scene_pos: scenePosition,
        _bgm_pos: bgmPosition,
      }
      state.history.push(record)
      newRecords.push(record)
    }
    if (background && newRecords.length && batch.new_characters?.length) newRecords[0]._newCharacters = batch.new_characters
    if (newRecords.length) {
      newRecords[newRecords.length-1]._nextHint = batch.next ?? state.last
      if (batch.gal_next_event && newRecords.length === sourceBeats.length) {
        newRecords.at(-1).gal_next_event = batch.gal_next_event
      }
      state.bgm = effectiveBgm
      state.scene = effectiveScene
      state._scene_pos = scenePosition
      state._bgm_pos = bgmPosition
    }

    state.cursor = newRecords.length ? newRecords[newRecords.length - 1].turn : state.cursor
    state.turn = Math.max(Number(state.turn ?? 0), Number(state.cursor ?? 0))
    state.last = batch.next ?? state.last

    if (this.cfg.enableChapter) {
      if (!background) {
        const currentChapters = (await this.loadChapters(state)) ?? { current: 1, chapters: [] }
        const chapters = holdCursor ? structuredClone(currentChapters) : currentChapters
        this.assertCurrent(owner, epoch)
        const cur = chapterOf(chapters, chapters.current) ?? { no: chapters.current }
        if (batch.chapter && String(batch.chapter).trim() && batch.chapter !== cur.title) {
          cur.title = String(batch.chapter).trim()
          if (!chapters.chapters.includes(cur)) chapters.chapters.push(cur)
          if (holdCursor) state.routeMemory = structuredClone(state.routeMemory)
          await this.saveChapters(state, chapters)
        }
        state.chapter = cur.title ?? state.chapter
      } else if (batch.chapter && String(batch.chapter).trim()) {
        state.chapter = String(batch.chapter).trim()
      }
      for (const r of newRecords) r.chapter = state.chapter
      if (batch.choices?.length) state.lastChoiceRecords = newRecords.map((r) => r.turn)
    } else {
      state.chapter = ''
    }

    let decision
    if (batch.choices?.length) {
      decision = newRecords.at(-1) ?? lineageRecords(state, { throughCursor: false })
        .filter(row => row.path.length === plotPath.length).at(-1)
      if (decision) decision.choices = batch.choices
    }
    if (!this.cfg.endless && batch.ending) state.ended = String(batch.ending)
    if (state._full_inject || batch._full_inject) {
      state._injected_at = state.cursor
      state._inject_model = this.generator.modelLabel
      delete state._full_inject
    }

    const end = state.cursor
    const branchBase = !background && decision ? structuredClone(state) : null
    if (holdCursor) {
      Object.assign(state, visible)
      if (state.routeMemory !== original.routeMemory && owner.routeMemory) mergeRouteMemory(state, owner.routeMemory)
      await this.writeHistory({ required: true, staged: state })
      this.assertCurrent(owner, epoch)
      if (state.routeMemory !== original.routeMemory && owner.routeMemory) mergeRouteMemory(state, owner.routeMemory)
      for (const [key, value] of Object.entries(state)) {
        if (value !== original[key]) owner[key] = value
      }
    } else if (!background) {
      this.assertCurrent(owner, epoch)
      await this.writeHistory()
    }
    if (branchBase) this.warmBranches(decision, batch.choices, -1, branchBase, true)
    if (!background) this.lastBatchInfo = { count: newRecords.length, start, end }

    if (!background && !deferMaintenance && !holdCursor) {
      this.afterBatch(state, batch).catch(error => this.recordError(error, { operation: 'after-batch' }))
    }

    const view = {
      ...batch,
      beats: newRecords.map(record => this.recordView(record)),
      from: start,
      to: end,
    }
    return view
  }

  standingUrlFor(record) {
    if (!record.standings || !Object.keys(record.standings).length) {
      const p = this.project.resolvePersona(record.character)
      if (!p || record.standing === null || record.standing === undefined) return null
      return this.project.standingUrl(p.dir, record.standing)
    }
    const out = {}
    for (const [name, sid] of Object.entries(record.standings)) {
      const p = this.project.resolvePersona(name)
      out[name] = p ? this.project.standingUrl(p.dir, sid) : null
    }
    return out
  }

  async afterBatch(state, batch) {
    const epoch = this.epoch
    const stale = () => this.disposed || epoch !== this.epoch || state !== this.state
    if (stale()) return
    if (this.cfg.enableChapter) {
      const chapterTask = this.maybeRollChapter(state, epoch)
      this._chapterTask = chapterTask
      try { await chapterTask } finally {
        if (this._chapterTask === chapterTask) {
          this._chapterTask = null
          if (!stale()) this.primePlayback()
        }
      }
      if (stale()) return
    }
    if (this.cfg.diaryEvery > 0 && positionOf(state) >= positionOf(state, state._diary_at ?? 0) + this.cfg.diaryEvery) {
      await this.writeDiaries(state, epoch)
      if (stale()) return
      state._diary_at = state.cursor
    }
    if (positionOf(state) >= positionOf(state, state._detail_at ?? 0) + this.cfg.detailInterval) {
      await this.refreshDetail(state, epoch)
      if (stale()) return
      state._detail_at = state.cursor
    }
    if (this.cfg.voice) {
      await this.ensureVoice(state, { all: Boolean(this.cfg.voiceBackfill) }).catch((e) => this.log('voice: ' + e.message))
      if (stale()) return
    }
    if ([1, 2].includes(this.cfg.genScene) || [1, 2].includes(this.cfg.genStanding)) {
      await this.ensureArt(state, epoch).catch((e) => this.log('art: ' + e.message))
    }
  }


  async prepareNew({ opening = true } = {}) {
    const epoch = this.bumpEpoch()
    this.state = this.newState()
    const state = this.state
    this.busy = null; this.prefetch = null; this.prefetchPath = null; this.prefetchPromise = null
    state.chapters = { current: 1, chapters: [] }; state.diaries = {}; state.personaDetails = {}; state.routeMemory = emptyRouteMemory()
    await this.clearFuture()
    await this.writeHistory(); this.assertCurrent(state, epoch)
    const batch = opening && this.project.opening?.beats?.length
      ? { ...JSON.parse(JSON.stringify(this.project.opening)), _opening: true }
      : await this.generateNext(state.path, state)
    this.assertCurrent(state, epoch)
    const applied = await this.appendBatch(state, batch, state.path, { deferMaintenance: true })
    state._openingTurns = applied.beats.map(beat => Number(beat.turn))
    await this.writeHistory(); this.assertCurrent(state, epoch)
    const preparation = await this.prepareOpeningAssets(state, epoch)
    if (!preparation.ok) return { ready: false, preparation, state: this.publicState(), batch: null, record: null, ahead: [] }
    await this.saveAuto(epoch); this.primePlayback(applied.beats.length); this.assertCurrent(state, epoch)
    return { ready: true, preparation, state: this.publicState(), batch: this.refreshView(applied), ahead: [], record: null, resumed: false, voice: { enabled: Boolean(this.cfg.voice), ready: preparation.readyVoice } }
  }

  async prepareOpeningAssets(state = this.state, epoch = this.epoch) {
    const current = () => !this.disposed && this.state === state && this.epoch === epoch
    if (!state || !Array.isArray(state._openingTurns) || !state._openingTurns.length) throw new Error('没有可检查的开局剧情')
    const turnSet = new Set(state._openingTurns)
    const beats = state.history.filter(row => turnSet.has(Number(row.turn)) && JSON.stringify(row.path ?? []) === '[]').sort((a,b)=>a.turn-b.turn)
    const result = { ok: false, required: [], completed: [], failed: [], readyVoice: 0 }
    const jobs = new Map()
    for (const beat of beats) {
      const scene = String(beat.scene ?? '')
      if ([1,2].includes(this.cfg.genScene) && scene && !this.project.sceneUrl(scene)) jobs.set('scene:'+scene,{kind:'scene',id:scene})
      const persona = this.project.resolvePersona(beat.character)
      if ([1,2].includes(this.cfg.genStanding) && persona && beat.standing !== null && beat.standing !== undefined
          && !this.project.standingUrl(persona.dir,beat.standing)) jobs.set('standing:'+persona.dir+'/'+beat.standing,{kind:'standing',id:persona.dir+'/'+beat.standing})
    }
    result.required.push(...[...jobs.values()].map(job=>({kind:job.kind,id:job.id})))
    const imageRequired = [1,2].includes(this.cfg.genScene) || [1,2].includes(this.cfg.genStanding)
    if (imageRequired && jobs.size && (!this.cfg.imageEndpoint || !this.cfg.imageModel || !this.cfg.imageKey)) {
      result.failed.push({kind:'image-config',error:'开局必需图片缺失，但生图地址、模型或Key未配置'})
    } else {
      for (const job of jobs.values()) {
        if (!current()) throw new Error('开局准备已取消：作品或进度变化')
        try { await this.generateArt(job,epoch); if(!current())throw new Error('开局准备已取消'); if(job.kind==='scene'?!this.project.sceneUrl(job.id):!this.project.standingUrl(job.id.split('/')[0],job.id.split('/')[1]))throw new Error('生成完成但产物未被作品重新加载识别');result.completed.push({kind:job.kind,id:job.id}) }
        catch(error){result.failed.push({kind:job.kind,id:job.id,error:String(error?.message||error)})}
      }
    }
    const voiced = beats.filter(row=>row.is_speech && row.character!==NARRATOR && row.character!=='全员' && (row.character!=='我'||this.cfg.voicePlayer))
    if(this.cfg.voice && voiced.some(row=>!row.voice)){
      result.required.push({kind:'voice',count:voiced.filter(row=>!row.voice).length})
      if(!this.cfg.voiceKey) result.failed.push({kind:'voice-config',error:'开局人物语音未准备，语音Key未配置'})
      else {
        try { await this.ensureVoice({ ...state, history: voiced }, { all: true, retry: true }); if(!current())throw new Error('开局准备已取消') }
        catch(error){result.failed.push({kind:'voice',error:String(error?.message||error)})}
        const missing=voiced.filter(row=>!row.voice)
        result.readyVoice=voiced.length-missing.length
        if(missing.length && !result.failed.some(x=>x.kind==='voice')) result.failed.push({kind:'voice',error:`仍有${missing.length}句开场语音未生成`})
        if(!missing.length)result.completed.push({kind:'voice',count:voiced.length})
      }
    } else result.readyVoice=voiced.filter(row=>row.voice).length
    result.ok=result.failed.length===0
    state._openingPreparation={at:Date.now(),ok:result.ok,required:result.required,completed:result.completed,failed:result.failed}
    await this.writeHistory();this.assertCurrent(state,epoch)
    for (const item of result.failed) this.recordError(item.error, {
      operation: 'opening-assets', assetKind: item.kind, assetId: item.id,
    })
    return result
  }

  canResumePlayback() {
    return Boolean(this.state?.history?.length && this.state._openingPreparation?.ok !== false)
  }

  resumePlayback() {
    if (!this.canResumePlayback()) throw new Error('当前没有可接续的游玩进度')
    const state = this.state
    const record = lineageRecords(state).at(-1)
    return {
      state: this.publicState(),
      record: record ? this.recordView(record) : null,
      choices: this.choicesOf(state).choices,
      ahead: this.replayAhead(state).map(row => this.recordView(row)),
    }
  }

  async prepareContinue(slot) {
    const target = slot || 'quick'
    if (!await this.readSlot(target)) throw new Error(target === 'quick' ? '还没有快速存档' : '这个槽位是空的')
    const loaded = await this.load(target)
    const state = this.state
    const epoch = this.epoch
    if (loaded.record || loaded.ahead.length || loaded.choices.length) {
      if (!loaded.choices.length) this.prefetchNext(loaded.ahead.length <= 5 ? 8 : this.cfg.planAhead)
      const voice = await this.prepareVoice()
      this.assertCurrent(state, epoch)
      return { ...loaded, ahead: this.refreshAhead(loaded.ahead), batch: null, resumed: true, voice, slot: target }
    }
    const next = await this.nextBatch()
    this.assertCurrent(state, epoch)
    const voice = await this.prepareVoice()
    this.assertCurrent(state, epoch)
    return { ...loaded, ...next, resumed: true, voice, slot: target }
  }

  async prepareRestart() {
    const raw=await this.readSlot('quick')
    if(raw){
      const loaded=await this.load('quick')
      const rootRows=this.state.history.filter(r=>(r.path??[]).length===0).sort((a,b)=>a.turn-b.turn)
      const first=rootRows[0]
      if(first){
        this.state.path=[];this.state._branchChoices=[];this.restoreRecord(this.state,first);this.state.last_choice_turn=-99
        const decision=rootRows.find(r=>Array.isArray(r.choices)&&r.choices.length)
        const inferred=rootRows.filter(r=>!decision||Number(r.turn)<=Number(decision.turn)).map(r=>Number(r.turn))
        this.state._openingTurns=Array.isArray(this.state._openingTurns)&&this.state._openingTurns.length?this.state._openingTurns:inferred
        const preparation=await this.prepareOpeningAssets(this.state,this.epoch)
        if(!preparation.ok)return {...loaded,ready:false,preparation,state:this.publicState(),batch:null,record:null,ahead:[]}
        await this.writeHistory();this.primePlayback();return {...loaded,ready:true,preparation,state:this.publicState(),batch:null,record:this.recordView(first),ahead:this.replayAhead(this.state).map(r=>this.recordView(r)),choices:this.choicesOf(this.state).choices,resumed:true}
      }
    }
    if(this.state?.history?.length){
      const first=this.state.history.filter(r=>(r.path??[]).length===0).sort((a,b)=>a.turn-b.turn)[0]
      if(first){this.bumpEpoch();this.state.path=[];this.state._branchChoices=[];this.restoreRecord(this.state,first);this.state.last_choice_turn=-99
        const rootRows=this.state.history.filter(r=>(r.path??[]).length===0).sort((a,b)=>a.turn-b.turn),decision=rootRows.find(r=>Array.isArray(r.choices)&&r.choices.length)
        this.state._openingTurns=rootRows.filter(r=>!decision||Number(r.turn)<=Number(decision.turn)).map(r=>Number(r.turn))
        const preparation=await this.prepareOpeningAssets(this.state,this.epoch)
        if(!preparation.ok)return {ready:false,preparation,state:this.publicState(),batch:null,record:null,ahead:[]}
        await this.writeHistory();this.primePlayback();return {ready:true,preparation,state:this.publicState(),batch:null,record:this.recordView(first),ahead:this.replayAhead(this.state).map(r=>this.recordView(r)),choices:this.choicesOf(this.state).choices,resumed:true}
      }
    }
    return this.prepareNew()
  }


  async prepareVoice() {
    if (!this.cfg.voice) return { enabled: false, ready: 0, waitedMs: 0 }
    const started = Date.now()
    try {
      await Promise.race([
        this.ensureVoice(this.state),
        new Promise((resolve) => setTimeout(resolve, 6000)),
      ])
    } catch (error) {
      this.recordError(error, { operation: 'voice-prepare' })
    }
    const ready = (this.state?.history ?? []).filter((r) => r.voice).length
    return { enabled: true, ready, waitedMs: Date.now() - started }
  }

  refreshView(applied) {
    if (!applied || !Array.isArray(applied.beats)) return applied
    return {
      ...applied,
      beats: applied.beats.map((b) => {
        const rec = (this.state?.history ?? []).find(
          (r) => Number(r.turn) === Number(b.turn) && JSON.stringify(r.path) === JSON.stringify(b.path),
        )
        return rec ? this.recordView(rec) : b
      }),
    }
  }

  refreshAhead(ahead) {
    return (ahead ?? []).map((b) => {
      const rec = (this.state?.history ?? []).find(
        (r) => Number(r.turn) === Number(b.turn) && JSON.stringify(r.path) === JSON.stringify(b.path),
      )
      return rec ? this.recordView(rec) : b
    })
  }


  choicesOf(state) {
    const pathKey = JSON.stringify(state.path ?? [])
    const cursor = Number(state.cursor ?? 0)
    const last = [...(state.history ?? [])].filter((r) => JSON.stringify(r.path ?? []) === pathKey
      && Number(r.turn) === cursor && Array.isArray(r.choices) && r.choices.length).at(-1)
    return last ? { record: last, choices: last.choices } : { record: null, choices: [] }
  }


  async rememberChoices(record, ...indexes) {
    const keys = [...new Set(indexes.map(index => choiceReadKey(record, index)).filter(Boolean))]
    if (keys.length) {
      await this.saveReadKeys(keys).catch(error => this.recordError(error, { operation: 'choice-read', turn: record.turn }))
    }
  }

  async reopenChoice(record) {
    const chosen = record.chosen
    if (!Number.isInteger(chosen)) return undefined
    await this.rememberChoices(record, chosen)
    delete record.chosen
    return chosen
  }

  async choose(index, operationId, decisionTurn) {
    const state = await this.ensureState()
    const receipt = this.choiceReceipt
    if (operationId && receipt?.id === operationId) {
      if (receipt.index !== index || receipt.turn !== decisionTurn) throw new Error('选项请求与已提交操作不一致')
      return { ...receipt.result, state: this.publicState() }
    }
    const before = JSON.parse(JSON.stringify(state))
    const { record, choices } = this.choicesOf(state)
    if (!record || !choices.length || (decisionTurn !== undefined && decisionTurn !== record.turn)) {
      throw new Error('当前选择已变化，请回到当前剧情')
    }
    if (!Number.isInteger(index) || index < 0) throw new Error('选项不存在')
    const choice = choices[index]
    if (!choice) throw new Error('选项不存在')
    this.bumpEpoch({ keepJobs: true, keepBranches: true })
    const previousChoice = record.chosen
    record.chosen = index
    this.applyChoice(state, choice)
    state._branchChoices = [...branchChoices(before), record.turn]
    state.path = [...record.path, index]
    state.last_choice_turn = state.cursor
    state.cursor = record.turn
    state.last = choice.next ?? null
    delete state._frontierLast
    if (this.cfg.voice) this.ensureVoice(state).catch(error => this.recordError(error, { operation: 'voice-prepare' }))
    await this.writeHistory()
    const branchPath = [...state.path]
    const hasReplay = this.replayAhead(state).length > 0
    this.warmBranches(record, choices, index, before)
    await this.rememberChoices(record, previousChoice, index)
    const result = { state: this.publicState(), react: choice.react ?? '', path: branchPath, chosen: choice,
      hasReplay, choiceReadKey: choiceReadKey(record, index) }
    if (operationId) this.choiceReceipt = { id: operationId, index, turn: decisionTurn, result }
    return result
  }

  applyChoice(state, choice) {
    const add = Number(choice.add ?? 0) || 0
    const targetName = choice.target ? String(choice.target).trim() : null
    const target = targetName ? this.project.resolvePersona(targetName) : this.project.heroine
    if (target && this.project.isRomance(target) && add) {
      const cur = state.affections[target.name] ?? Number(target.affection ?? 0)
      state.affections[target.name] = Math.max(0, Math.min(100, cur + add))
      if (this.project.heroine && target.name === this.project.heroine.name) {
        state.affection = state.affections[target.name]
      }
    }
    if (choice.flag) {
      const flag = String(choice.flag)
      if (!(state.flags ?? []).includes(flag)) state.flags = [...(state.flags ?? []), flag]
    }
  }

  warmBranches(record, choices, chosenIndex, base, all = false) {
    const basePath = [...record.path]
    const live = this.state
    const snapshot = JSON.parse(JSON.stringify(base ?? live))
    const decisionPath = [...branchChoices(snapshot), record.turn]
    choices.forEach((choice, i) => {
      if (!all && i === chosenIndex) return
      const branchPath = [...basePath, i]
      const key = JSON.stringify([record.turn, branchPath])
      const cloned = { ...structuredClone(snapshot), path: branchPath, cursor: record.turn,
        _branchChoices: decisionPath, last_choice_turn: record.turn, last: choice.next ?? null }
      this.branchJobs ??= new Map()
      const jobs = this.branchJobs
      const hasReplay = () => this.replayAhead({ ...cloned, history: live.history }).length > 0
      if (jobs.has(key) || hasReplay()) return
      this.applyChoice(cloned, choice)
      const pending = (async () => {
        await this.assertEndpointsTrusted('text')
        if (this.state !== live || this.disposed || this.branchJobs !== jobs || hasReplay()) return
        const batch = await this.generator.batch(this.generationState(cloned), Math.min(6, this.cfg.planAhead))
        if (this.state !== live || this.disposed || this.branchJobs !== jobs) return
        await this.appendBranch(basePath, i, batch, cloned, this.epoch)
      })().catch(error => {
        if (this.branchJobs === jobs) this.recordError(error, { operation: 'branch-warm', turn: record.turn, path: branchPath })
      }).finally(() => { if (jobs.get(key) === pending) jobs.delete(key) })
      jobs.set(key, pending)
    })
  }


  async rewindTo(turn) {
    const state = await this.ensureState()
    const pathKey = JSON.stringify(state.path ?? [])
    const target = lineageRecords(state, { throughCursor: false }).find(
      (r) => r.turn === turn && JSON.stringify(r.path ?? []) === pathKey,
    )
    if (!target) return { state: this.publicState(), record: null }
    this.bumpEpoch({ keepJobs: true, keepBranches: true })
    const previousChoice = await this.reopenChoice(target)
    this.restoreRecord(state, target)
    if (target._affections && typeof target._affections === 'object') {
      state.affections = { ...target._affections }
      state.affection = Number(target._affection ?? state.affection ?? 0)
    }
    if (Array.isArray(target._flags)) state.flags = [...target._flags]
    await this.writeHistory()
    this.primePlayback()
    return { state: this.publicState(), record: this.recordView(target, previousChoice), choices: this.choicesOf(state).choices }
  }

  async appendBranch(basePath, index, batch, base, epoch) {
    const live = this.state
    if (!live || (epoch !== undefined && epoch !== this.epoch) || this.disposed) return
    const p = [...basePath, index]
    const pathKey = JSON.stringify(p)
    const shadow = structuredClone(base ?? live)
    shadow.path = p
    shadow._branchChoices = branchChoices(shadow)
    const hasReplay = () => this.replayAhead({ ...shadow, history: live.history }).length > 0
    if (hasReplay()) return
    shadow.history = lineageRecords(shadow)
    const jobs = this.branchJobs
    await this.appendBatch(shadow, batch, p, { background: true })
    if (this._nextWrite) await this._nextWrite
    if (this.disposed || this.state !== live || this.branchJobs !== jobs || hasReplay()) return
    let next = live.history.reduce((max, r) => Math.max(max, Number(r.turn ?? 0)), 0) + 1
    for (const r of shadow.history.filter((r) => JSON.stringify(r.path) === pathKey)) {
      r.turn = next++
      live.history.push(r)
    }
    await this.writeHistory()
  }


  async rewind(steps = 1) {
    const state = await this.ensureState()
    let cursor = state.cursor
    let target = null
    for (let i = 0; i < Math.max(1, steps); i += 1) {
      const prev = lineageRecords(state)
        .filter((r) => JSON.stringify(r.path) === JSON.stringify(state.path) && r.turn < cursor)
        .sort((a, b) => b.turn - a.turn)[0]
      if (!prev) break
      target = prev
      cursor = prev.turn
    }
    if (!target) return { state: this.publicState(), record: null }
    this.bumpEpoch({ keepJobs: true, keepBranches: true })
    const previousChoice = await this.reopenChoice(target)
    this.restoreRecord(state, target)
    if (target._affections && typeof target._affections === 'object') {
      state.affections = { ...target._affections }
      state.affection = Number(target._affection ?? state.affection ?? 0)
    }
    if (Array.isArray(target._flags)) state.flags = [...target._flags]
    await this.writeHistory()
    this.primePlayback()
    return { state: this.publicState(), record: this.recordView(target, previousChoice), choices: this.choicesOf(state).choices }
  }

  async lastChoice() {
    const state = await this.ensureState()
    const isAncestor = (a, b) => Array.isArray(a) && Array.isArray(b)
      && a.length <= b.length && a.every((v, i) => v === b[i])
    const rec = lineageRecords(state).reverse().find(
      (r) => isAncestor(r.path ?? [], state.path ?? []) && Number(r.turn) <= Number(state.cursor)
        && Array.isArray(r.choices) && r.choices.length,
    )
    if (!rec) return { state: this.publicState(), record: null }
    this.bumpEpoch({ keepJobs: true, keepBranches: true })
    state._branchChoices = rec._branchChoices ?? branchChoices(state, rec.path, rec.turn)
    state.path = [...rec.path]
    const previousChoice = await this.reopenChoice(rec)
    this.restoreRecord(state, rec)
    state.last_choice_turn = rec.turn - 1
    if (rec._affections && typeof rec._affections === 'object') {
      state.affections = { ...rec._affections }
      state.affection = Number(rec._affection ?? state.affection ?? 0)
    }
    if (Array.isArray(rec._flags)) state.flags = [...rec._flags]
    await this.writeHistory()
    this.primePlayback()
    return { state: this.publicState(), record: this.recordView(rec, previousChoice), choices: rec.choices }
  }

  async records({ limit = 200, path: plotPath } = {}) {
    const state = await this.ensureState()
    const p = plotPath ?? state.path
    const cursor = Number(state.cursor ?? 0)
    const list = lineageRecords(p === state.path ? state : { ...state, path: p, _branchChoices: undefined, cursor })
    const sliced = list.slice(-limit)
    return {
      records: sliced.flatMap((r) => {
        const view=this.recordView(r)
        const selected=(r.path??[]).length<state.path.length?state.path[(r.path??[]).length]:r.chosen
        const choice=r.choices?.[selected]
        return choice?[view,{...view,kind:'choice',text:'选择：'+choice.label,character:'选择',is_speech:false,voice:null,voiceUrl:null,choiceIndex:selected}]:[view]
      }),
      hasMore: list.length > sliced.length,
      total: list.length,
    }
  }

  recordView(r, lastChosen = r.chosen) {
    const view = {
      ...r,
      sceneUrl: this.project.sceneUrl(r.scene),
      standingUrl: this.standingUrlFor(r),
      bgmUrl: this.project.bgmUrl(r.bgm),
      voiceUrl: r.voice ? this.project.assetUrl(r.voice) : null,
    }
    delete view.gal_next_event
    if (r.choices?.length) {
      view.choiceReadKeys = r.choices.map((_, index) => choiceReadKey(r, index))
      if (Number.isInteger(lastChosen)) view.lastChosen = lastChosen
    }
    return view
  }


  async loadChapters(state = this.state) {
    return routeMemoryAt(state).chapters
  }

  async saveChapters(state, data) {
    return updateRouteMemory(state, { chapters: data }).chapters
  }

  async maybeRollChapter(state, epoch) {
    if (epoch !== undefined && epoch !== this.epoch) return
    const turn = state.cursor
    const chapters = routeMemoryAt(state, state.path, turn).chapters
    const cur = chapterOf(chapters, chapters.current)
    const start = cur?.begin_turn ?? 0
    if (positionOf(state) - positionOf(state, start) < this.cfg.chapterLength) return
    const nextNo = chapters.current + 1
    if (chapterOf(chapters, nextNo)) return
    let outline = null
    try {
      if (epoch !== undefined && epoch !== this.epoch) return
      outline = await this.generator.json({
        schema: CHAPTER_OUTPUT,
        system: '你负责给视觉小说写章节大纲，只输出 JSON。',
        user: `当前章节：${state.chapter}\n最近剧情：\n${this.lineRecords(state, 8).map((r) => r.text).join('\n')}\n`
          + '请给下一章写大纲。只输出 {"title":"第N章 一个具体意象","begin":"开头","develop":"发展","end":"结尾"}，每项 40 字以内。',
        maxTokens: 400,
        temperature: 0.6,
      })
    } catch (error) {
      this.recordError(error, { operation: 'chapter-outline' })
    }
    if (epoch !== undefined && (epoch !== this.epoch || this.disposed || state !== this.state)) return
    const chapter = {
      no: nextNo,
      title: outline?.title || `第${nextNo}章`,
      begin: outline?.begin || '',
      develop: outline?.develop || '',
      end: outline?.end || '',
      begin_turn: turn,
    }
    chapters.chapters.push(chapter)
    chapters.current = nextNo
    updateRouteMemory(state, { chapters }, state.path, turn)
    await this.writeHistory()
    if (this.disposed || this.epoch !== epoch || this.state !== state) return
    state.chapter = chapter.title
    this.log('chapter rolled to ' + chapter.title)
  }


  async writeDiaries(state, epoch) {
    const cast = this.project.entries.filter((e) => !['me', 'player'].includes(String(e.id).toLowerCase()) && e.name !== '我')
    const recent = this.lineRecords(state, this.cfg.historyFeed * 2)
    if (!recent.length) return
    for (const entry of cast.slice(0, 6)) {
      try {
        if (epoch !== undefined && epoch !== this.epoch) return
        const data = await this.generator.json({
          schema: DIARY_OUTPUT,
          system: '你以第一人称写角色日记，只输出 JSON。',
          user: `你是「${entry.name}」。人设：${(entry.body || '').slice(0, 800)}\n`
            + `最近发生：\n${recent.map((r) => (r.is_speech ? `${r.character}：${r.text}` : r.text)).join('\n')}\n`
            + '写一条 40 字以内的日记，只写她看到的事和对「我」的印象。只输出 {"text":"日记"}',
          maxTokens: 200,
          temperature: 0.8,
        })
        if (epoch !== undefined && (epoch !== this.epoch || this.disposed || state !== this.state)) return
        const text = String(data?.text ?? '').trim()
        if (!text) continue
        const entries = routeMemoryAt(state).diaries[entry.name] ?? []
        const diaryEntry = { time: Date.now(), day: state.chapter, chapter: state.chapter, text }
        if (epoch !== undefined && (epoch !== this.epoch || this.disposed || state !== this.state)) return
        updateRouteMemory(state, { diaryAppend: { [entry.name]: diaryEntry } })
        await this.writeHistory()
        if (epoch !== undefined && (epoch !== this.epoch || this.disposed || state !== this.state)) return
      } catch (error) {
        this.recordError(error, { operation: 'diary', characterId: entry.id })
      }
    }
    await this.writeHistory()
  }

  async refreshDetail(state, epoch = this.epoch) {
    const heroine = this.project.heroine
    if (!heroine) return
    const recent = this.lineRecords(state, this.cfg.historyFeed * 2)
    if (!recent.length) return
    try {
      const existing = routeMemoryAt(state).personaDetails[heroine.id] ?? []
      const data = await this.generator.json({
        schema: DETAIL_OUTPUT,
        system: '你负责整理视觉小说的人物设定，只输出 JSON。',
        user: `人物：${heroine.name}\n已有序列表：\n${existing.map((x) => '- ' + x).join('\n') || '（空）'}\n\n`
          + `最近剧情：\n${recent.map((r) => (r.is_speech ? `${r.character}：${r.text}` : r.text)).join('\n')}\n\n`
          + `把新剧情里值得长期记住的设定（爱好、习惯、口头禅、关系变化、重要事件）合并进去，去掉重复和过时的，保留最多 ${this.cfg.personaMax} 条，每条一句话。只输出 {"details":["...","..."]}`,
        maxTokens: 600,
        temperature: 0.4,
      })
      if (epoch !== undefined && epoch !== this.epoch) return
      const items = Array.isArray(data?.details) ? data.details.map((x) => String(x).trim()).filter(Boolean) : []
      if (items.length) {
        if (this.disposed || this.state !== state || this.epoch !== epoch) return
        updateRouteMemory(state, { personaDetails: { [heroine.id]: items } })
        await this.writeHistory()
        this.log('route memory updated: ' + items.length)
      }
    } catch (error) {
      this.recordError(error, { operation: 'persona-detail' })
    }
    await this.writeHistory()
  }

  async listDiary(state = this.state) {
    return Object.entries(routeMemoryAt(state).diaries).map(([name, entries]) => ({ name, count: entries.length, last: entries.at(-1) ?? null }))
  }

  async diaryEntries(name, state = this.state) {
    return routeMemoryAt(state).diaries[String(name)] ?? []
  }


  historyPath() {
    return path.join(this.project.saveDir(this.cfg), 'history.json')
  }

  async writeHistory({ required = false, staged } = {}) {
    if (!staged && this._nextWrite) await this._nextWrite
    const s = this.state
    if (!s) return
    const epoch = this.epoch
    const file = this.historyPath()
    const current = () => !this.disposed && this.state === s && this.epoch === epoch
    const snapshot = staged ?? s
    const data = {
      cursor: snapshot.cursor ?? 0,
      path: snapshot.path ?? [],
      chapter: snapshot.chapter ?? '',
      chapter_start: snapshot.chapter_start ?? 1,
      bgm: snapshot.bgm ?? null,
      _bgm_turn: snapshot._bgm_turn ?? -99,
      _scene_turn: snapshot._scene_turn ?? -99,
      _scene_pos: snapshot._scene_pos, _bgm_pos: snapshot._bgm_pos,
      affections: snapshot.affections ?? {},
      flags: snapshot.flags ?? [],
      summary: snapshot.summary ?? '',
      last: snapshot.last ?? null,
      last_choice_turn: snapshot.last_choice_turn ?? -99,
      _detail_at: snapshot._detail_at ?? 0,
      _diary_at: snapshot._diary_at ?? 0,
      _runId: snapshot._runId,
      _branchChoices: branchChoices(snapshot),
      diaries: snapshot.diaries ?? {},
      chapters: snapshot.chapters ?? { current: 1, chapters: [] },
      personaDetails: snapshot.personaDetails ?? {},
      routeMemory: snapshot.routeMemory ?? emptyRouteMemory(),
      _openingTurns: snapshot._openingTurns ?? [], _openingPreparation: snapshot._openingPreparation ?? null,
      records: snapshot.history ?? [],
    }
    const payload = JSON.stringify(data)
    const run = async () => {
      try {
        if (!current()) return
        await fs.mkdir(path.dirname(file), { recursive: true })
        await writeFileAtomic(file, payload, 'utf8', current, undefined, { requireSync: required })
      } catch (error) {
        this.recordError(error, { operation: 'history-write' })
        if (required) {
          this.assertCurrent(s, epoch)
          throw Object.assign(new Error('当前进度尚未保存，请重试'), { status: 503, code: 'progress-write-failed' })
        }
      }
    }
    const next = (this._historyWrite ?? Promise.resolve()).then(run, run)
    this._historyWrite = next.catch(() => {})
    return next
  }

  async readHistory() {
    try { return JSON.parse(await fs.readFile(this.historyPath(), 'utf8')) } catch { return null }
  }

  slotPath(slot) {
    return path.join(this.project.saveDir(this.cfg), `slot_${normalizeSlot(slot)}.json`)
  }

  async readSlot(slot) {
    try { return JSON.parse(await fs.readFile(this.slotPath(slot), 'utf8')) } catch { return null }
  }

  stripMeta(data) {
    const copy = { ...data }
    delete copy._time
    delete copy._affection
    delete copy._chapter
    delete copy._thumb
    delete copy._name
    if (!Array.isArray(copy.history)) copy.history = []
    return copy
  }

  listSavesSync() {
    const dir = this.project.saveDir(this.cfg)
    const cache = this._slotMetadata ??= new Map()
    return SLOTS.map((slot) => {
      const file = path.join(dir, `slot_${normalizeSlot(slot)}.json`)
      const shot = path.join(dir, `slot_${slot}.png`)
      let stamp = null
      try {
        const info = statSync(file, { bigint: true })
        stamp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
      } catch {   }
      let cached = cache.get(file)
      if (!cached || cached.stamp !== stamp) {
        let data = null
        try { if (stamp !== null) data = JSON.parse(readFileSync(file, 'utf8')) } catch {   }
        try { if (data) validateSave(data) } catch { data = null }
        const history = Array.isArray(data?.history) ? data.history : []
        cached = { stamp, metadata: {
          exists: Boolean(data), hasFiles: stamp !== null,
          time: data?._time ?? null, chapter: data?._chapter ?? '',
          affection: data?._affection ?? 0, thumb: data?._thumb ?? null,
          cursor: data?.cursor ?? 0, name: data?._name ?? '',
          text: history.find((r) => Number(r.turn) === Number(data.cursor) && onLineage(r, data))?.text ?? data?._thumb?.text ?? '',
        } }
        cache.set(file, cached)
        while (cache.size > 128) cache.delete(cache.keys().next().value)
      }
      const thumbUrl = existsSync(shot) ? this.project.assetUrl(this.project.relative(shot)) : null
      return { slot, ...JSON.parse(JSON.stringify(cached.metadata)), thumbUrl, label: slotLabel(slot) }
    })
  }

  async writeSlotPair(slot, data, image, commit = () => true) {
    const file=this.slotPath(slot), shot=path.join(path.dirname(file),`slot_${slot}.png`)
    await fs.mkdir(path.dirname(file),{recursive:true})
    let oldImage=null
    try{oldImage=await fs.readFile(shot)}catch(error){if(error.code!=='ENOENT')throw error}
    try {
      if(!commit())return false
      if(image)await writeFileAtomic(shot,image)
      else await fs.rm(shot,{force:true})
      const written=await writeFileAtomic(file,JSON.stringify(data),'utf8',commit)
      if(written===false)throw new Error('保存状态已切换')
      return true
    }catch(error){
      if(oldImage)await writeFileAtomic(shot,oldImage)
      else await fs.rm(shot,{force:true})
      throw error
    }
  }

  async save(slot, view) {
    const state = await this.ensureState()
    const epoch = this.epoch
    const current = () => !this.disposed && this.state === state && this.epoch === epoch
    const data = structuredClone(state)
    if (view?.cursor !== undefined && Number.isFinite(Number(view.cursor))) {
      data.cursor = Number(view.cursor)
    }
    const visible = (data.history ?? []).find(r => Number(r.turn) === Number(data.cursor) && onLineage(r, data))
    if (visible && visible.path?.length === data.path?.length) this.restoreRecord(data, visible)
    if (view?.scene) data.scene = view.scene
    data._time = Date.now() / 1000
    data._affection = data.affection ?? 0
    data._chapter = data.chapter ?? ''
    data._thumb = view?.thumb ?? null
    const previous = await this.readSlot(slot)
    if (previous?._name) data._name = previous._name
    for(const r of data.history)delete r._voicePending
    const shot=String(view?.thumbImage??'')
    const image=shot.startsWith('data:image/png;base64,')?Buffer.from(shot.slice(22),'base64'):null
    data._thumbImage=Boolean(image)
    await this.writeSlotPair(slot,data,image,current)
    this.assertCurrent(state, epoch)
    return this.listSavesSync()
  }

  async manageSlot({ action, slot, source, name, ...view }) {
    slot = normalizeSlot(slot)
    if (slot === 'auto') throw new Error('自动存档只读')
    const file = this.slotPath(slot)
    const shot = path.join(path.dirname(file), `slot_${slot}.png`)
    if (action === 'delete') {
      await fs.rm(file, {force:true}); await fs.rm(shot, {force:true})
    } else if (action === 'rename') {
      if (!isManualSlot(slot)) throw new Error('仅普通存档可命名')
      const data = await this.readSlot(slot)
      if (!data || !Array.isArray(data.history)) throw new Error('存档不可用')
      data._name = [...String(name ?? '').replace(/[\u0000-\u001f]/g,'').trim()].slice(0,64).join('')
      await writeFileAtomic(file, JSON.stringify(data))
    } else if (action === 'replace') {
      if (!isManualSlot(slot)) throw new Error('请使用Q.SAVE保存快速存档')
      await this.save(slot, view)
    } else if (action === 'copy') {
      source = normalizeSlot(source)
      if (!isManualSlot(slot) || !isManualSlot(source) || slot === source) throw new Error('请选择两个不同的普通槽位')
      const data = await this.readSlot(source)
      if (!data || !Array.isArray(data.history)) throw new Error('来源存档不可用')
      normalizeSave(data)
      let image = null
      try { image = await fs.readFile(path.join(path.dirname(file), `slot_${source}.png`)) } catch (error) { if(error.code!=='ENOENT')throw error }
      await this.writeSlotPair(slot,data,image)
    } else throw new Error('未知存档操作')
    return { saves:this.listSavesSync(), slot }
  }

  async load(slot) {
    const raw = await this.readSlot(slot)
    if(!raw)throw new Error('这个槽位是空的')
    const data = hydrateRouteMemory(this.stripMeta(normalizeSave(raw)))
    const previous = this.state
    const [auto, history] = await Promise.all([this.readSlot('auto'), this.readHistory()])
    const mergeOptions = { persistedIdentity: Boolean(raw._runId) }
    mergeContinuation(data, previous, mergeOptions)
    mergeContinuation(data, auto, mergeOptions)
    if (history?.records) mergeContinuation(data, { ...history, history: history.records }, mergeOptions)
    for(const r of data.history)delete r._voicePending
    const samePath = previous && JSON.stringify(previous.path)===JSON.stringify(data.path)
    const keepJobs = Boolean(samePath && previous._runId===data._runId && this.frontierKey(previous)===this.frontierKey(data))
    this.bumpEpoch({keepJobs})
    this.state=data
    const state=this.state, epoch=this.epoch
    const future = await this.loadFuture(JSON.stringify(state.path ?? []))
    this.assertCurrent(state, epoch)
    this.prefetch = future ?? null
    this.prefetchPath = future ? JSON.stringify(this.state.path ?? []) : null
    this.prefetchPromise = null
    this.prefetchEpoch = future ? this.epoch : null
    this.prefetchKey = future ? this.frontierKey(state) : null
    this.busy = null
    await this.writeHistory()
    this.assertCurrent(state, epoch)
    this.primePlayback()
    const lastRecord = lineageRecords(state).at(-1)
    const ahead = this.replayAhead(state).slice(0, 200).map((r) => this.recordView(r))
    return {
      state: this.publicState(),
      record: lastRecord ? this.recordView(lastRecord) : null,
      choices: this.choicesOf(this.state).choices,
      ahead,
    }
  }

  async latestSave() {
    let best = null
    for (const slot of SLOTS) {
      const data = await this.readSlot(slot)
      if (data && (best === null || (data._time ?? 0) > best.time)) best = { slot, time: data._time ?? 0 }
    }
    return best?.slot ?? null
  }

  async continueGame() {
    const quick = await this.readSlot('quick')
    if (!quick) return null
    return this.prepareContinue('quick')
  }

  async wipe() {
    this.bumpEpoch()
    const dir = await this.safeSaveDir()
    if (!dir) throw new Error('存档目录不在作品内，已拒绝清空')
    for (const fn of await fs.readdir(dir).catch(() => [])) {
      if (fn.startsWith('slot_') || fn === 'history.json') {
        await fs.rm(path.join(dir, fn), { force: true })
      }
    }
    await this.clearFuture()
    this.state = null
    this.prefetch = null
    this.prefetchPath = null
    this.prefetchPromise = null
    this.prefetchEpoch = null
    this.busy = null
    this._chaptersCache = null
  }

  async safeSaveDir() {
    const dir = this.project.saveDir(this.cfg)
    try {
      const realRoot = await fs.realpath(this.root)
      let realDir
      try {
        realDir = await fs.realpath(dir)
      } catch {
        realDir = path.resolve(dir)
      }
      const rel = path.relative(realRoot, realDir)
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null
      return realDir
    } catch {
      return null
    }
  }

  futurePath() {
    return path.join(this.project.saveDir(this.cfg), 'future.json')
  }

  async saveFuture(batch, pathKey, key = this.frontierKey(), epoch = this.epoch) {
    if (!batch || !Array.isArray(batch.beats) || !batch.beats.length) return
    const state = this.state
    const file = this.futurePath()
    try {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await writeFileAtomic(file, JSON.stringify({ version: 2, path: pathKey, frontier: key, beats: batch, at: Date.now() }), 'utf8',
        () => !this.disposed && epoch === this.epoch && this.state === state && this.frontierKey(state) === key)
    } catch (error) { this.recordError(error, { operation: 'future-write' }) }
  }


  async loadFuture(pathKey) {
    try {
      const data = JSON.parse(await fs.readFile(this.futurePath(), 'utf8'))
      if (data?.version === 2 && data.path === pathKey && data.frontier === this.frontierKey()
        && Array.isArray(data?.beats?.beats) && data.beats.beats.length) return data.beats
    } catch {   }
    return null
  }


  async clearFuture() {
    await fs.rm(this.futurePath(), { force: true }).catch(() => {})
  }

  readKeysPath() {
    return path.join(this.project.saveDir(this.cfg), 'read_keys.json')
  }

  async loadReadKeys() {
    try {
      const data = JSON.parse(await fs.readFile(this.readKeysPath(), 'utf8'))
      return Array.isArray(data) ? data.filter((k) => typeof k === 'string').slice(-5000) : []
    } catch { return [] }
  }

  async saveReadKeys(keys) {
    const list = Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : []
    if (!list.length) return { readKeys: await this.loadReadKeys() }
    const current = await this.loadReadKeys()
    const merged = [...new Set([...current, ...list])].slice(-5000)
    await writeFileAtomic(this.readKeysPath(), JSON.stringify(merged), 'utf8')
    const addedKeys = new Set(list)
    await this.updateBeatLog(rows => rows.some(row => !row.read && addedKeys.has(row.readKey))
      ? rows.map(row => addedKeys.has(row.readKey) ? { ...row, read: true } : row) : null)
    return { readKeys: merged }
  }

  voiceClonesPath() {
    return path.join(this.project.saveDir(this.cfg), 'voice_clones.json')
  }

  async loadVoiceClones() {
    try {
      const data = JSON.parse(await fs.readFile(this.voiceClonesPath(), 'utf8'))
      return data && typeof data === 'object' ? data : {}
    } catch { return {} }
  }

  async saveVoiceClones(map, { file=this.voiceClonesPath(), commit=()=>true } = {}) {
    if(!commit())return false
    await fs.mkdir(path.dirname(file), { recursive: true })
    return writeFileAtomic(file, JSON.stringify(map, null, 2), 'utf8', commit)
  }

  async ensureClone(persona) {
    const project=this.project, root=this.root, epoch=this.epoch, cfg=this.cfg
    const fileMap=this.voiceClonesPath()
    const current=()=>!this.disposed && this.project===project && this.root===root && this.epoch===epoch && this.cfg===cfg
    await this.assertEndpointsTrusted('voice')
    if(!current())return
    if (cfg.voiceMode !== 'clone') return
    const safeId = this.project.safeId(persona.id)
    if (!safeId) {
      this.log('voice clone skipped: unsafe persona id ' + persona.id)
      return
    }
    const map = await this.loadVoiceClones()
    if(!current())return
    if (map[safeId]?.voiceId) return
    const file = path.join(this.gameDir(), 'voice_example', safeId + '.wav')
    let stat = null
    try { stat = await fs.lstat(file) } catch { stat = null }
    if (!stat || !stat.isFile()) {
      if (stat?.isSymbolicLink?.()) this.log('voice clone skipped: symlink ' + file)
      return
    }
    try {
      const audio = await fs.readFile(file)
      if(!current())return
      const info = await cloneVoice({ audio, filename: path.basename(file), cfg, log: (m) => this.log(m) })
      if(!current())return
      map[safeId] = { ...info, at: Date.now() }
      await this.saveVoiceClones(map, {file:fileMap, commit:current})
    } catch (error) {
      this.recordError(error, { operation: 'voice-clone', characterId: persona.id })
    }
  }

  voiceFavPath() {
    return path.join(this.project.saveDir(this.cfg), 'voice_fav.json')
  }

  async voiceFavList() {
    try {
      const data = JSON.parse(await fs.readFile(this.voiceFavPath(), 'utf8'))
      return Array.isArray(data) ? data : []
    } catch { return [] }
  }

  async voiceFavToggle(record) {
    const items = await this.voiceFavList()
    if (!record?.voice) return items
    const idx = items.findIndex((x) => x.voice === record.voice)
    if (idx >= 0) items.splice(idx, 1)
    else items.push({ voice: record.voice, character: record.character, text: record.text, chapter: record.chapter, time: Date.now() })
    await fs.mkdir(path.dirname(this.voiceFavPath()), { recursive: true })
    await writeFileAtomic(this.voiceFavPath(), JSON.stringify(items.slice(-200)), 'utf8')
    return items
  }

  async voiceFavRemove(index) {
    const items = await this.voiceFavList()
    if (index >= 0 && index < items.length) items.splice(index, 1)
    await writeFileAtomic(this.voiceFavPath(), JSON.stringify(items), 'utf8')
    return items
  }

  async voiceFavHas(record) {
    if (!record?.voice) return false
    const items = await this.voiceFavList()
    return items.some((x) => x.voice === record.voice)
  }


  framingPath() {
    return path.join(this.project.saveDir(this.cfg), 'framing.json')
  }

  async readFraming() {
    try {
      const data = JSON.parse(await fs.readFile(this.framingPath(), 'utf8'))
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
    } catch { return {} }
  }

  async saveFraming(key, zoom) {
    const clean = String(key ?? '').trim()
    const value = Math.round(Number(zoom))
    if (!clean || !Number.isFinite(value)) throw new Error('取景参数不合法')
    const clamped = Math.max(120, Math.min(600, value))
    const all = await this.readFraming()
    all[clean] = clamped
    await fs.mkdir(path.dirname(this.framingPath()), { recursive: true })
    await writeFileAtomic(this.framingPath(), JSON.stringify(all, null, 0), 'utf8')
    this.log(`sprite framing ${clean} -> ${clamped}%`)
    return all
  }


  favoritesPath() {
    return path.join(this.project.saveDir(this.cfg), 'favorites.json')
  }

  async readFavorites() {
    try {
      const data = JSON.parse(await fs.readFile(this.favoritesPath(), 'utf8'))
      return Array.isArray(data) ? data.map((item) => ({ ...item, key: recordKey(item) })) : []
    } catch { return [] }
  }

  async toggleFavorite(record) {
    if (!record || record.turn === undefined || record.turn === null) throw new Error('缺少台词记录')
    const key = recordKey(record)
    const list = await this.readFavorites()
    const index = list.findIndex((item) => item.key === key)
    if (index >= 0) list.splice(index, 1)
    else {
      list.push({
        key,
        turn: record.turn,
        path: record.path ?? [],
        character: record.character ?? '',
        text: String(record.text ?? ''),
        chapter: record.chapter ?? '',
        scene: record.scene ?? '',
        voice: record.voice ?? null,
        time: Date.now(),
      })
    }
    await fs.mkdir(path.dirname(this.favoritesPath()), { recursive: true })
    await writeFileAtomic(this.favoritesPath(), JSON.stringify(list, null, 0), 'utf8')
    return { list, favorited: index < 0 }
  }

  async jumpTo(turn) {
    const state = await this.ensureState()
    const target = Number(turn)
    if (!Number.isFinite(target)) throw new Error('跳转目标不合法')
    const record = lineageRecords(state, { throughCursor: false }).find(r => r.turn === target)
    if (!record) throw new Error('找不到这一句')
    this.bumpEpoch({ keepJobs: true, keepBranches: true })
    state._branchChoices = record._branchChoices ?? branchChoices(state, record.path, record.turn)
    state.path = [...(record.path ?? [])]
    this.restoreRecord(state, record)
    this.prefetch = null
    this.prefetchPath = null
    this.prefetchPromise = null
    await this.writeHistory()
    this.primePlayback()
    const ahead = this.replayAhead(state).slice(0, 200).map((r) => this.recordView(r))
    this.log('jump to turn ' + target)
    return {
      state: this.publicState(),
      record: this.recordView(record),
      ahead,
      choices: this.choicesOf(state).choices,
    }
  }


  async setOptions(patch, revision) {
    const clean = {}
    for (const [key, value] of Object.entries(patch ?? {})) {
      if (!/^GALGAME_[A-Z0-9_]+$/.test(key)) continue
      if (key.endsWith('KEY') && String(value) === '********') continue
      clean[key] = String(value)
    }
    let result
    try {
      result = await writeSettings(this.root, clean, revision)
    } catch (error) {
      if (error.code === 'settings-conflict') await this.applySettings(await readSettings(this.root))
      throw error
    }
    await this.applySettings(result.settings)
    return { changed: result.changed, bootstrap: await this.bootstrap() }
  }

  async applySettings(settings) {
    if (this.settings.revision === settings.revision) return
    const previous = makeConfig(this.settings.values)
    const next = makeConfig(settings.values)
    previous.textCps = next.textCps
    if (JSON.stringify(previous) !== JSON.stringify(next)) await this.loadProject(settings)
    else {
      this.cfg.textCps = next.textCps
      this.settings = settings
    }
  }


  async voiceFor(turn, plotPath, retry = false) {
    const state = await this.ensureState()
    const record = (state.history ?? []).find((r) => Number(r.turn) === Number(turn)
      && (Array.isArray(plotPath) ? JSON.stringify(r.path ?? []) === JSON.stringify(plotPath) : onLineage(r, state)))
    if (!record) return { url: null, reason: 'no-record' }
    if (record.voice) return { url: this.project.assetUrl(record.voice) }
    if (!this.cfg.voice || !record.is_speech || record.character === NARRATOR || record.character === '全员') {
      return { url: null, reason: 'not-voiced' }
    }
    try {
      await this.ensureVoice({ ...state, history: [record] }, { all: true, retry })
    } catch (error) {
      if (error?.code === 'endpoint-untrusted') throw error
      this.recordError(error, { operation: 'voice-on-demand', turn, path: record.path })
    }
    return { url: record.voice ? this.project.assetUrl(record.voice) : null, reason: record.voice ? undefined : 'voice-unavailable' }
  }

  async ensureVoice(state, options = {}) {
    if (!this.cfg.voice) return
    const owner = this.state
    const epoch = this.epoch
    const run = () => {
      if (this.disposed || epoch !== this.epoch || this.state !== owner) return
      return this.ensureVoiceLocked(state, { ...options, owner, epoch })
    }
    const next = (this._voiceChain ?? Promise.resolve()).then(run, run)
    this._voiceChain = next.catch(() => {})
    return next
  }

  async trimVoices(dir) {
    const limit = Math.max(50, Number(this.cfg.voiceKeep ?? 800))
    try {
      const names = (await fs.readdir(dir)).filter((n) => !n.startsWith('.'))
      if (names.length <= limit) return
      const rows = []
      for (const name of names) {
        try {
          const st = await fs.stat(path.join(dir, name))
          rows.push({ name, mtime: st.mtimeMs })
        } catch {  }
      }
      rows.sort((a, b) => a.mtime - b.mtime)
      for (const row of rows.slice(0, rows.length - limit)) {
        await fs.rm(path.join(dir, row.name), { force: true }).catch(() => {})
      }
    } catch {  }
  }

  async ensureVoiceLocked(state, options = {}) {
    const current = () => !this.disposed && (options.epoch === undefined || options.epoch === this.epoch)
      && (options.owner === undefined || options.owner === this.state)
    if (!current()) return
    await this.assertEndpointsTrusted('voice')
    if (!current()) return
    const cfg = this.cfg
    const rawVoice = String(cfg.voiceEndpoint || '').trim()
    const compat = /\/compatible-mode\//.test(rawVoice) || /\/v\d+$/.test(rawVoice)
    const api = cfg.voiceApi || (compat ? 'openai' : (/aliyuncs\.com|dashscope/.test(rawVoice) ? 'dashscope' : 'openai'))
    const endpoint = rawVoice
      ? (compat && !/\/audio\/speech$/.test(rawVoice)
        ? rawVoice.replace(/\/+$/, '') + '/audio/speech'
        : rawVoice)
      : (api === 'dashscope'
        ? 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
        : 'https://api.openai.com/v1/audio/speech')
    if (!endpoint || !cfg.voiceKey) return
    const failures = this.voiceFailures ??= new Map()
    const scope = options.all ? state.history : lineageRecords(state, { throughCursor: false })
    const fresh = scope.filter((r) => r.is_speech && !r.voice && !r._voicePending
      && r.character !== NARRATOR && r.character !== '全员')
    const upcoming = fresh.filter(record => record.turn >= state.cursor)
    const previous = fresh.filter(record => record.turn < state.cursor).reverse()
    const list = options.all ? fresh : [...upcoming, ...previous].slice(0, 4)
    for (const record of list) {
      if (!current()) return
      const key = recordKey(record)
      const failureKey = state._runId + '|' + key
      if (Date.now() - (failures.get(failureKey) ?? 0) < (options.retry ? 5000 : 60000)) continue
      const persona = this.project.resolvePersona(record.character)
      if (!persona) continue
      if (record.character === '我' && !cfg.voicePlayer) continue
      record._voicePending = true
      const safeDir = this.project.safeId(persona.dir)
      if (!safeDir) {
        this.log('voice skipped: unsafe persona id ' + persona.dir)
        delete record._voicePending
        continue
      }
      const dir = path.join(this.gameDir(), 'voice', safeDir)
      const trace = { requestId: randomUUID(), turn: record.turn, path: record.path, provider: cfg.voiceApi, operation: 'voice' }
      try {
        await fs.mkdir(dir, { recursive: true })
        const existing = await fs.readdir(dir).catch(() => [])
        const maxUsed = existing.reduce((max, name) => {
          const m = /^(\d+)\.[^.]+$/.exec(name)
          return m ? Math.max(max, Number(m[1])) : max
        }, 0)
        const next = String(maxUsed + 1)
        if (cfg.voiceMode === 'clone' && cfg.voiceApi === 'dashscope') await this.ensureClone(persona)
        if (!current()) { delete record._voicePending; return }
        const bytes = await this.synthesize(record.text, persona, api, endpoint, trace)
        if (!current()) { delete record._voicePending; return }
        if (!bytes?.length) throw new Error('语音服务返回空音频')
        trace.stage = 'write'
        const format = bytes.subarray(0, 4).toString() === 'RIFF' ? 'wav' : cfg.voiceFormat
        const target = path.join(dir, `${next}.${format}`)
        if (!await writeFileAtomic(target, bytes, undefined, current)) return
        record.voice = `game/voice/${safeDir}/${next}.${format}`
        failures.delete(failureKey)
        this.log('语音已保存', 'ai', { ...trace, event: 'voice.request', stage: 'saved', voiceId: next })
        const matches = row => row.runId === state._runId && row.readKey === key && row.voice !== record.voice
        await this.updateBeatLog(rows => rows.some(matches)
          ? rows.map(row => matches(row) ? { ...row, voiceId: next, voice: record.voice } : row) : null)
        await this.trimVoices(dir)
      } catch (error) {
        failures.delete(failureKey)
        failures.set(failureKey, Date.now())
        if (failures.size > 128) failures.delete(failures.keys().next().value)
        this.recordError(error, { ...trace, stage: trace.stage ?? 'prepare' })
      } finally {
        delete record._voicePending
      }
    }
    if (current()) await this.writeHistory()
  }

  gameDir() {
    return path.join(this.root, 'game')
  }

  async synthesize(text, persona, api, endpoint, trace = { requestId: randomUUID(), operation: 'voice' }) {
    const cfg=this.cfg
    let reference=null, clonedVoice=''
    if(cfg.voiceMode==='clone' && cfg.voiceApi==='mimo'){
      const id=this.project.safeId(persona.id||persona.dir)
      if(!id)throw new Error('参考音频角色ID不合法')
      for(const ext of ['wav','mp3']){
        const file=path.join(this.gameDir(),'voice_example',id+'.'+ext)
        const st=await fs.lstat(file).catch(()=>null)
        if(!st)continue
        if(!st.isFile()||st.isSymbolicLink()||st.size>10*1024*1024)throw new Error('参考音频须为不超过10MiB的WAV/MP3文件')
        reference=await fs.readFile(file);break
      }
    }
    if(cfg.voiceMode==='clone' && cfg.voiceApi==='dashscope'){
      const map=await this.loadVoiceClones();clonedVoice=map[this.project.safeId(persona.id)||persona.id]?.voiceId||''
    }
    const request=voiceRequest({text,persona,cfg,reference,clonedVoice})
    const started = Date.now()
    const deadline = started + Math.max(10000, (cfg.voiceTimeout || 60) * 1000)
    const owner = this.state
    const epoch = this.epoch
    const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.voiceKey, ...request.headers }
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (this.disposed || this.state !== owner || this.epoch !== epoch) throw new Error('语音任务已取消')
      const controller = new AbortController()
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw new Error('语音请求总超时')
      const timer = setTimeout(() => controller.abort(new DOMException('语音请求总超时', 'TimeoutError')), remaining)
      let idleTimer, firstChunkMs, lastChunkMs
      const resetIdle = () => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => controller.abort(new DOMException('语音传输等待超时', 'TimeoutError')), Math.min(30000, remaining))
      }
      const meta = { ...trace, event: 'voice.request', provider: cfg.voiceApi, attempt }
      trace.stage = 'synthesis'
      this.log('开始语音合成', 'ai', { ...meta, stage: 'start' })
      resetIdle()
      try {
        const res = await fetch(request.endpoint, { method: 'POST', headers, body: JSON.stringify(request.body), signal: controller.signal })
        clearTimeout(idleTimer)
        if (!res.ok) {
          const data = await res.json().catch(() => null)
          const error = safeProviderError(data, res.status)
          const retryAfter = res.headers.get('retry-after')
          if ([429, 503].includes(res.status) && retryAfter) {
            const seconds = Number(retryAfter)
            const wait = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now()
            if (Number.isFinite(wait)) error.retryAfterMs = Math.max(0, wait)
          }
          throw error
        }
        this.log('语音合成接口已响应', 'ai', { ...meta, stage: 'response', status: res.status, latencyMs: Date.now() - started })
        trace.stage = 'decode'
        const type = res.headers.get('content-type') || ''
        let bytes
        if (type.includes('audio') || type.includes('octet-stream')) bytes = Buffer.from(await res.arrayBuffer())
        else if (type.includes('text/event-stream')) {
          resetIdle()
          bytes = await readVoiceStream(res, () => {
            lastChunkMs = Date.now() - started
            firstChunkMs ??= lastChunkMs
            resetIdle()
          })
        } else {
          const data = audioPayload(await res.json())
          bytes = data.bytes
          if (!bytes && data.url) {
            trace.stage = 'download'
            clearTimeout(idleTimer)
            const downloadTime = deadline - Date.now()
            if (downloadTime <= 0) throw new Error('语音请求总超时')
            bytes = await downloadPublicMedia(data.url, { trustedOrigin: new URL(request.endpoint).origin, timeoutMs: downloadTime })
          }
        }
        if (!bytes?.length) throw new Error('语音接口没有返回音频')
        this.log('语音音频接收完成', 'ai', { ...meta, stage: 'complete', firstChunkMs, lastChunkMs, latencyMs: Date.now() - started, bytes: bytes.length })
        return bytes
      } catch (error) {
        const status = error.details?.status
        const transient = error.name === 'TimeoutError' || error.message === 'fetch failed'
          || ['ECONNRESET', 'UND_ERR_SOCKET', 'ETIMEDOUT'].includes(error.cause?.code)
          || [408, 429, 500, 502, 503, 504].includes(status)
        const retryDelay = error.retryAfterMs ?? (250 + Math.floor(Math.random() * 250))
        if (attempt === 2 || !transient || deadline - Date.now() < retryDelay + 1000) throw error
        this.log('语音临时失败，有限重试', 'ai', { ...meta, stage: 'retry', failure: redact(error.message), status, latencyMs: Date.now() - started })
        await new Promise(resolve => setTimeout(resolve, retryDelay))
      } finally {
        clearTimeout(timer)
        clearTimeout(idleTimer)
      }
    }
  }

  async ensureArt(state, epoch) {
    const cfg = this.cfg
    if (!cfg.imageEndpoint || !cfg.imageModel) return
    const missing = []
    for (const record of state.history.slice(-6)) {
      const scene = this.project.scenes.find((s) => s.id === record.scene)
      if ([1, 2].includes(cfg.genScene) && !scene) missing.push({ kind: 'scene', id: record.scene })
      const persona = this.project.resolvePersona(record.character)
      if ([1, 2].includes(cfg.genStanding) && persona && record.standing !== null && record.standing !== undefined) {
        if (!this.project.standingUrl(persona.dir, record.standing)) missing.push({ kind: 'standing', id: `${persona.dir}/${record.standing}` })
      }
    }
    for (const name of ['choice', 'dialogue', 'title']) {
      const flag = name === 'choice' ? cfg.genUiChoice : name === 'dialogue' ? cfg.genUiDialogue : cfg.genUiTitle
      if (![1, 2].includes(flag)) continue
      const dir = path.join(this.gameDir(), 'picture', 'ui')
      const has = ['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif'].some((ext) => existsSync(path.join(dir, name + ext)))
      if (!has) missing.push({ kind: 'ui', id: name })
    }
    for (const job of missing.slice(0, 2)) {
      if (epoch !== undefined && epoch !== this.epoch) return
      try {
        await this.generateArt(job, epoch)
      } catch (error) {
        this.log('art ' + job.id + ': ' + (error?.message ?? error))
        break
      }
    }
  }

  async requestImage(prompt, size) {
    const cfg=this.cfg
    const [w,h]=String(size).replace('x','*').split('*').map(Number)
    if(!Number.isInteger(w)||!Number.isInteger(h)||w<64||h<64||w*h>4096*4096)throw new Error('图片尺寸不合法')
    const started=Date.now(), requestId=randomUUID()
    this.log('image request start','ai',{event:'image.request',stage:'start',requestId})
    const res = await fetch(imageUrl(cfg.imageEndpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.imageKey },
      body: JSON.stringify({ model: cfg.imageModel, prompt, size: `${w}x${h}`, n: 1 }),
      signal: AbortSignal.timeout(Math.max(10000, Number(cfg.imageTimeout ?? 120) * 1000)),
    })
    if (!res.ok) throw safeProviderError(await res.json().catch(()=>null), res.status, '生图')
    this.log('image response','ai',{event:'image.request',stage:'response',requestId,status:res.status,latencyMs:Date.now()-started})
    const type = res.headers.get('content-type') ?? ''
    let bytes = null
    if (type.includes('image')) bytes = Buffer.from(await res.arrayBuffer())
    else {
      const data = await res.json()
      const encoded = data?.data?.[0]?.b64_json
      if (typeof encoded === 'string') {
        const compact = encoded.replace(/\s/g, '')
        if (compact.length > Math.ceil(32 * 1024 * 1024 / 3) * 4 || compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) throw new Error('图片Base64格式或大小无效')
        bytes = Buffer.from(compact, 'base64')
        if (!bytes.length || bytes.length > 32 * 1024 * 1024 || bytes.toString('base64') !== compact) throw new Error('图片Base64格式或大小无效')
      }
      const url = data?.data?.[0]?.url ?? data?.output?.results?.[0]?.url
      if (!bytes && url) {
        bytes = await downloadPublicMedia(url, { trustedOrigin: new URL(imageUrl(cfg.imageEndpoint)).origin })
      }
    }
    if(!bytes)throw new Error('生图接口没有返回图片')
    return bytes
  }

  async probeMedia({ kind, size } = {}) {
    const project=this.project, cfg=this.cfg, root=this.root, epoch=this.epoch
    const current=()=>!this.disposed && this.project===project && this.cfg===cfg && this.root===root && this.epoch===epoch
    const assertOwner=()=>{if(!current())throw new Error('作品或配置已变化，试用结果已丢弃')}
    const dir=path.join(this.gameDir(),'.diagnostics')
    if(kind==='voice'){
      if(!this.cfg.voiceKey)return {ok:false,executed:false,error:'未配置语音Key'}
      const persona=this.project.entries?.find(p=>p.name!=='我')||{id:'probe',dir:'probe',voiceName:this.cfg.voiceName}
      try {
        if(this.cfg.voiceMode==='clone'&&this.cfg.voiceApi==='dashscope')await this.ensureClone(persona)
        assertOwner()
        const bytes=await this.synthesize('你好，这是一句接口试用。',persona)
        assertOwner()
        if(!bytes||bytes.length<8||!(/RIFF|ID3|OggS|fLaC/.test(bytes.subarray(0,4).toString())||bytes[0]===255))throw new Error('未返回可识别音频')
        await fs.mkdir(dir,{recursive:true});await writeFileAtomic(path.join(dir,'voice.'+cfg.voiceFormat),bytes,undefined,current);assertOwner()
        return {ok:true,executed:true,kind,validation:'signature',url:this.project.assetUrl('game/.diagnostics/voice.'+this.cfg.voiceFormat),bytes:bytes.length,provider:this.cfg.voiceApi,model:this.cfg.voiceModel||this.cfg.voiceCloneModel}
      }catch(error){return {ok:false,executed:true,kind,error:error.message,code:error.code,details:error.details}}
    }
    if(kind==='image'){
      if(!this.cfg.imageKey||!this.cfg.imageEndpoint||!this.cfg.imageModel)return {ok:false,executed:false,error:'未配置生图地址、模型或Key'}
      const model=this.cfg.imageModel
      const minimum=size||this.cfg.imageProbeSize||(/^dall-e-2$/.test(model)?'256*256':/^dall-e-3$/.test(model)?'1024*1024':null)
      if(!minimum)return {ok:false,executed:false,error:'请先按模型官方文档填写支持的最小试用尺寸'}
      try {
        const bytes=await this.requestImage('A single simple blue circle on a plain white background, no text.',minimum)
        assertOwner()
        if(!(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes[0]===255&&bytes[1]===216||bytes.subarray(0,4).toString()==='RIFF'))throw new Error('未返回可识别图片')
        await fs.mkdir(dir,{recursive:true});const ext=bytes[0]===137?'png':bytes[0]===255?'jpg':'webp'
        await writeFileAtomic(path.join(dir,'image.'+ext),bytes,undefined,current);assertOwner()
        return {ok:true,executed:true,kind,validation:'signature',url:this.project.assetUrl('game/.diagnostics/image.'+ext),model,size:minimum,bytes:bytes.length}
      }catch(error){return {ok:false,executed:true,kind,error:error.message,code:error.code,details:error.details}}
    }
    throw new Error('未知探测类型')
  }

  async generateArt(job, epoch = this.epoch) {
    await this.assertEndpointsTrusted('image')
    if (this.disposed || epoch !== this.epoch) return
    const cfg = this.cfg
    const isUi = job.kind === 'ui'
    const [sceneTime, scenePlace] = job.kind === 'scene' ? job.id.split('_') : ['day', 'classroom']
    const prompt = isUi
      ? `日式恋爱视觉小说界面装饰，${job.id === 'dialogue' ? '对话文本框' : job.id === 'choice' ? '选项按钮框' : '标题装饰'}，半透明磨砂质感，无文字，干净线条。${cfg.artNote}`.trim()
      : job.kind === 'scene'
        ? `日式恋爱视觉小说背景，${sceneTime === 'night' ? '夜晚' : sceneTime === 'dusk' ? '黄昏' : '白天'}的${scenePlace}，无人物，干净线条，柔和自然光。${cfg.artNote}`.trim()
        : `日式恋爱视觉小说立绘，${job.id.split('/')[0]}，全身，透明或纯色背景。${cfg.artNote}`.trim()
    const size = isUi || job.kind === 'scene' ? cfg.imageSize : cfg.imageSizePortrait
    const [w, h] = size.split('*').map((n) => Number(n) || 1024)
    const bytes = await this.requestImage(prompt, size)
    if (!bytes || this.disposed || epoch !== this.epoch) return
    const ext=imageExtension(bytes);if(!ext)throw new Error('生图响应不是可识别的图片文件')
    const roleDir = job.kind === 'standing' ? String(job.id.split('/')[0] ?? '') : ''
    const fileNameRaw = isUi ? job.id : job.kind === 'scene' ? job.id : job.id.split('/')[1]
    const dir = isUi
      ? path.join(this.gameDir(), 'picture', 'ui')
      : job.kind === 'scene'
        ? path.join(this.gameDir(), 'picture', 'scene')
        : path.join(this.gameDir(), 'picture', 'standing', roleDir)
    const gameDir = await fs.realpath(this.gameDir()).catch(() => path.resolve(this.gameDir()))
    const safeName = String(fileNameRaw ?? '').replace(/[\/]+/g, '_')
    if (!safeName || safeName.startsWith('.')) throw new Error('art name rejected: ' + String(fileNameRaw))
    if (job.kind === 'standing' && !roleDir) throw new Error('art role rejected')
    if (job.kind === 'scene') {
      const validScenes = new Set(this.project.timePlace().map(([t, pl]) => t + '_' + pl))
      if (!validScenes.has(job.id)) throw new Error('art scene rejected: ' + job.id)
    }
    await fs.mkdir(dir, { recursive: true })
    const target = path.resolve(dir, `${safeName}.${ext}`)
    const realDir = await fs.realpath(dir).catch(() => path.resolve(dir))
    if (!(realDir === gameDir || realDir.startsWith(gameDir + path.sep))) throw new Error('art path outside work')
    if (!(target === realDir || target.startsWith(realDir + path.sep))) throw new Error('art path outside work')
    await writeFileAtomic(target, bytes, undefined, () => !this.disposed && epoch === this.epoch)
    if (this.disposed || epoch !== this.epoch) return
    if (job.kind === 'standing' && ext==='png') {
      const code = await dealpha(target, cfg)
      if (code !== 0) this.log('art dealpha skipped: ' + job.id + ' (code ' + code + ')')
      else this.log('art dealpha ok: ' + job.id)
    }
    await this.project.load(this.cfg)
    this.log('art written ' + job.id)
  }
}


export { slotLabel }


import { ALL_SLOTS, normalizeSlot } from './host/save-slots.js'

import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { beijingTime, redact } from './host/diagnostics.js'
import { Engine } from './host/engine.js'
import { installDshGo } from './host/dsh-go.js'
import { ensureProjectRoot } from './host/project.js'
import { PlayJobs } from './host/play-jobs.js'
import { WindowControl } from './host/window-control.js'
import { createStandaloneServer } from './host/standalone.js'
import { ASSET_PREFIX, BUILTIN_PREFIX, serveAsset } from './host/web-assets.js'

const API_PREFIX = '/galgame/api'
const SAVE_SLOTS = new Set(ALL_SLOTS)
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const TEMPLATE_DIR = path.join(PACKAGE_DIR, 'template')
const MAX_BODY = 4 * 1024 * 1024

function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function stateFile() {
  return path.join(dshHome(), 'galgame-state.json')
}

async function readStateFile() {
  try { return JSON.parse(await fs.readFile(stateFile(), 'utf8')) } catch { return {} }
}

async function writeStateFile(patch) {
  const current = await readStateFile()
  const next = { ...current, ...patch }
  await fs.mkdir(path.dirname(stateFile()), { recursive: true })
  await fs.writeFile(stateFile(), JSON.stringify(next, null, 2), 'utf8')
  return next
}

function defaultRoot() {
  if (process.env.GALGAME_HOME) return process.env.GALGAME_HOME
  return path.join(dshHome(), 'galgame')
}

function sendJson(res, status, value) {
  res.setHeader('x-galgame-version', '1.0-b')
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(body)
}

function sendError(res, status, message, code, details) {
  sendJson(res, status, { ok: false, error: String(message), ...(code ? { code } : {}), ...(details ? { details } : {}) })
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体太大')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  let body
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new Error('请求体不是合法 JSON') }
  if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('请求体必须是 JSON 对象')
  return body
}

export const name = 'galgame'
export const inject = ['webServer']

export function apply(ctx, config) {
  let connection = null
  try {
    connection = ctx.get?.('connection') ?? (ctx.connection ?? null)
  } catch {  }
  try {
    ctx.inject?.(['connection'], (inner) => {
      connection = inner?.connection ?? inner?.get?.('connection') ?? connection
    })
  } catch {  }
  const logger = {
    log: (...args) => (ctx.logger?.info ?? console.log).call(ctx.logger ?? console, '[galgame]', ...args),
  }

  let enginePromise = null
  let engine = null
  let engineGeneration = 0
  let mutationChain = Promise.resolve()
  const windowControl = new WindowControl()
  const jobs = new PlayJobs((owner, error, id) => owner.recordError(error, { operation: 'next-job', jobId: id }))
  const syncRoutes = new Set(['/events', '/sync', '/next/start', '/next/status', '/next/consume'])
  let standalone = null
  let disposed = false
  const timelineRoutes = new Set(['/next/start', '/next/consume', '/open', '/reload', '/prepare', '/new', '/choose', '/rewind', '/last-choice', '/advance', '/save', '/load', '/continue', '/rewind-many', '/jump', '/wipe', '/options', '/slots/manage', '/read-keys'])
  ctx.effect(() => () => { disposed = true; engineGeneration += 1; jobs.close(); engine?.dispose?.(); engine = null; standalone?.server.close(); standalone = null }, 'galgame: lifecycle')

  const currentSelection = () => {
    try {
      const sel = ctx.get('agentDefaultModel')?.currentSelection?.()
      if (sel && sel.provider && sel.model) return { provider: sel.provider, model: sel.model, reasoningEffort: sel.reasoningEffort }
    } catch {  }
    return null
  }

  async function getEngine({ reload = false, root: requestedRoot } = {}) {
    if (engine && !reload) return engine
    if (enginePromise && !reload) return enginePromise
    if (reload && engine) {
      try { engine.dispose?.() } catch {  }
      engine = null
    }
    const generation = ++engineGeneration
    const pending = (async () => {
      const saved = await readStateFile()
      const root = requestedRoot || config?.root || saved.root || defaultRoot()
      const ensured = await ensureProjectRoot(root, TEMPLATE_DIR)
      if (ensured.created) logger.log('created project at ' + ensured.root)
      await writeStateFile({ root: ensured.root })
      const instance = new Engine({
        root: ensured.root,
        exampleDir: TEMPLATE_DIR,
        llm: ctx.get('llm'),
        selection: currentSelection(),
        log: (m) => logger.log(m),
        ctx,
      })
      await instance.loadProject()
      if (generation !== engineGeneration) { instance.dispose(); throw new Error('作品已切换，请重试') }
      engine = instance
      return instance
    })()
    enginePromise = pending
    try { return await pending } finally { if (enginePromise === pending) enginePromise = null }
  }

  function queueMutation(run) {
    const pending = mutationChain.then(run, run)
    mutationChain = pending.catch(() => {})
    return pending
  }

  function runApi(route, method, body, url, { token, surface, requestEpoch, requestProject, res, peer }) {
    const lease = syncRoutes.has(route) ? windowControl.assertLease(token, surface)
      : method === 'POST' ? windowControl.assert(token, surface) : undefined
    const assertOwner = () => {
      if (lease) windowControl.assertLease(token, surface, lease)
      else if (method === 'POST') windowControl.assert(token, surface)
    }
    const run = () => {
      assertOwner()
      if (res?.destroyed) throw new Error('请求已结束')
      return dispatch(route, method, body, url, {
        getEngine, currentSelection, logger, ctx, requestEpoch, requestProject, peer, surface, token, lease, res, assertOwner,
      })
    }
    if (method !== 'POST') return run()
    if (route === '/next') return mutationChain.then(run)
    return timelineRoutes.has(route) ? queueMutation(run) : run()
  }

  const logApiError = (error, route, surface) => {
    if (engine) return engine.recordError(error, { operation: route, surface })
    else logger.log(beijingTime() + ' ' + surface + ' ' + route + ' ' + redact(error?.message))
  }

  const claimWindow = (token, surface, resumeToken) => queueMutation(() => {
    const grant = windowControl.claim(token, surface, resumeToken)
    jobs.notify()
    return grant
  })
  const releaseWindow = (token, surface) => queueMutation(() => {
    const result = windowControl.release(token, surface)
    jobs.notify()
    return result
  })

  async function startStandalone(assertOwner) {
    const instance = await getEngine()
    assertOwner()
    const port = Number(instance.settings.values.GALGAME_WEB_PORT)
    if (standalone?.port !== port) {
      const server = createStandaloneServer({
        root: () => engine?.root,
        saveDir: async () => {
          try { return await engine?.safeSaveDir() } catch { return null }
        },
        packageDir: PACKAGE_DIR,
        port,
        windowControl,
        claimWindow: (token, resumeToken) => claimWindow(token, 'web', resumeToken),
        releaseWindow,
        dispatch: runApi,
        logError: (error, route) => logApiError(error, route, 'web'),
      })
      try {
        const address = await server.start()
        if (disposed) throw new Error('插件已关闭')
        assertOwner()
        const previous = standalone
        standalone = { port, server, address }
        await previous?.server.close()
      } catch (error) {
        await server.close()
        if (error.code === 'EADDRINUSE') {
          throw Object.assign(new Error('网页端端口 ' + port + ' 已被占用'), { status: 409, code: 'web-port-in-use' })
        }
        throw error
      }
    }
    const publicUrl = config?.standalonePublicUrl || process.env.GALGAME_STANDALONE_PUBLIC_URL
    return { url: publicUrl || standalone.address.url, port: standalone.address.port }
  }

  const rejected = (req, res, peer) => {
    if (peer) return false
    let rejection
    try {
      const live = ctx.get?.('connection') ?? ctx.connection ?? null
      if (typeof live?.requestRejection !== 'function') {
        sendError(res, 503, '宿主鉴权服务暂不可用')
        return true
      }
      rejection = live.requestRejection(req)
    } catch {
      res.statusCode = 403
      res.end()
      return true
    }
    if (typeof rejection !== 'number') return false
    res.statusCode = rejection
    res.end()
    return true
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ASSET_PREFIX,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (rejected(req, res, peer)) return
      try {
        const instance = await getEngine()
        const url = new URL(req.url, 'http://127.0.0.1')
        let saveDir
        try { saveDir = await instance.safeSaveDir() } catch {   }
        await serveAsset(req, res, url.pathname, { prefix: ASSET_PREFIX, root: instance.root, saveDir })
      } catch (error) {
        sendError(res, 500, error.message)
      }
    },
  }), 'galgame: assets')

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: BUILTIN_PREFIX,
    auth: 'required',
    handler: (req, res, peer) => {
      if (rejected(req, res, peer)) return
      const url = new URL(req.url, 'http://127.0.0.1')
      return serveAsset(req, res, url.pathname, {
        prefix: BUILTIN_PREFIX, root: path.join(PACKAGE_DIR, 'assets'), builtin: true,
      })
    },
  }), 'galgame: builtin assets')


  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        auth: 'required',
        handler: async (req, res, peer) => {
          if (rejected(req, res, peer)) return
          const url = new URL(String(req.url), 'http://127.0.0.1')
          const route = url.pathname.slice(API_PREFIX.length) || '/'
          const method = req.method || 'GET'
          try {
            const body = method === 'POST' ? await readBody(req) : {}
            const token=String(req.headers['x-galgame-window-token']||'')
            let result
            if (method === 'POST' && route === '/window/claim') {
              result = { ...await claimWindow(body.token, 'dsh'), token: body.token }
            } else if (method === 'POST' && route === '/window/heartbeat') {
              result = windowControl.heartbeat(token, 'dsh')
            } else if (method === 'POST' && route === '/window/release') {
              result = await releaseWindow(String(body.token || token), 'dsh')
            } else if (method === 'POST' && route === '/standalone/start') {
              const lease = windowControl.assert(token, 'dsh')
              const assertOwner = () => lease
                ? windowControl.assertLease(token, 'dsh', lease) : windowControl.assert(token, 'dsh')
              result = await queueMutation(() => startStandalone(assertOwner))
            } else {
              result = await runApi(route, method, body, url, {
                token, surface: 'dsh', requestEpoch: req.headers['x-galgame-epoch'],
                requestProject: req.headers['x-galgame-project'], res, peer,
              })
            }
            if (!res.headersSent && !res.destroyed) sendJson(res, 200, { ok: true, data: result })
          } catch (error) {
            await logApiError(error, route, 'dsh')
            const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 400
            if (!res.headersSent && !res.destroyed) sendError(res, status, error?.message ?? String(error), error?.code, error?.details)
            else if (!res.destroyed) res.destroy()
          }
        },
      }),
    'galgame: json api',
  )

  installDshGo(ctx, (m) => logger.log(m), () => engine)

  async function dispatch(route, method, body, url, deps) {
    const instance = await deps.getEngine()
    deps.assertOwner()
    instance.updateSelection(deps.currentSelection(), deps.ctx.get('llm'))
    const resetRoutes = new Set(['/open', '/reload', '/prepare', '/new', '/load', '/continue', '/wipe'])
    if (method === 'POST' && route === '/client-error') {
      const operation = String(body.operation || 'client')
      const code = String(body.code || 'client-error')
      await instance.recordError(String(body.message ?? '客户端操作失败').slice(0, 1000), {
        operation: /^[a-z0-9_/-]{1,64}$/i.test(operation) ? operation : 'client',
        code: /^[a-z0-9_-]{1,64}$/i.test(code) ? code : 'client-error', surface: deps.surface,
        turn: Number.isSafeInteger(body.turn) ? body.turn : undefined, source: 'browser',
      })
      return { logged: true }
    }
    if(method==='POST' && !resetRoutes.has(route) && deps.requestProject && decodeURIComponent(String(deps.requestProject))!==instance.root)throw new Error('作品已切换，请在当前作品重试')
    const requestedEpoch = deps.requestEpoch
    const sameChoice = route === '/choose' && body.operationId && body.operationId === instance.choiceReceipt?.id
    if (method === 'POST' && deps.lease && route.startsWith('/next/') && (!deps.requestProject || requestedEpoch === undefined)) {
      throw Object.assign(new Error('缺少当前作品或剧情版本'), { status: 409, code: 'play-position-stale' })
    }
    if (method === 'POST' && route !== '/options' && !sameChoice && !resetRoutes.has(route) && requestedEpoch !== undefined
      && (!/^\d+$/.test(String(requestedEpoch)) || Number(requestedEpoch) !== instance.epoch)) {
      throw Object.assign(new Error('当前进度已变化'), { status: 409, code: 'play-position-stale' })
    }

    if (method === 'GET' && route === '/ping') {
      return {
        ok: true,
        name: '@local/dsh-galgame',
        version: '1.0-b',
        mode: instance.generator.mode,
        model: instance.generator.modelLabel,
        root: instance.root,
        llm: Boolean(instance.selection),
        node: process.versions.node,
        dsh: '0.2.1-rc.5 || 0.2.2-rc.1 || 0.2.2-rc.3',
        capabilities: {
          connectionTrust: Boolean(deps.peer) || typeof connection?.requestRejection === 'function',
          harnessStream: typeof ctx.get('llm')?.stream === 'function',
          selection: Boolean(currentSelection()),
        },
      }
    }
    if (method === 'GET' && route === '/bootstrap') {
      return instance.bootstrap()
    }
    if (method === 'POST' && route === '/open') {
      const root = String(body.root || '').trim()
      if (!root) throw new Error('缺少作品目录')
      const resolved = path.resolve(root)
      if (resolved === PACKAGE_DIR || resolved.startsWith(PACKAGE_DIR + path.sep)) {
        throw new Error('作品目录不能放在插件安装目录里，更新插件会覆盖它；请换到作品目录（例如 ~/.dsh/galgame）')
      }
      const ensured = await ensureProjectRoot(root, TEMPLATE_DIR)
      await writeStateFile({ root: ensured.root })
      const next = await deps.getEngine({ reload: true, root: ensured.root })
      return next.bootstrap()
    }
    if (method === 'POST' && route === '/reload') {
      await instance.loadProject()
      return instance.bootstrap()
    }
    if (method === 'GET' && route === '/events') {
      jobs.subscribe(deps.res, () => {
        try { deps.assertOwner(); return true } catch { return false }
      })
      return
    }
    if (method === 'GET' && route === '/sync') {
      return { project: instance.root, epoch: instance.epoch, settingsRevision: instance.settings.revision }
    }
    if (method === 'POST' && route === '/next/start') {
      if (!/^[a-z0-9-]{1,80}$/i.test(body.intent ?? '')) throw new Error('缺少推进操作编号')
      const position = await instance.nextPosition()
      deps.assertOwner()
      if (position.epoch !== Number(requestedEpoch) || (body.cursor != null && position.cursor !== body.cursor)) {
        throw Object.assign(new Error('当前播放位置已变化'), { status: 409, code: 'play-position-stale' })
      }
      return jobs.start(instance, position, body.intent)
    }
    if (method === 'POST' && route === '/next/status') return jobs.status(jobs.get(instance, body.id))
    if (method === 'POST' && route === '/next/consume') return jobs.consume(instance, body.id)
    if (method === 'POST' && route === '/prepare') {
      if (body.mode === 'live') return instance.resumePlayback()
      if (body.mode === 'continue') {
        const slot = body.slot === undefined || body.slot === null || body.slot === ''
          ? undefined
          : String(body.slot)
        if (slot !== undefined && !SAVE_SLOTS.has(slot)) throw new Error('无效的存档槽位')
        return instance.prepareContinue(slot)
      }
      if(body.mode === 'restart') return instance.prepareRestart()
      if(body.mode && body.mode !== 'new') throw new Error('未知的准备模式')
      return instance.prepareNew()
    }
    if (method === 'POST' && route === '/new') {
      return instance.prepareNew({ opening: body.opening !== false })
    }
    if (method === 'POST' && route === '/next') {
      return instance.nextBatch(run => queueMutation(() => {
        deps.assertOwner()
        return run()
      }), deps.token)
    }
    if (method === 'GET' && route === '/read-keys') {
      return { readKeys: await instance.loadReadKeys() }
    }
    if (method === 'POST' && route === '/read-keys') {
      return instance.saveReadKeys(body.keys)
    }
    if (method === 'POST' && route === '/voice') {
      return instance.voiceFor(Number(body.turn), body.path, body.retry === true)
    }
    if (method === 'POST' && route === '/trust-endpoint') {
      return instance.trustEndpoints(body.fingerprint)
    }
    if (method === 'POST' && route === '/prefetch') {
      instance.primePlayback()
      return instance.prefetchStatus()
    }
    if (method === 'POST' && route === '/choose') {
      const operationId = body.operationId
      if (operationId !== undefined && (!/^[a-z0-9-]{1,80}$/i.test(operationId) || !Number.isSafeInteger(body.turn))) {
        throw new Error('选项请求编号或拍号无效')
      }
      return instance.choose(Number(body.index), operationId, body.turn)
    }
    if (method === 'POST' && route === '/rewind') {
      if (body.to !== undefined && body.to !== null) return instance.rewindTo(Number(body.to))
      return instance.rewind(Number(body.steps) || 1)
    }
    if (method === 'POST' && route === '/last-choice') {
      return instance.lastChoice()
    }
    if (method === 'POST' && route === '/advance') {
      return instance.advanceTo(Number(body.cursor), { views: body.views, surface: deps.surface })
    }
    if (method === 'GET' && route === '/records') {
      const limit = Number(url.searchParams.get('limit') || 200)
      const plotPath = url.searchParams.get('path')
      return instance.records({ limit, path: plotPath ? JSON.parse(plotPath) : undefined })
    }
    if (method === 'GET' && route === '/framing') {
      return { framing: await instance.readFraming(), doctorOn: Boolean(instance.cfg.doctor) }
    }
    if (method === 'POST' && route === '/framing') {
      const all = await instance.saveFraming(body.key, body.zoom)
      return { framing: all }
    }
    if (method === 'GET' && route === '/saves') {
      return { saves: instance.listSavesSync() }
    }
    if (method === 'POST' && route === '/save') {
      const slot = String(body.slot ?? 'auto')
      if (!SAVE_SLOTS.has(slot)) throw new Error('无效的存档槽位')
      if (slot === 'auto') throw new Error('自动存档只允许系统写入')
      const saves = await instance.save(slot, body)
      return { saves, slot }
    }
    if (method === 'POST' && route === '/slots/manage') return instance.manageSlot(body)
    if (method === 'POST' && route === '/load') {
      const slot = String(body.slot ?? 'auto')
      if (!SAVE_SLOTS.has(slot)) throw new Error('无效的存档槽位')
      return body.prepare ? instance.prepareContinue(slot) : instance.load(slot)
    }
    if (method === 'POST' && route === '/continue') {
      const loaded = await instance.continueGame()
      if (!loaded) throw new Error('还没有任何存档')
      return loaded
    }
    if (method === 'POST' && route === '/rewind-many') {
      return instance.rewind(Number(body.steps) || 5)
    }
    if (method === 'GET' && route === '/voice-fav') {
      const state = await instance.ensureState()
      const record = instance.lineRecords(state).at(-1) ?? null
      return { list: await instance.voiceFavList(), faved: await instance.voiceFavHas(record) }
    }
    if (method === 'POST' && route === '/voice-fav') {
      const state = await instance.ensureState()
      const record = body.record
        ? state.history.find(r=>Number(r.turn)===Number(body.record.turn)&&JSON.stringify(r.path??[])===JSON.stringify(body.record.path??[]))
        : instance.lineRecords(state).at(-1) ?? null
      const list = body.action === 'remove'
        ? await instance.voiceFavRemove(Number(body.index))
        : await instance.voiceFavToggle(record)
      return { list, available: Boolean(record?.voice), faved: await instance.voiceFavHas(record) }
    }
    if (method === 'GET' && route === '/favorite') {
      return { list: await instance.readFavorites() }
    }
    if (method === 'POST' && route === '/favorite') {
      return instance.toggleFavorite(body.record)
    }
    if (method === 'POST' && route === '/jump') {
      return instance.jumpTo(Number(body.turn))
    }
    if (method === 'POST' && route === '/wipe') {
      await instance.wipe()
      return { ok: true }
    }
    if (method === 'GET' && route === '/chapters') {
      return { chapters: await instance.loadChapters(await instance.ensureState()) }
    }
    if (method === 'GET' && route === '/diary') {
      const name = url.searchParams.get('name')
      const state = await instance.ensureState()
      if (name) return { name, entries: await instance.diaryEntries(name, state) }
      return { list: await instance.listDiary(state) }
    }
    if (method === 'POST' && route === '/options') {
      if (deps.lease && typeof body.revision !== 'string') {
        throw Object.assign(new Error('缺少当前设置版本'), { status: 409, code: 'settings-conflict' })
      }
      try {
        return await instance.setOptions(body.patch ?? {}, body.revision)
      } finally {
        jobs.notify()
      }
    }
    if (method === 'POST' && route === '/diagnostics/probe') return instance.probeMedia(body)
    if (method === 'GET' && route === '/diagnostics') return instance.diagnoseLogs()
    if (method === 'GET' && route === '/state') {
      const state = await instance.ensureState()
      return { state: instance.publicState(), choices: instance.choicesOf(state).choices }
    }
    throw new Error('未知路由 ' + method + ' ' + route)
  }
}

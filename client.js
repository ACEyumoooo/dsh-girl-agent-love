window.__ModuleLoader__.load({
  id: '@local/dsh-galgame',
  factory(require, browser) {
    const React = require('react')
    const h = React.createElement

const NS = 'galgame'
const PANEL_ID = 'galgame'
const SURFACE = browser ? 'web' : 'dsh'
const API = browser ? '/api' : '/galgame/api'
const CONTROL = { token: null, heartbeat: null }
const playWake = new Set()
const CONTROL_KEY = 'gg-web-window-token'
const CLIENT_VERSION = '1.0-b'
const DIALOGUE_COLORS = {
  dialogue: '#fffcf6',
  viewpoint: '#f5dfb6',
  unread: '#242a32',
  read: '#525a64',
}


const cx = (...parts) => parts.filter(Boolean).join(' ')

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)) }

function fmtTime(seconds) {
  if (!seconds) return ''
  const d = new Date(Number(seconds) * 1000)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function timeTone(scene) {
  const t = String(scene || '').split('_')[0]
  if (t === 'dusk') return 'dusk'
  if (t === 'night') return 'night'
  return 'day'
}

function sceneLabel(scene) {
  const [time, ...rest] = String(scene || '').split('_')
  const place = rest.join('_')
  const tz = { day: '白天', dusk: '黄昏', night: '夜晚' }[time] || '白天'
  const pz = {
    classroom: '教室', rooftop: '天台', gate: '校门', street: '坡道', corridor: '走廊',
    library: '图书室', gym: '体育馆', park: '公园', cafe: '咖啡店', home: '家', room: '房间',
  }[place] || place || '此处'
  return `${tz} · ${pz}`
}

function spriteInitial(name) {
  const s = String(name || '?').trim()
  return s.length <= 2 ? s : s.slice(0, 1)
}

function hashHue(name) {
  let n = 0
  for (const ch of String(name || '')) n = (n * 31 + ch.codePointAt(0)) % 360
  return n
}


async function api(route, body, options = {}) {
  const request = body === undefined
    ? { method: 'GET' }
    : {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }
  request.headers = { ...(request.headers || {}), 'x-galgame-client-version': CLIENT_VERSION }
  const controlToken=options.windowToken ?? (route==='/window/claim' ? null : CONTROL.token)
  if (controlToken) request.headers['x-galgame-window-token']=controlToken
  const timeoutMs = options.timeoutMs ?? 30000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const abortExternal = () => controller.abort()
  if (options.signal?.aborted) controller.abort()
  else options.signal?.addEventListener('abort', abortExternal, { once: true })
  const epoch = options.epoch ?? LIVE.epoch
  const project = options.project ?? LIVE.project
  if(body !== undefined && project)request.headers['x-galgame-project']=encodeURIComponent(project)
  if (body !== undefined && Number.isInteger(epoch)) {
    request.headers['x-galgame-epoch'] = String(epoch)
  }
  try {
    const res = await fetch(API + route, { ...request, signal: controller?.signal })
    let json = null
    try { json = await res.json() } catch { json = null }
    if (!res.ok || !json || json.ok !== true) {
      const message = json?.error || `请求失败（HTTP ${res.status}）`
      const error = new Error(message)
      error.code = json?.code || 'request-failed'
      error.details = json?.details || null
      error.status = res.status
      error.reportedByHost = Boolean(json?.error)
      throw error
    }
    const serverVersion = res.headers?.get?.('x-galgame-version') || json.data?.pluginVersion
    if (serverVersion && serverVersion !== CLIENT_VERSION) {
      const error = new Error('插件已更新，请强制刷新页面后重试（前端 ' + CLIENT_VERSION + '，宿主 ' + serverVersion + '）')
      error.code = 'client-version-mismatch'
      throw error
    }
    if (controlToken && !route.startsWith('/window/') && CONTROL.token !== controlToken) {
      throw new DOMException('游玩窗口已切换', 'AbortError')
    }
    const snapshot = json.data?.bootstrap ?? json.data
    const state = snapshot?.state
    if (options.track !== false && Number.isInteger(state?.epoch) && (LIVE.epoch == null || epoch === LIVE.epoch
      || ['/prepare', '/new', '/load', '/continue', '/open', '/reload', '/wipe', '/rewind', '/last-choice', '/jump', '/options', '/bootstrap'].includes(route))) LIVE.epoch = state.epoch
    if (options.track !== false && snapshot?.project?.root) {
      LIVE.project = snapshot.project.root
      if (!state) LIVE.epoch = Number.isInteger(snapshot.epoch) ? snapshot.epoch : null
    }
    return json.data
  } catch (error) {
    if (error?.name === 'AbortError') {
      if (options.signal?.aborted || (controlToken && CONTROL.token !== controlToken)) throw error
      const timeout = new Error('请求超时，请检查网络后重试；本次操作未确认完成')
      timeout.code = 'request-timeout'
      if (options.log !== false) logClientError(timeout, route)
      throw timeout
    }
    if (options.log !== false && !error.reportedByHost) logClientError(error, route)
    throw error
  } finally {
    if (timer) clearTimeout(timer)
    options.signal?.removeEventListener('abort', abortExternal)
  }
}

function waitForPlayChange(signal, ms) {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const finish = () => { cleanup(); resolve() }
    const abort = () => { cleanup(); reject(signal.reason) }
    const timer = setTimeout(finish, ms)
    const cleanup = () => {
      clearTimeout(timer)
      playWake.delete(finish)
      signal.removeEventListener('abort', abort)
    }
    playWake.add(finish)
    signal.addEventListener('abort', abort, { once: true })
  })
}

async function confirmRequest(route, body, options) {
  try {
    return await api(route, body, options)
  } catch (error) {
    if (options.signal?.aborted || error.name === 'AbortError' || (error.reportedByHost && error.status < 500)) throw error
    return api(route, body, options)
  }
}

function operationId() {
  return globalThis.crypto?.randomUUID?.() || (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2))
}

async function getNextBatch(cursor, options) {
  const intent = operationId()
  let job = await confirmRequest('/next/start', { cursor, intent }, options)
  const deadline = Date.now() + 10 * 60_000
  while (job.phase === 'pending') {
    if (Date.now() >= deadline) throw Object.assign(new Error('本段剧情等待超时'), { code: 'play-job-timeout' })
    await waitForPlayChange(options.signal, 2000)
    job = await confirmRequest('/next/status', { id: job.id }, options)
  }
  return confirmRequest('/next/consume', { id: job.id }, options)
}

async function watchPlayEvents(token, signal, onSync) {
  while (!signal.aborted) {
    try {
      const response = await fetch(API + '/events', {
        headers: { 'x-galgame-window-token': token, 'x-galgame-client-version': CLIENT_VERSION }, signal,
      })
      if (response.status === 423) return
      if (!response.ok || !response.body?.getReader || !response.headers?.get('content-type')?.startsWith('text/event-stream')) return
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      try {
        while (!signal.aborted) {
          const { value, done } = await reader.read()
          if (done) break
          pending += decoder.decode(value, { stream: true })
          let split
          while ((split = pending.indexOf('\n\n')) !== -1) {
            const event = pending.slice(0, split)
            pending = pending.slice(split + 2)
            if (event.split('\n').includes('data: sync')) {
              for (const wake of playWake) wake()
              onSync()
            }
          }
          if (pending.length > 4096) break
        }
      } finally { await reader.cancel().catch(() => {}) }
    } catch (error) {
      if (signal.aborted) return
      logClientError(error, 'play-events')
    }
    await waitForPlayChange(signal, 2000).catch(() => {})
  }
}

function logClientError(error, operation = 'ui-action', turn) {
  if (error?.reportedByHost || error?.loggedByClient || error?.name === 'AbortError') return
  if (error instanceof Error) error.loggedByClient = true
  const code = error?.code ?? 'client-error'
  const at = new Date(Date.now() + 28800000).toISOString().replace('Z', '+08:00')
  const metadata = { operation: operation.split('?')[0], code, turn, message: String(error?.message ?? error).slice(0, 600) }
  api('/client-error', metadata, { log: false, timeoutMs: 4000 }).catch(() => {
    console.warn('[galgame]', at, metadata.operation, code, '客户端错误暂时无法写入宿主日志')
  })
}

function boundedWait(promise, timeoutMs, message) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(message)
      error.code = 'cursor-timeout'
      reject(error)
    }, timeoutMs)
  })
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer))
}

function createCursorWriter(send, timeoutMs = 15000) {
  let pending = null
  let latest = null
  let running = null
  let failure = null
  let sequence = 0
  const viewPrefix = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  const samePlayback = (a, b) => a && b && a.epoch === b.epoch && a.project === b.project
  const merge = (earlier, next) => samePlayback(earlier, next)
    ? { ...next, views: [...earlier.views, ...next.views] }
    : next
  const drain = () => {
    if (running) return running
    const task = (async () => {
      while (pending) {
        const job = pending
        pending = null
        try {
          await send(job)
          failure = null
        } catch (error) {
          if (pending && !samePlayback(pending, job)) continue
          failure = error
          latest = pending ? merge(job, pending) : job
          pending = null
          throw error
        }
      }
    })()
    running = task
    task.finally(() => { if (running === task) running = null }).catch(() => {})
    return task
  }
  return {
    enqueue(job) {
      const { cursor, readKey, readAtEntry, voiceReadyAtEntry, presentation } = job
      const view = { turn: cursor, readKey, readAtEntry, voiceReadyAtEntry, presentation,
        shownAt: Date.now(), viewId: viewPrefix + '-' + (++sequence).toString(36) }
      pending = merge(pending ?? (failure ? latest : null), { ...job, views: [view] })
      latest = pending
      failure = null
      const task = drain()
      task.catch(() => {})
      return task
    },
    flush() {
      if (!running && failure && latest) { pending = latest; failure = null }
      return boundedWait(drain(), timeoutMs, '当前台词进度尚未提交，请重试；没有继续执行保存或选择')
    },
    reset() { pending = null; latest = null; failure = null },
  }
}



const NOTICE = { items: [], listeners: new Set(), installed: false, last: null }

function noticeRemove(id) {
  NOTICE.items = NOTICE.items.filter((item) => item.id !== id)
  for (const fn of NOTICE.listeners) fn()
}

const PANEL_LOG_KEY = 'galgame-panel-log'

function panelLog(event, detail, persist = true) {
  if (persist) try {
    const prev = JSON.parse(localStorage.getItem(PANEL_LOG_KEY) || '[]')
    const list = Array.isArray(prev) ? prev : []
    list.push({ at: new Date().toISOString(), event, detail: detail ?? null })
    localStorage.setItem(PANEL_LOG_KEY, JSON.stringify(list.slice(-80)))
  } catch {   }
  try { console.log('[galgame]', event, detail ?? '') } catch {  }
}

function notifyAllowed() {
  if (!Object.keys(LIVE.values).length) return false
  if (LIVE.audio.isNotifyEnabled === false) return false
  return String(LIVE.values.GALGAME_NOTIFY_ENABLED ?? '1') !== '0'
}

function noticePush(text, tone) {
  if (!notifyAllowed()) return
  const now = Date.now()
  if (NOTICE.last && NOTICE.last.text === text && now - NOTICE.last.at < 2000) return
  NOTICE.last = { text, at: now }
  const item = { id: Date.now() + Math.random(), text, tone: tone || 'info' }
  NOTICE.items = [...NOTICE.items, item].slice(-3)
  for (const fn of NOTICE.listeners) fn()
  setTimeout(() => noticeRemove(item.id), 5000)
  try {
    const audio = new Audio('/galgame/builtin/quack.mp3?v=1.5.3')
    if (!notifyAllowed()) return
    audio.volume = Math.max(0, Math.min(1, LIVE.audio.notify ?? 0.5))
    audio.play().catch(() => {})
  } catch {   }
}

function installTaskNotifier(ctx) {
  if (NOTICE.installed) return
  NOTICE.installed = true
  const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : null
  const list = sessions?.list
  if (list?.subscribe) {
    const previous = new Map()
    const scan = () => {
      const state = list.getSnapshot()
      for (const id of state.ids || []) {
        const row = state.byId?.[id]
        if (!row) continue
        if (row.origin === 'subagent' || row.subagent) { previous.set(id, Boolean(row.running)); continue }
        const was = previous.get(id)
        if (was === true && row.running === false) noticePush('任务完成', 'done')
        if (was !== undefined && was !== Boolean(row.running)) {
          panelLog('session-running', { id, running: Boolean(row.running) }, false)
        }
        previous.set(id, Boolean(row.running))
      }
    }
    try {
      list.subscribe(scan)
      scan()
    } catch {  }
  }
}


const LIVE = {
  values: {},
  epoch: null,
  project: null,
  bindings: {},
  audio: { master: 0.8, bgm: 0.48, talk: 0.36, sfx: 0.8, voice: 0.9, notify: 0.5, isNotifyEnabled: true },
  read: new Set(),
  ctrlHeld: false,
}

function applyLiveSettings(groups) {
  const map = {}
  for (const group of groups ?? []) {
    for (const item of group.items ?? []) map[item.key] = item.value
    for (const section of group.sections ?? []) {
      for (const item of section.items ?? []) map[item.key] = item.value
    }
  }
  LIVE.values = map
  LIVE.bindings = {}
  for (const [key, value] of Object.entries(map)) {
    if (key.startsWith('GALGAME_KEY_') && value) {
      LIVE.bindings[key] = String(value).split('+').map((part) => part.trim()).filter(Boolean).sort().join('+')
    }
  }
  const root = document.documentElement
  const alpha = Math.max(0, Math.min(100, Number(map.GALGAME_DIALOG_ALPHA ?? 100))) / 100
  root.style.setProperty('--gg-dialog-alpha', String(alpha))
  root.style.setProperty('--gg-font-scale', String(clamp(Number(map.GALGAME_FONT_SCALE ?? 100),90,115)/100))
  root.style.setProperty('--gg-ca-dialogue', map.GALGAME_COLOR_DIALOGUE || DIALOGUE_COLORS.dialogue)
  root.style.setProperty('--gg-ca-viewpoint', map.GALGAME_COLOR_VIEWPOINT || DIALOGUE_COLORS.viewpoint)
  root.style.setProperty('--gg-ca-unread', map.GALGAME_COLOR_UNREAD || DIALOGUE_COLORS.unread)
  root.style.setProperty('--gg-ca-read', map.GALGAME_COLOR_READ || DIALOGUE_COLORS.read)
  if (String(map.GALGAME_NOTIFY_ENABLED ?? '1') === '0' && typeof NOTICE !== 'undefined') {
    NOTICE.items = []
    for (const fn of NOTICE.listeners) fn()
  }
  const master = Number(map.GALGAME_VOL_MASTER || 80) / 100
  LIVE.audio = {
    master,
    bgm: (Number(map.GALGAME_VOL_BGM || 80) / 100) * master * 0.6,
    talk: (Number(map.GALGAME_VOL_BGM_TALK || 60) / 100) * master * 0.6,
    sfx: (Number(map.GALGAME_VOL_SFX || 80) / 100) * master,
    voice: (Number(map.GALGAME_VOL_VOICE || 90) / 100) * master,
    notify: (Number(map.GALGAME_VOL_NOTIFY ?? 50) / 100) * master, isNotifyEnabled: String(map.GALGAME_NOTIFY_ENABLED ?? '1') === '1',
  }
  const fontValue = String(map.GALGAME_FONT || '').trim()
  const isFontFile = /\.(ttf|otf|ttc|woff2?)$/i.test(fontValue)
  let face = document.getElementById('gg-font-face')
  if (!face) {
    face = document.createElement('style')
    face.id = 'gg-font-face'
    if (browser) face.nonce = browser.styleNonce
    document.head.appendChild(face)
  }
  if (isFontFile) {
    face.textContent = '@font-face{font-family:"gg-font";src:url("/galgame/asset/game/fonts/' + encodeURIComponent(fontValue) + '")}'
    root.style.setProperty('--gg-font-family', '"gg-font", "Noto Serif SC", "Songti SC", serif')
  } else {
    face.textContent = ''
    root.style.setProperty('--gg-font-family', fontValue
      ? '"' + fontValue.replace(/"/g, '') + '", "Noto Serif SC", "Songti SC", serif'
      : '"Noto Serif SC", "Songti SC", serif')
  }
}

function liveGet(key) {
  return LIVE.values[key]
}

function applyDisplayMode() {
  const want = String(LIVE.values.GALGAME_DISPLAY_MODE || 'window')
  const full = Boolean(document.fullscreenElement)
  if (want === 'fullscreen' && !full) {
    document.documentElement.requestFullscreen?.().catch(() => {})
  } else if (want !== 'fullscreen' && full) {
    document.exitFullscreen?.().catch(() => {})
  }
  if (String(LIVE.values.GALGAME_WINDOW_TOP) === '1') {
    try { window.focus() } catch {  }
  }
}

function useAudio() {
  const ref = React.useRef(null)
  const srcRef = React.useRef(null)
  const play = React.useCallback((url) => {
    const el = ref.current
    if (!el) return
    if (!url) {
      if (!el.paused) el.pause()
      srcRef.current = null
      return
    }
    if (srcRef.current === url) {
      if (el.paused) el.play().catch(() => {})
      return
    }
    srcRef.current = url
    el.src = url
    el.volume = LIVE.ctrlHeld ? LIVE.audio.talk : LIVE.audio.bgm
    el.play().catch(() => {})
  }, [])
  const syncVolume = React.useCallback(() => {
    const el = ref.current
    if (!el) return
    el.volume = LIVE.ctrlHeld ? LIVE.audio.talk : LIVE.audio.bgm
  }, [])
  return { ref, play, syncVolume }
}

function useVoice() {
  const ref = React.useRef(null)
  const requestRef = React.useRef(new Map())
  const serialRef = React.useRef(0)
  const stop = React.useCallback(() => {
    serialRef.current += 1
    const el = ref.current
    if (el) { el.pause(); el.removeAttribute?.('src'); el.load?.() }
  }, [])
  const play = React.useCallback((url) => {
    const el = ref.current
    if (!el || !url) return
    serialRef.current += 1
    el.src = url
    el.currentTime = 0
    el.volume = LIVE.audio.voice
    el.play().catch((error) => {
      if (error?.name !== 'AbortError') logClientError(error, 'voice-playback')
    })
  }, [])
  const playOrFetch = React.useCallback((record, isCurrent) => {
    if (!record) return
    if (record.voiceUrl) { play(record.voiceUrl); return }
    if (!record.is_speech || record.character === '旁白' || record.character === '全员') return
    const epoch = LIVE.epoch
    const work = LIVE.project
    const serial = serialRef.current
    const key = JSON.stringify([work, epoch, record.path, record.turn, record.text])
    let job = requestRef.current.get(key)
    if (!job) {
      job = api('/voice', { turn: record.turn, path: record.path }, { timeoutMs: 180000, epoch })
      requestRef.current.set(key, job)
      job.finally(() => {
        if (requestRef.current.get(key) === job) requestRef.current.delete(key)
      }).catch(() => {})
    }
    job.then((data) => {
      if (!data?.url || epoch !== LIVE.epoch || work !== LIVE.project || serial !== serialRef.current) return
      if (typeof isCurrent === 'function' && !isCurrent()) return
      play(data.url)
    }).catch(() => {})
  }, [play])
  React.useEffect(() => () => { serialRef.current += 1; ref.current?.pause() }, [])
  return { ref, play, playOrFetch, stop }
}


const CSS = `
.gg-dialogue-bar {
  margin-top: auto; padding-top: 10px;
  border-top: 1px solid var(--gg-ui-divider);
  container-type: inline-size;
  display: flex; align-items: center; justify-content: center; flex-wrap: wrap;
}
.gg-dialogue .gg-quickbar, .gg-dialogue-bar .gg-quickbar {
  position: static !important; left: auto !important; bottom: auto !important; transform: none !important;
  background: transparent !important; border: 0 !important; box-shadow: none !important;
  backdrop-filter: none !important; padding: 0 !important; z-index: auto !important;
}
.gg-dialogue .gg-qbtn { color: var(--gg-ui-ink); background: var(--gg-ui-surface); }
.gg-dialogue .gg-qbtn:hover { color: var(--gg-ui-accent); background: var(--gg-ui-hover); }
.gg-dialogue .gg-qbtn-on { color: var(--gg-ui-accent); background: var(--gg-ui-selected); }

.gg-root {

  font-family: "Noto Sans SC", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  --gg-safe-bottom: env(safe-area-inset-bottom, 0px);
  --gg-safe-top: env(safe-area-inset-top, 0px);
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 520px;
  overflow: hidden;
  color-scheme: light;
  background: var(--gg-ui-canvas);
  color: var(--gg-ui-ink);
  font-family: "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  user-select: none;
  isolation: isolate;
}
.gg-root * { box-sizing: border-box; }
.gg-play-surface { display: contents; }
.gg-root img { -webkit-user-drag: none; }


.gg-stage { position: absolute; inset: 0; cursor: pointer; }
.gg-bg { position: absolute; inset: 0; }
.gg-bg-anim { animation: gg-fade .55s ease; }
@keyframes gg-fade { from { opacity: 0; transform: scale(1.015) } to { opacity: 1; transform: scale(1) } }
.gg-bg-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.gg-bg-day { background: linear-gradient(165deg, #cfe6f7 0%, #e8f1ea 48%, #f8e8d3 100%); }
.gg-bg-dusk { background: linear-gradient(165deg, #f2a878 0%, #c1749b 46%, #4a3d74 100%); }
.gg-bg-night { background: linear-gradient(165deg, #131b33 0%, #222d55 52%, #382b52 100%); }
.gg-bg::after {
  content: "";
  position: absolute; inset: 0;
  background:
    radial-gradient(60% 45% at 72% 18%, rgba(255,255,255,.34), transparent 70%),
    radial-gradient(45% 40% at 18% 88%, rgba(0,0,0,.22), transparent 70%);
  pointer-events: none;
}
.gg-bg-night::after {
  background:
    radial-gradient(40% 30% at 74% 14%, rgba(180,198,255,.32), transparent 70%),
    radial-gradient(60% 50% at 22% 92%, rgba(0,0,0,.42), transparent 70%);
}
.gg-grain {
  position: absolute; inset: 0; opacity: .16; pointer-events: none;
  background-image: radial-gradient(rgba(255,255,255,.5) 1px, transparent 1px);
  background-size: 3px 3px;
  mix-blend-mode: overlay;
}
.gg-vignette {
  position: absolute; inset: 0; pointer-events: none;
  background: radial-gradient(120% 90% at 50% 30%, transparent 40%, rgba(8,6,14,.55) 100%);
}


.gg-sprites {
  position: absolute; left: 0; right: 0; top: 3%; bottom: 250px;
  overflow: hidden;
  pointer-events: none;
}
.gg-sprite {
  position: absolute; top: 0; height: 100%;
  display: flex; align-items: flex-start; justify-content: center;
  max-width: none;
  filter: drop-shadow(0 18px 30px rgba(0,0,0,.45));
  transition: opacity .35s ease, transform .45s cubic-bezier(.2,.9,.2,1), filter .35s ease;
  opacity: .58;
}
.gg-sprite-active { opacity: 1; }


.gg-sprite img {
  height: var(--gg-zoom, 285%); width: auto;
  max-height: none; max-width: none;
  flex: none;
  object-fit: contain; object-position: top center;
  display: block;
}
.gg-figure {
  position: relative; width: 82%; height: var(--gg-zoom, 285%);
}
.gg-figure-body {
  position: absolute; left: 50%; bottom: -6%; transform: translateX(-50%);
  width: 62%; height: 58%;
  border-radius: 46% 46% 30% 30% / 30% 30% 12% 12%;
  background: linear-gradient(180deg, var(--gg-fig-a), var(--gg-fig-b));
  box-shadow: inset 0 -30px 60px rgba(0,0,0,.2);
}
.gg-figure-head {
  position: absolute; left: 50%; bottom: 48%; transform: translateX(-50%);
  width: 42%; height: 30%;
  border-radius: 48% 48% 44% 44% / 52% 52% 40% 40%;
  background: linear-gradient(180deg, var(--gg-fig-a), var(--gg-fig-b));
  box-shadow: inset 0 -18px 30px rgba(0,0,0,.18);
}
.gg-figure-hair {
  position: absolute; left: 50%; bottom: 52%; transform: translateX(-50%);
  width: 52%; height: 34%;
  border-radius: 50% 50% 40% 40% / 60% 60% 30% 30%;
  background: linear-gradient(180deg, var(--gg-fig-hair, #3a2b3f), rgba(0,0,0,.35));
  clip-path: polygon(4% 0, 96% 0, 100% 60%, 88% 100%, 74% 52%, 50% 44%, 26% 52%, 12% 100%, 0 60%);
  opacity: .95;
}
.gg-figure-face {
  position: absolute; left: 50%; bottom: 60%; transform: translateX(-50%);
  width: 24%; height: 5%; display: flex; justify-content: space-between; align-items: center;
  opacity: .55;
}
.gg-figure-eye { width: 9%; height: 100%; border-radius: 50%; background: #241d2c; }
.gg-sprite-name {

  position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);
}
.gg-sprite-multi .gg-sprite-name { display: none; }


.gg-dialogue {
  position: absolute; left: 50%; bottom: 26px; transform: translateX(-50%);
  width: calc(100% - 32px);
  display: flex; flex-direction: column;
  background: color-mix(in srgb, var(--gg-active-dialogue, var(--gg-ca-dialogue, ${DIALOGUE_COLORS.dialogue})) calc(var(--gg-dialog-alpha, 1) * 100%), transparent);
  border: 1px solid var(--gg-ui-line);
  border-radius: 18px;
  backdrop-filter: blur(14px) saturate(120%);
  box-shadow: 0 24px 60px var(--gg-ui-shade), inset 0 1px 0 #fff8;
  padding: 30px 34px 14px;
  cursor: pointer;
  min-height: 300px;
}
.gg-name {
  font-family: var(--gg-font-family, "Noto Serif SC", "Songti SC", serif);
  position: absolute; top: -18px; left: 30px;
  display: inline-flex; align-items: center; gap: 8px;
  padding: 6px 20px 7px;
  border-radius: 12px 12px 12px 4px;
  background: var(--gg-ui-selected);
  color: var(--gg-ui-accent);
  font-size: 15px; font-weight: 600; letter-spacing: .08em;
  box-shadow: 0 8px 22px var(--gg-ui-shade);
}
.gg-dialogue-viewpoint { --gg-active-dialogue: var(--gg-ca-viewpoint, ${DIALOGUE_COLORS.viewpoint}); }
.gg-name-narration { background: var(--gg-ui-control); }
.gg-text {
  font-size: 17.5px; line-height: 2; letter-spacing: .02em;
  color: var(--gg-ca-unread, ${DIALOGUE_COLORS.unread}); min-height: 2.2em;
  max-height: 34vh; overflow-y: auto;
  white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere;
  font-family: var(--gg-font-family, "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif);
}
.gg-text-narration { color: var(--gg-ca-unread, ${DIALOGUE_COLORS.unread}); }
.gg-dialogue { background-image: var(--gg-ui-dialogue, none); background-size: cover; background-position: center; }
.gg-choices { background-image: var(--gg-ui-choice, none); background-size: cover; background-position: center; border-radius: 16px; }
.gg-menu::before { content: ""; position: absolute; inset: 0; pointer-events: none; background-image: var(--gg-ui-title, none); background-size: cover; background-position: center; opacity: .35; }
.gg-text.gg-read { color: var(--gg-ca-read, ${DIALOGUE_COLORS.read}); }
.gg-next {
  position: absolute; right: 24px; bottom: 16px;
  width: 10px; height: 10px; border-radius: 50%;
  background: var(--gg-ui-accent);
  animation: gg-bob 1.1s ease-in-out infinite;
  box-shadow: 0 0 12px var(--gg-ui-shade);
}
@keyframes gg-bob { 0%,100% { transform: translateY(0); opacity: .55 } 50% { transform: translateY(4px); opacity: 1 } }
.gg-carets { display: inline-block; width: .6em; }


.gg-choices {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: min(560px, 80%);
  display: flex; flex-direction: column; gap: 14px;
  z-index: 6;
}
.gg-choice {
  position: relative;
  padding: 16px 22px 16px 26px;
  border-radius: 14px;
  border: 1px solid var(--gg-ui-line);
  background: var(--gg-ui-surface);
  backdrop-filter: blur(12px);
  color: var(--gg-ui-ink);
  cursor: pointer; text-align: left;
  transition: transform .18s ease, background .18s ease, border-color .18s ease, box-shadow .18s ease;
  font-size: 16px; letter-spacing: .02em;
}
.gg-choice::before {
  content: ""; position: absolute; left: 0; top: 12px; bottom: 12px; width: 3px;
  border-radius: 3px; background: var(--gg-ui-accent); opacity: .55;
  transition: opacity .18s ease, top .18s ease, bottom .18s ease;
}
.gg-choice:hover { transform: translateY(-2px); background: var(--gg-ui-hover); border-color: var(--gg-ui-accent); box-shadow: 0 14px 34px var(--gg-ui-shade); }
.gg-choice:hover::before { opacity: 1; top: 6px; bottom: 6px; }
.gg-choice-hint { display: block; margin-top: 6px; font-size: 12.5px; color: var(--gg-ui-muted); letter-spacing: .02em; }
.gg-choice-label { font-weight: 600; }
.gg-choice-read :is(.gg-choice-label,.gg-choice-hint) { color: var(--gg-ca-read, ${DIALOGUE_COLORS.read}); }


.gg-top {
  position: absolute; top: 0; left: 0; right: 0;
  display: flex; align-items: center; justify-content: flex-end;
  gap: 12px;
  padding: 18px 24px;
  pointer-events: none;
  overflow: hidden;
  z-index: 5;
}
.gg-chapter {
  flex: 1 1 auto; min-width: 0;
  font-family: "Noto Serif SC", "Songti SC", serif;
  font-size: 15px; letter-spacing: .24em; color: var(--gg-ui-ink);
  text-shadow: 0 1px 4px #fff, 0 0 8px #fff;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.gg-tools { display: flex; gap: 8px; pointer-events: auto; flex: none; }
.gg-chip {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 7px 13px; border-radius: 999px;
  border: 1px solid var(--gg-ui-line);
  background: var(--gg-ui-surface);
  backdrop-filter: blur(10px);
  color: var(--gg-ui-ink); font-size: 12.5px; cursor: pointer;
  transition: background .16s ease, border-color .16s ease;
}
.gg-chip:hover { background: var(--gg-ui-hover); border-color: var(--gg-ui-accent); }
.gg-chip-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--gg-ui-success); box-shadow: 0 0 8px var(--gg-ui-shade); }
.gg-chip-dot-mock { background: var(--gg-ui-accent); box-shadow: 0 0 8px var(--gg-ui-shade); }


.gg-quickbar {
  position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 2px;
  padding: 6px 14px; border-radius: 14px;
  background: var(--gg-ui-surface);
  border: 1px solid var(--gg-ui-line);
  backdrop-filter: blur(12px);
  box-shadow: 0 14px 34px var(--gg-ui-shade);
  z-index: 6;
}
.gg-qbtn {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 8px 10px; border: 0; border-radius: 8px; background: transparent;
  color: var(--gg-ui-ink); font-size: 12px; letter-spacing: .1em; cursor: pointer;
  transition: background .15s ease, color .15s ease;
  white-space: nowrap;
}
.gg-qbtn:hover { background: var(--gg-ui-hover); color: var(--gg-ui-accent); }
.gg-qbtn-on { background: var(--gg-ui-selected); color: var(--gg-ui-accent); }
.gg-qbtn-icon { font-size: 13px; line-height: 1; font-family: "Segoe UI Symbol", system-ui, sans-serif; font-variant-emoji: text; }
.gg-qsep { width: 1px; height: 18px; margin: 0 6px; background: var(--gg-ui-line); }
.gg-qbadge { font-size: 10px; color: var(--gg-ui-accent); margin-left: 4px; }
.gg-tooltip {
  position: absolute; z-index: 60; pointer-events: none;
  padding: 5px 10px; border-radius: 7px; font-size: 11.5px; letter-spacing: .06em;
  background: var(--gg-ui-surface); color: var(--gg-ui-ink); border: 1px solid var(--gg-ui-line);
}


.gg-toast {
  position: absolute; left: 50%; top: 76px; transform: translateX(-50%);
  padding: 9px 20px; border-radius: 999px;
  background: var(--gg-ui-surface); border: 1px solid var(--gg-ui-line);
  color: var(--gg-ui-ink); font-size: 13px; letter-spacing: .06em;
  backdrop-filter: blur(10px);
  animation: gg-toast-in .3s ease;
  z-index: 8;
}
@keyframes gg-toast-in { from { opacity: 0; transform: translate(-50%, -8px) } to { opacity: 1; transform: translate(-50%, 0) } }
.gg-chapter-card {
  position: absolute; left: 50%; top: 42%; transform: translate(-50%, -50%);
  text-align: center; z-index: 9; pointer-events: none;
  animation: gg-chapter 2.6s ease forwards;
}
.gg-chapter-card strong {
  display: block; font-family: "Noto Serif SC", "Songti SC", serif;
  font-size: 30px; letter-spacing: .3em; color: var(--gg-ui-ink);
  text-shadow: 0 1px 5px #fff, 0 0 14px #fff;
  padding-left: .3em;
}
.gg-chapter-card span { display: block; margin-top: 12px; font-size: 12px; letter-spacing: .5em; color: var(--gg-ui-ink); text-shadow: 0 1px 5px #fff, 0 0 14px #fff; }
@keyframes gg-chapter {
  0% { opacity: 0; transform: translate(-50%, -46%) }
  18% { opacity: 1; transform: translate(-50%, -50%) }
  78% { opacity: 1 }
  100% { opacity: 0 }
}


.gg-veil {
  position: absolute; inset: 0; z-index: 20;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px;
  background: radial-gradient(80% 70% at 50% 40%, #fffcf6ee, #f2eee5f5);
  backdrop-filter: blur(2px);
}
.gg-veil p { margin: 0; font-size: 13.5px; letter-spacing: .18em; color: var(--gg-ui-muted); }
.gg-pen { width: 46px; height: 46px; border-radius: 50%; border: 2px solid var(--gg-ui-divider); border-top-color: var(--gg-ui-accent); animation: gg-spin 1s linear infinite; }
@keyframes gg-spin { to { transform: rotate(360deg) } }


body.gg-panel-active .dshwv-root,
body.gg-panel-active .dshwv-wrap { display: none !important; }


.gg-notices { position: absolute; top: 18px; right: 18px; z-index: 60; display: flex; flex-direction: column; gap: 8px; pointer-events: none; }
.gg-notice {
  min-width: 170px; padding: 10px 14px; border-radius: 12px;
  background: var(--gg-ui-surface); border: 1px solid var(--gg-ui-line);
  color: var(--gg-ui-ink); font-size: 13px; letter-spacing: .06em;
  box-shadow: 0 12px 30px var(--gg-ui-shade);
  transform: translateX(120%); opacity: 0;
  animation: gg-notice-in .28s ease forwards, gg-notice-out .28s ease 4.7s forwards;
}
.gg-notice-done { border-color: var(--gg-ui-success); }
.gg-notice-ask { border-color: var(--gg-ui-accent); }
@keyframes gg-notice-in { to { transform: translateX(0); opacity: 1; } }
@keyframes gg-notice-out { to { transform: translateX(120%); opacity: 0; } }


.gg-load-card {
  width: min(440px, 84vw);
  padding: 26px 28px 24px;
  border-radius: 18px;
  background: var(--gg-ui-surface);
  border: 1px solid var(--gg-ui-line);
  box-shadow: 0 30px 80px var(--gg-ui-shade);
}
.gg-load-title {
  font-family: "Noto Serif SC", "Songti SC", serif;
  font-size: 20px; letter-spacing: .18em; color: var(--gg-ui-ink); margin-bottom: 18px;
}
.gg-load-bar {
  height: 6px; border-radius: 999px; overflow: hidden;
  background: var(--gg-ui-divider);
}
.gg-load-fill {
  height: 100%; border-radius: 999px;
  background: linear-gradient(90deg, #a16a24, #b67f30);
  box-shadow: 0 0 14px var(--gg-ui-shade);
  transition: width .34s ease;
}
.gg-load-stage { margin-top: 12px; font-size: 12px; letter-spacing: .12em; color: var(--gg-ui-muted); }


.gg-menu {
  position: absolute; inset: 0;
  background: url('/galgame/builtin/main-menu.png') center / cover no-repeat, #0d0b14;
  z-index: 10;
}
.gg-menu::after {
  content: ""; position: absolute; inset: 0; pointer-events: none;
  background:
    linear-gradient(90deg, rgba(6,5,12,.46) 0%, rgba(6,5,12,.26) 16%, rgba(6,5,12,.06) 34%, rgba(6,5,12,0) 52%, rgba(6,5,12,.02) 100%),
    linear-gradient(180deg, rgba(6,5,12,0), rgba(6,5,12,.03));
}
.gg-menu-rail {
  position: relative; z-index: 2; width: min(320px, 34vw); height: 100%;
  display: flex; flex-direction: column; justify-content: center; gap: 2px;
  padding: 0 clamp(28px, 4vw, 56px);
  background: transparent;
}
.gg-menu-kicker { font-size: 11px; letter-spacing: .42em; color: rgba(240,196,106,.75); margin-bottom: 26px; }
.gg-menu-btn {
  display: flex; align-items: baseline; justify-content: space-between; gap: 18px;
  padding: 13px 2px; border: 0; background: transparent;
  color: rgba(255,250,242,.92); font-size: 16px; letter-spacing: .14em;
  text-shadow: 0 2px 12px rgba(0,0,0,.55);
  cursor: pointer; text-align: left; border-bottom: 1px solid rgba(255,255,255,.16);
  transition: color .18s ease, padding-left .18s ease;
}
.gg-menu-btn:hover:not(:disabled) { color: #f6d79a; padding-left: 10px; }
.gg-menu-btn:disabled { opacity: .3; cursor: default; }
.gg-menu-btn small { font-size: 10.5px; letter-spacing: .06em; color: rgba(253,247,234,.34); }
.gg-menu-title-box {
  position: absolute; right: clamp(28px, 5vw, 72px); bottom: clamp(26px, 5vw, 64px);
  z-index: 2; text-align: right;
}
.gg-menu-title {
  font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", serif;
  font-size: clamp(34px, 4.6vw, 58px); line-height: 1.2; margin: 0;
  letter-spacing: .08em; color: #fdf7ea; text-shadow: 0 10px 40px rgba(0,0,0,.5);
}
.gg-menu-sub { margin: 10px 0 0; color: rgba(253,247,234,.5); font-size: 12.5px; letter-spacing: .12em; }
.gg-menu-version { margin-top: 6px; font-size: 11px; letter-spacing: .3em; color: rgba(253,247,234,.3); }
.gg-menu-mode { display: inline-flex; align-items: center; gap: 8px; margin-top: 22px; }
.gg-menu-foot { position: absolute; left: clamp(28px, 4vw, 56px); bottom: 22px; z-index: 2; font-size: 10.5px; letter-spacing: .12em; color: rgba(253,247,234,.26); }


.gg-overlay {
  position: absolute; inset: 0; z-index: 30;
  display: flex; align-items: center; justify-content: center;
  padding: 40px;
  background: var(--gg-ui-shade);
  backdrop-filter: blur(6px);
}
.gg-panel {
  width: min(980px, 100%); max-height: min(760px, 92%);
  min-width: 0;
  display: flex; flex-direction: column;
  background: var(--gg-ui-surface);
  border: 1px solid var(--gg-ui-line);
  border-radius: 20px;
  box-shadow: 0 40px 100px var(--gg-ui-shade);
  overflow: hidden;
}
.gg-panel-wide { width: min(1180px, 100%); }
.gg-panel-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 20px 26px; border-bottom: 1px solid var(--gg-ui-divider);
}
.gg-panel-head h2 {
  margin: 0; font-family: "Noto Serif SC", "Songti SC", serif;
  font-size: 19px; letter-spacing: .2em; color: var(--gg-ui-ink); font-weight: 600;
}
.gg-panel-tabs { display: flex; gap: 6px; }
.gg-tab {
  padding: 6px 14px; border-radius: 999px; border: 1px solid transparent;
  background: transparent; color: var(--gg-ui-muted); font-size: 12.5px; cursor: pointer;
  letter-spacing: .08em;
}
.gg-tab-on { background: var(--gg-ui-selected); color: var(--gg-ui-accent); border-color: var(--gg-ui-accent); }
.gg-panel-body { flex: 1; min-height: 0; padding: 22px 26px 16px; overflow: auto; min-width: 0; overflow-x: hidden; }
.gg-close {
  width: 32px; height: 32px; border-radius: 50%; border: 1px solid var(--gg-ui-line);
  background: transparent; color: var(--gg-ui-ink); font-size: 15px; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}
.gg-close:hover { background: var(--gg-ui-hover); color: var(--gg-ui-accent); }


.gg-saves-label { font-size: 12px; letter-spacing: .1em; color: var(--gg-ui-muted); margin: 0 0 8px; }
.gg-saves { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; }
.gg-slot {
  position: relative; text-align: left; cursor: pointer;
  border-radius: 12px; overflow: hidden;
  border: 1px solid var(--gg-ui-line);
  background: var(--gg-ui-card);
  transition: border-color .18s ease, transform .18s ease, background .18s ease;
  padding: 8px; color: inherit;
}
.gg-slot:hover { border-color: var(--gg-ui-accent); transform: translateY(-2px); background: var(--gg-ui-hover); }
.gg-slot-shot {
  position: relative; width: 100%; aspect-ratio: 484 / 254; border-radius: 8px; overflow: hidden;
  background: var(--gg-ui-card);
}
.gg-slot-shot img { width: 100%; height: 100%; object-fit: cover; display: block; }
.gg-slot-shot-fill {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  background: linear-gradient(150deg, var(--gg-ui-control), var(--gg-ui-surface));
  font-size: 13px; letter-spacing: .2em; color: var(--gg-ui-muted);
}
.gg-slot-badge {
  position: absolute; left: 6px; top: 6px; padding: 2px 7px; border-radius: 5px;
  background: var(--gg-ui-selected); color: var(--gg-ui-accent); font-size: 10px; letter-spacing: .1em;
}
.gg-slot-title { margin-top: 8px; font-size: 12.5px; color: var(--gg-ui-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gg-slot-meta { margin-top: 3px; display: flex; justify-content: space-between; font-size: 10.5px; color: var(--gg-ui-muted); }
.gg-saves-footer { margin-top: 16px; font-size: 11.5px; color: var(--gg-ui-muted); letter-spacing: .04em; }
.gg-slot-actions { display: flex; gap: 8px; margin-top: 18px; justify-content: flex-end; }


.gg-log-list { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.gg-log-row {
  position: relative;
  display: grid; grid-template-columns: 56px minmax(0, 1fr) auto;
  gap: 14px; align-items: start;
  min-width: 0;
  padding: 12px 14px; border-radius: 13px;
  background: var(--gg-ui-card);
  border: 1px solid var(--gg-ui-line);
  transition: background .16s ease, border-color .16s ease;
}
.gg-log-row:hover { background: var(--gg-ui-hover); border-color: var(--gg-ui-accent); }
.gg-log-row-narration { padding-left: 14px; }
.gg-log-row-narration::before {
  content: ""; position: absolute; left: 0; top: 14px; bottom: 14px; width: 2px;
  border-radius: 2px; background: var(--gg-ui-accent);
}
.gg-log-avatar-empty { background: transparent; }
.gg-log-avatar {
  width: 56px; height: 56px; border-radius: 12px; overflow: hidden;
  background: var(--gg-ui-control); flex: none;
}
.gg-log-avatar img {
  width: 100%; height: 100%; object-fit: cover; object-position: top center;
  display: block;
  transform: scale(1.55);
  transform-origin: 50% 8%;
}
.gg-log-avatar-text {
  display: flex; align-items: center; justify-content: center;
  font-family: "Noto Serif SC", "Songti SC", serif; font-size: 20px; font-weight: 600; color: var(--gg-ui-accent);
  background: var(--gg-ui-selected);
}
.gg-log-main { min-width: 0; }
.gg-log-name { font-size: 12px; letter-spacing: .14em; color: var(--gg-ui-accent); margin-bottom: 4px; }
.gg-log-body {
  font-family: "Noto Serif SC", "Songti SC", serif;
  font-size: 14.5px; line-height: 1.9; color: var(--gg-ui-ink);
  word-break: break-word; overflow-wrap: anywhere; white-space: pre-wrap;
}
.gg-log-actions { display: flex; gap: 6px; align-items: flex-start; }
.gg-log-btn {
  width: 30px; height: 30px; border-radius: 9px;
  border: 1px solid var(--gg-ui-line); background: var(--gg-ui-control);
  color: var(--gg-ui-ink); cursor: pointer; font-size: 13px; line-height: 1;
  transition: color .15s ease, border-color .15s ease, background .15s ease;
}
.gg-log-btn:hover { color: var(--gg-ui-accent); border-color: var(--gg-ui-accent); background: var(--gg-ui-hover); }
.gg-log-btn-on { color: var(--gg-ui-accent); border-color: var(--gg-ui-accent); background: var(--gg-ui-selected); }
.gg-log-btn:disabled { opacity: .28; cursor: default; }
.gg-log-count { font-size: 11px; letter-spacing: .08em; color: var(--gg-ui-muted); margin-right: 10px; align-self: center; }
.gg-log-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 26px 18px; border-top: 1px solid var(--gg-ui-divider);
}
.gg-log-foot span { font-size: 11.5px; color: var(--gg-ui-muted); letter-spacing: .06em; }
.gg-empty { text-align: center; padding: 60px 0; color: var(--gg-ui-muted); letter-spacing: .1em; font-size: 13px; }


.gg-settings { display: flex; gap: 20px; min-height: 420px; }
.gg-settings-nav { width: 190px; flex: none; display: flex; flex-direction: column; gap: 2px; }
.gg-nav-item {
  text-align: left; padding: 9px 12px; border-radius: 9px; border: 0; background: transparent;
  color: var(--gg-ui-ink); font-size: 13px; cursor: pointer; letter-spacing: .04em;
}
.gg-nav-item:hover { background: var(--gg-ui-hover); color: var(--gg-ui-accent); }
.gg-nav-on { background: var(--gg-ui-selected); color: var(--gg-ui-accent); }
.gg-settings-body { flex: 1; overflow: auto; padding-right: 6px; max-height: 520px; }
.gg-group-title { font-size: 12px; letter-spacing: .3em; color: var(--gg-ui-accent); margin: 4px 0 14px; }
.gg-group-hint { margin: -6px 0 12px; font-size: 12px; color: var(--gg-ui-muted); letter-spacing: .04em; }
.gg-group-sub { margin: 16px 0 4px; padding-bottom: 6px; font-size: 13px; letter-spacing: .18em; color: var(--gg-ui-accent); border-bottom: 1px solid var(--gg-ui-divider); }
.gg-seg { display: inline-flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.gg-seg-btn { padding: 6px 10px; border-radius: 8px; border: 1px solid var(--gg-ui-line); background: var(--gg-ui-control); color: var(--gg-ui-ink); font-size: 12px; cursor: pointer; }
.gg-seg-btn.gg-seg-on { background: var(--gg-ui-selected); border-color: var(--gg-ui-accent); color: var(--gg-ui-accent); }
.gg-slider { display: flex; align-items: center; gap: 10px; min-width: 210px; justify-content: flex-end; }
.gg-slider input[type=range] { width: 160px; accent-color: var(--gg-ui-accent); }
.gg-slider-val { width: 34px; text-align: right; font-size: 12px; color: var(--gg-ui-muted); }
.gg-color { display: flex; align-items: center; gap: 8px; }
.gg-color input[type=color] { width: 44px; height: 28px; border: 1px solid var(--gg-ui-line); border-radius: 6px; background: transparent; padding: 0; }
.gg-color-hex { font-size: 11px; color: var(--gg-ui-muted); }
.gg-fontpick { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
.gg-fontpick-row { display: flex; align-items: center; gap: 8px; justify-content: flex-end; }
.gg-fontpick-select { min-width: 180px; color: var(--gg-ui-ink); background: var(--gg-ui-surface); border: 1px solid var(--gg-ui-line); border-radius: 8px; padding: 7px 10px; }
.gg-fontpick-select option { color: var(--gg-ui-ink); background: var(--gg-ui-surface); }
.gg-fontpick-select option:checked { color: var(--gg-ui-accent); background: var(--gg-ui-selected); }
.gg-fontpick-note { font-size: 11px; color: var(--gg-ui-muted); }
.gg-keybind { display: flex; align-items: center; gap: 8px; }
.gg-keybind-btn { min-width: 130px; text-align: center; }
.gg-keybind-on { border-color: var(--gg-ui-accent); color: var(--gg-ui-accent); }
.gg-keybind-conflict { border-color: var(--gg-ui-danger) !important; color: var(--gg-ui-danger) !important; box-shadow: inset 0 0 0 1px var(--gg-ui-danger); }
.gg-keybind-warn { font-size: 11px; color: var(--gg-ui-danger); letter-spacing: .04em; }
.gg-text-preview { margin: 6px 0 18px; padding: 12px; border-radius: 12px; background: var(--gg-ui-card); border: 1px solid var(--gg-ui-line); }
.gg-text-preview-box { position: relative; border-radius: 10px; padding: 24px 20px 18px; }
.gg-text-preview-name { position: absolute; top: -10px; left: 14px; font-size: 11px; padding: 2px 10px; border-radius: 8px; background: var(--gg-ui-selected); color: var(--gg-ui-accent); letter-spacing: .1em; }
.gg-text-preview-line { font-size: 17px; line-height: 1.9; letter-spacing: .02em; min-height: 1.9em; }
.gg-text-preview-caret { opacity: .65; }
.gg-text-preview-cps { position: absolute; right: 14px; bottom: 8px; font-size: 11px; letter-spacing: .08em; opacity: .55; }
.gg-field { padding: 11px 0; border-bottom: 1px solid var(--gg-ui-divider); }
.gg-field-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.gg-field-label { font-size: 13.5px; color: var(--gg-ui-ink); }
.gg-field-hint { margin-top: 5px; font-size: 11.5px; line-height: 1.7; color: var(--gg-ui-muted); max-width: 560px; }
.gg-field-key { display: none; }
.gg-input, .gg-select {
  background: var(--gg-ui-surface); border: 1px solid var(--gg-ui-line);
  border-radius: 8px; color: var(--gg-ui-ink); font-size: 12.5px; padding: 7px 10px; min-width: 200px;
  font-family: inherit;
}
.gg-input:focus, .gg-select:focus { outline: none; border-color: var(--gg-ui-accent); background: var(--gg-ui-surface); }
.gg-switch {
  width: 42px; height: 24px; border-radius: 999px; border: 0; padding: 2px;
  background: var(--gg-ui-line); cursor: pointer; transition: background .18s ease; flex: none;
}
.gg-switch span { display: block; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: transform .18s ease; }
.gg-switch-on { background: var(--gg-ui-accent); }
.gg-switch-on span { transform: translateX(18px); }
.gg-btn {
  padding: 9px 18px; border-radius: 10px; border: 1px solid var(--gg-ui-line);
  background: var(--gg-ui-control); color: var(--gg-ui-ink); font-size: 12.5px; cursor: pointer;
  letter-spacing: .06em; transition: background .16s ease, border-color .16s ease;
}
.gg-btn:hover { background: var(--gg-ui-hover); border-color: var(--gg-ui-accent); }
.gg-btn-primary { background: var(--gg-ui-selected); border-color: var(--gg-ui-accent); }
.gg-btn-primary:hover { background: var(--gg-ui-hover); }
.gg-btn-danger { color: var(--gg-ui-danger); border-color: var(--gg-ui-danger); }
.gg-note {
  padding: 10px 14px; border-radius: 10px; font-size: 12px; line-height: 1.8;
  background: var(--gg-ui-card); border: 1px solid var(--gg-ui-line); color: var(--gg-ui-ink);
}
.gg-path { font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; color: var(--gg-ui-muted); word-break: break-all; }


.gg-diary { display: grid; grid-template-columns: 210px 1fr; gap: 22px; min-height: 420px; }
.gg-diary-list { display: flex; flex-direction: column; gap: 2px; }
.gg-diary-entry { padding: 14px 0; border-bottom: 1px solid var(--gg-ui-divider); }
.gg-diary-entry time { font-size: 11px; letter-spacing: .12em; color: var(--gg-ui-muted); }
.gg-diary-entry p { margin: 8px 0 0; font-family: "Noto Serif SC", "Songti SC", serif; font-size: 14px; line-height: 1.95; color: var(--gg-ui-ink); }


.gg-chapters { display: flex; flex-direction: column; gap: 10px; }
.gg-chapter-row { padding: 14px 16px; border-radius: 12px; background: var(--gg-ui-card); border: 1px solid var(--gg-ui-line); }
.gg-chapter-row strong { font-family: "Noto Serif SC", serif; letter-spacing: .12em; font-size: 14px; color: var(--gg-ui-ink); }
.gg-chapter-row p { margin: 8px 0 0; font-size: 12.5px; line-height: 1.8; color: var(--gg-ui-muted); }


.gg-react {
  position: absolute; left: 50%; bottom: 220px; transform: translateX(-50%);
  max-width: 640px; padding: 12px 22px; border-radius: 12px;
  background: var(--gg-ui-surface); border: 1px solid var(--gg-ui-line);
  color: var(--gg-ui-ink); font-family: "Noto Serif SC", serif; font-size: 14px; line-height: 1.9;
  text-align: center; z-index: 7; animation: gg-toast-in .3s ease;
}


@media (max-height: 520px) {

  .gg-root { min-height: 0; height: 100dvh; }
  .gg-top { padding: 6px 10px; }
  .gg-chapter { font-size: 11px; letter-spacing: .1em; max-width: 40%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .gg-tools { gap: 5px; }
  .gg-tools .gg-chip:first-child { display: none; }
  .gg-tools .gg-chip { padding: 4px 8px; font-size: 10.5px; letter-spacing: .02em; }
  .gg-sprites { top: 1%; bottom: 30vh; }
  .gg-sprite { height: 82% !important; }
  .gg-sprite img { height: var(--gg-zoom, 320%) !important; }
  .gg-dialogue {
    width: calc(100% - 24px); bottom: 38px;
    padding: 12px 16px 14px; min-height: 0; max-height: 42vh;
    border-radius: 12px;
  }
  .gg-name {
  font-family: var(--gg-font-family, "Noto Serif SC", "Songti SC", serif); top: -11px; left: 14px; font-size: 11.5px; padding: 3px 11px 4px; border-radius: 9px 9px 9px 3px; }
  .gg-text { font-size: 14px; line-height: 1.7; }
  .gg-next { right: 14px; bottom: 10px; }
  .gg-quickbar {
    bottom: 4px; width: calc(100% - 16px);
    padding: 3px 8px; border-radius: 10px;
  }
  .gg-qbtn { padding: 7px 8px; font-size: 10.5px; }
  .gg-qbtn-icon { font-size: 13px; }
  .gg-choices { top: 45%; width: min(520px, 68%); gap: 8px; }
  .gg-choice { padding: 10px 14px; font-size: 14px; }
  .gg-choice-hint { font-size: 11px; margin-top: 3px; }
  .gg-saves { grid-template-columns: repeat(4, 1fr); gap: 8px; }
  .gg-overlay { padding: 8px; }
  .gg-panel { height: auto; max-height: 94dvh; border-radius: 14px; }
  .gg-log-row { grid-template-columns: 44px minmax(0, 1fr) auto; gap: 10px; padding: 8px 10px; }
  .gg-log-avatar { width: 44px; height: 44px; border-radius: 10px; }
  .gg-log-body { font-size: 13px; }
  .gg-log-name { font-size: 11.5px; }
  .gg-log-foot { padding: 8px 16px 12px; }
  .gg-panel-head { padding: 10px 16px; }
  .gg-panel-head h2 { font-size: 15px; }
  .gg-panel-body { padding: 12px 16px 16px; }
  .gg-menu-rail { width: 46%; padding: 0 18px; }
  .gg-menu-kicker { margin-bottom: 8px; font-size: 10px; letter-spacing: .3em; }
  .gg-menu-btn { padding: 6px 2px; font-size: 13px; }
  .gg-menu-btn small { display: none; }
  .gg-panel-settings { height: calc(100dvh - 16px); max-height: calc(100dvh - 16px); }
  .gg-panel { max-height: calc(100dvh - 16px); }
  .gg-settings { flex-direction: column; min-height: 0; }
  .gg-settings-nav { width: 100%; max-height: none; flex-direction: row; overflow-x: auto; gap: 4px; padding-bottom: 4px; }
  .gg-panel-settings .gg-settings-body { max-height: none; }
  .gg-menu-title { font-size: 32px; }
  .gg-menu-title-box { right: 24px; bottom: 20px; }
  .gg-menu-sub { display: none; }
  .gg-settings-nav { max-height: 34px; }
  .gg-chapter-card strong { font-size: 20px; }
  .gg-toast { top: 40px; }
  .gg-react { bottom: 40vh; }
}


@media (pointer: coarse) {
  .gg-root { touch-action: manipulation; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
  .gg-quick-actions, .gg-settings-nav, .gg-diary-list { overscroll-behavior-x: contain; }
  .gg-choice, .gg-qbtn, .gg-btn, .gg-tab, .gg-nav-item, .gg-close, .gg-switch { min-height: 40px; }
  .gg-dialogue, .gg-quickbar, .gg-choice, .gg-panel { backdrop-filter: none; }
  .gg-quickbar { background: var(--gg-ui-surface); }
  .gg-choice { background: var(--gg-ui-surface); }
  .gg-choice:hover { transform: none; }
  .gg-qbtn:hover { background: var(--gg-ui-surface); color: var(--gg-ui-ink); }
  .gg-chip:hover { background: var(--gg-ui-hover); color: var(--gg-ui-ink); }
}

@media (max-width: 760px) {
  .gg-saves { grid-template-columns: repeat(2, 1fr); }
  .gg-settings { flex-direction: column; }
  .gg-settings-nav { width: 100%; flex-direction: row; overflow-x: auto; }
  .gg-diary { grid-template-columns: 1fr; }
  .gg-quickbar { right: 10px; bottom: 14px; }
  .gg-dialogue { width: 94%; padding: 22px 20px 26px; }
  .gg-text { font-size: 15.5px; }
}

.gg-favs { display: flex; flex-direction: column; gap: 10px; }
.gg-fav {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 12px 16px; border-radius: 12px; border: 1px solid var(--gg-ui-line);
  background: var(--gg-ui-card); cursor: pointer;
}
.gg-fav:hover { border-color: var(--gg-ui-accent); background: var(--gg-ui-hover); }
.gg-fav b { font-weight: 600; color: var(--gg-ui-accent); font-size: 13px; letter-spacing: .08em; }
.gg-fav p { margin: 6px 0 0; font-family: "Noto Serif SC", serif; font-size: 13px; color: var(--gg-ui-ink); }
.gg-fav button { border: 0; background: transparent; color: var(--gg-ui-danger); font-size: 11.5px; cursor: pointer; }
.gg-fav-empty { padding: 40px 0; text-align: center; color: var(--gg-ui-muted); font-size: 13px; letter-spacing: .08em; }
.gg-vignette { display: none !important; }
.gg-grain { opacity: .02; }
.gg-bg::after {
  background: radial-gradient(60% 45% at 72% 18%, rgba(255,255,255,.28), transparent 70%);
}
.gg-bg-img { filter: brightness(1.16) saturate(1.05); }
.gg-bg-anim { animation: none; }
.gg-textsettings { display: grid; grid-template-columns: minmax(240px, 340px) minmax(220px, 1fr); gap: 14px 22px; align-items: start; }
.gg-colortargets { grid-column: 1 / -1; display: flex; gap: 8px; flex-wrap: wrap; }
.gg-picker-col { grid-column: 1; }
.gg-preview-col { grid-column: 2; }
.gg-controls { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 10px; }
.gg-preview-col .gg-text-preview { margin: 0; }
.gg-preview-col .gg-text-preview-box { padding: 18px 16px 14px; }
.gg-preview-col .gg-text-preview-line { font-size: 15px; }
.gg-text-preview-target { position: absolute; top: 10px; right: 16px; font-size: 11px; letter-spacing: .08em; opacity: .75; }
.gg-picker { display: flex; flex-direction: column; gap: 10px; width: min(100%, 340px); margin: 0 auto; }
.gg-sv {
  position: relative; width: 100%; height: 170px; border-radius: 10px; cursor: crosshair; touch-action: none;
  border: 1px solid rgba(0,0,0,.12);
  background: linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(var(--gg-hue, 0), 100%, 50%));
}
.gg-sv-mark {
  position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%;
  border: 2px solid #fff; box-shadow: 0 0 0 1px rgba(0,0,0,.45); pointer-events: none;
}
.gg-hue {
  width: 100%; height: 18px; border-radius: 9px; appearance: none; cursor: pointer;
  background: linear-gradient(90deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00);
}
.gg-hue::-webkit-slider-thumb {
  appearance: none; width: 18px; height: 18px; border-radius: 50%;
  background: #fff; border: 2px solid rgba(0,0,0,.35);
}
.gg-wheel-hex { text-align: center; font-size: 12px; color: var(--gg-ui-muted); letter-spacing: .12em; }
.gg-slider-row { display: flex; align-items: center; gap: 10px; }
.gg-slider-label { width: 88px; font-size: 12px; color: var(--gg-ui-muted); letter-spacing: .04em; }
.gg-slider-row input[type=range] { flex: 1; accent-color: var(--gg-ui-accent); }
.gg-font-row { display: flex; align-items: center; gap: 10px; }
.gg-panel-settings { height: min(760px, 92%); }


.gg-panel-settings .gg-panel-body { flex: 1; min-height: 0; overflow: hidden; }
.gg-panel-settings .gg-settings { flex: 1; min-height: 0; height: 100%; }
.gg-panel-settings .gg-settings-body { flex: 1; min-height: 0; overflow: auto; max-height: none; }
.gg-project-block { margin-top: 18px; padding-top: 6px; }
.gg-project-row { display: flex; gap: 10px; align-items: center; margin-top: 8px; }
.gg-confirm-mask {
  position: absolute; inset: 0; z-index: 90; border-radius: 18px;
  background: var(--gg-ui-shade); display: flex; align-items: center; justify-content: center;
}
.gg-confirm-card {
  width: min(380px, 86%); padding: 20px 22px; border-radius: 14px;
  background: var(--gg-ui-surface); border: 1px solid var(--gg-ui-line);
  box-shadow: 0 24px 60px var(--gg-ui-shade);
}
.gg-confirm-title { font-size: 16px; letter-spacing: .1em; color: var(--gg-ui-ink); }
.gg-confirm-text { margin-top: 8px; font-size: 12.5px; line-height: 1.7; color: var(--gg-ui-muted); }
.gg-confirm-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 16px; }


.gg-root {
  --gg-ui-canvas: #f2eee5;
  --gg-ui-surface: #fffcf6;
  --gg-ui-card: #f7f2e8;
  --gg-ui-control: #f0e9db;
  --gg-ui-hover: #fbebd0;
  --gg-ui-selected: #f5dfb6;
  --gg-ui-ink: #242a32;
  --gg-ui-muted: #525a64;
  --gg-ui-line: #8b7c68;
  --gg-ui-divider: #d8cfbf;
  --gg-ui-accent: #805316;
  --gg-ui-danger: #912e28;
  --gg-ui-danger-bg: #fae5df;
  --gg-ui-success: #245b49;
  --gg-ui-shade: rgba(62,49,34,.22);
  --gg-control-gap: 4px;
}
.gg-panel { background:var(--gg-ui-surface); color:var(--gg-ui-ink); border:1px solid var(--gg-ui-line); border-radius:10px; font-size:calc(14px * var(--gg-font-scale,1)); }
.gg-panel :is(button,input,select,textarea) { font:inherit; }
.gg-panel .gg-panel-head { background:var(--gg-ui-card); border-color:var(--gg-ui-line); }
.gg-panel :is(.gg-panel-head h2,.gg-slider-val,.gg-font-scale-value) { color:var(--gg-ui-ink); }
.gg-panel :is(.gg-btn,.gg-tab,.gg-nav-item,.gg-seg-btn,.gg-close,.gg-log-btn) { min-height:44px; border-radius:8px; color:var(--gg-ui-ink); background:var(--gg-ui-control); border:1px solid var(--gg-ui-line); }
.gg-panel :is(.gg-btn-primary,.gg-tab-on,.gg-nav-on,.gg-seg-on) { background:var(--gg-ui-selected); border-color:var(--gg-ui-accent); color:var(--gg-ui-accent); }
.gg-panel :is(.gg-group-title,.gg-group-sub,.gg-field-label,.gg-slider-label,.gg-confirm-title,.gg-log-body,.gg-slot-title) { color:var(--gg-ui-ink); }
.gg-panel :is(.gg-group-hint,.gg-field-hint,.gg-confirm-text,.gg-slot-meta,.gg-wheel-hex,.gg-save-time) { color:var(--gg-ui-muted); }
.gg-panel :is(input:not([type=range]):not([type=checkbox]):not([type=color]),select,textarea) { background:var(--gg-ui-card); color:var(--gg-ui-ink); border:1px solid var(--gg-ui-line); padding:9px 12px; border-radius:8px; min-width:0; }
.gg-panel :is(.gg-btn-danger,.gg-btn-danger:hover) { color:var(--gg-ui-danger); border-color:var(--gg-ui-danger); background:var(--gg-ui-danger-bg); }
.gg-panel :is(.gg-note,.gg-empty,.gg-slot,.gg-log-row,.gg-diary-entry,.gg-log-foot) { background:var(--gg-ui-card); color:var(--gg-ui-ink); border-color:var(--gg-ui-line); }
.gg-panel :is(.gg-slot,.gg-log-row):hover { background:var(--gg-ui-hover); border-color:var(--gg-ui-accent); }
.gg-panel .gg-confirm-card { background:var(--gg-ui-surface); color:var(--gg-ui-ink); border:1px solid var(--gg-ui-line); }
.gg-root :is(.gg-panel,.gg-dialogue,.gg-choices) :is(button,input,select,textarea,[tabindex]):focus-visible { outline:2px solid var(--gg-ui-accent); outline-offset:3px; }
.gg-panel button:disabled { opacity:.5; cursor:not-allowed; }
.gg-panel button:not(:disabled):hover { border-color:var(--gg-ui-accent); }
.gg-panel :is(.gg-btn,.gg-tab,.gg-nav-item,.gg-seg-btn,.gg-close,.gg-log-btn):not(:disabled,.gg-btn-danger):hover { background:var(--gg-ui-hover); }
.gg-panel .gg-log-btn-on { background:var(--gg-ui-selected); border-color:var(--gg-ui-accent); color:var(--gg-ui-accent); }
.gg-input::placeholder { color:var(--gg-ui-muted); }
.gg-panel input[type=range] { accent-color:var(--gg-ui-accent); min-height:36px; }
.gg-save-tools,.gg-save-footer,.gg-save-rename { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.gg-save-tools { margin-bottom:16px; }
.gg-panel :is(h3,.gg-page-number,.gg-save-dialogue,.gg-probe-status,.gg-log-count) { color:var(--gg-ui-ink); }
.gg-page-number { font-variant-numeric:tabular-nums; min-width:100px; text-align:center; }
.gg-save-layout { display:grid; grid-template-columns:minmax(230px,.85fr) minmax(0,1.3fr); gap:24px; margin-bottom:16px; }
.gg-slot-list { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; align-content:start; }
.gg-slot-card { display:flex; flex-direction:column; gap:6px; min-width:0; min-height:100px; padding:12px; text-align:left; background:var(--gg-ui-card); color:var(--gg-ui-ink); border:1px solid var(--gg-ui-line); border-radius:8px; cursor:pointer; }
.gg-slot-card span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; }
.gg-slot-card small { color:var(--gg-ui-muted); font-size:.82em; }
.gg-slot-selected { border-color:var(--gg-ui-accent); box-shadow:inset 3px 0 var(--gg-ui-accent); background:var(--gg-ui-selected); }
.gg-save-preview { min-width:0; }
.gg-save-image { width:100%; aspect-ratio:16/9; max-height:280px; display:grid; place-items:center; overflow:hidden; background:var(--gg-ui-card); border-radius:8px; border:1px solid var(--gg-ui-line); color:var(--gg-ui-muted); }
.gg-save-image img { width:100%; height:100%; object-fit:contain; }
.gg-save-dialogue { line-height:1.8; max-height:7em; overflow:auto; overflow-wrap:anywhere; user-select:text; }
.gg-save-footer { border-top:1px solid var(--gg-ui-line); padding:16px 24px; }
.gg-save-rename input { flex:1; }
.gg-log-list { max-height:54vh; overflow-y:scroll; scrollbar-width:auto; scrollbar-color:var(--gg-ui-line) var(--gg-ui-card); scrollbar-gutter:stable; }
.gg-log-list::-webkit-scrollbar { width:14px; }
.gg-log-list::-webkit-scrollbar-thumb { background:var(--gg-ui-line); border:3px solid var(--gg-ui-card); border-radius:8px; }
.gg-log-choice { border-left:3px solid var(--gg-ui-accent); }
.gg-dialogue .gg-quickbar { position:relative !important; max-width:100%; }
.gg-quick-actions {
  display:flex; align-items:center; gap:var(--gg-control-gap); min-width:0;
  transform:translateX(max(0px, calc((100cqw - 100%) / 2)));
}
.gg-quick-actions::-webkit-scrollbar { display:none; }
.gg-quick-actions > * { flex:none; }
.gg-dialogue .gg-text { font-size:calc(clamp(16px, 1.5vw, 23px) * var(--gg-font-scale,1)); }
.gg-dialogue .gg-name { font-size:calc(17px * var(--gg-font-scale,1)); }
.gg-qbtn { min-height:36px; font-size:calc(12px * var(--gg-font-scale,1)); }
.gg-quick-help { position:absolute; right:calc(100% + var(--gg-control-gap) * 5); white-space:nowrap; padding:8px 12px; border:1px solid var(--gg-ui-line); border-radius:8px; background:var(--gg-ui-surface); color:var(--gg-ui-ink); font-size:12px; pointer-events:none; }
.gg-settings-version { align-self:flex-end; margin:0 24px 12px; color:var(--gg-ui-muted); font-size:12px; }
.gg-probe-status { padding:12px; border:1px solid var(--gg-ui-line); border-radius:8px; line-height:1.8; overflow-wrap:anywhere; }
.gg-media-probes { margin-top:20px; padding-top:16px; border-top:1px solid var(--gg-ui-line); display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
.gg-font-scale-value { min-width:48px; }
@media(max-width:900px) {
 .gg-save-layout { grid-template-columns:1fr; gap:16px; }
 .gg-slot-list { grid-template-columns:repeat(4,minmax(0,1fr)); }
 .gg-slot-card { min-height:80px; padding:8px; }
 .gg-save-image { max-height:180px; }
 .gg-quick-actions { overflow-x:auto; scrollbar-width:none; }
 .gg-quick-help { right:auto; left:0; bottom:calc(100% + 8px); }
}
@container (max-width:820px) {
 .gg-quick-actions { overflow-x:auto; scrollbar-width:none; }
 .gg-quick-help { right:auto; left:0; bottom:calc(100% + 8px); }
 .gg-dialogue .gg-quick-actions .gg-qbtn:focus-visible { outline-offset:-2px; }
}
@media(max-height:520px) {
 .gg-quick-actions { width:100%; transform:none; justify-content:safe flex-end; }
}
@media(max-width:520px) { .gg-slot-list { grid-template-columns:repeat(2,minmax(0,1fr)); } .gg-save-footer { padding:12px; } }
@media(prefers-reduced-motion:reduce) { .gg-root :is(.gg-panel,.gg-dialogue,.gg-choice,.gg-qbtn,.gg-notice) { animation:none; transition:none; } }


.gg-entry-options { display:flex; flex-wrap:wrap; justify-content:center; gap:12px; margin:22px 0; }
.gg-entry-options .gg-btn { min-width:min(260px,100%); }
.gg-surface-chooser,.gg-window-locked { position:absolute; inset:0; z-index:100; display:grid; place-items:center; padding:20px; background:#f2eee5db; backdrop-filter:blur(7px); }
.gg-surface-chooser .gg-panel,.gg-window-locked .gg-panel { width:min(680px,96%); max-height:90%; overflow:auto; box-shadow:0 24px 80px var(--gg-ui-shade); }
.gg-surface-chooser .gg-panel-body { text-align:center; line-height:1.8; }
.gg-window-locked .gg-panel { padding:28px; text-align:center; }
.gg-window-locked p { color:var(--gg-ui-muted); }
`



const FRAME_CACHE = new Map()
const FRAME_PENDING = new Map()

function spriteKeyOf(url) {
  const m = /\/standing\/([^/]+)\/([^/.]+)\.[a-z0-9]+(?:[?#].*)?$/i.exec(String(url || ''))
  return m ? `${m[1]}/${m[2]}` : null
}

async function analyzeSpriteImage(url) {
  if (!url) return null
  if (FRAME_CACHE.has(url)) return FRAME_CACHE.get(url)
  if (FRAME_PENDING.has(url)) return FRAME_PENDING.get(url)

  const job = (async () => {
    try {
      const img = new Image()
      img.decoding = 'async'
      const loaded = new Promise((resolve, reject) => {
        img.onload = resolve
        img.onerror = () => reject(new Error('image load failed'))
      })
      img.src = url
      await loaded
      if (typeof img.decode === 'function') {
        try { await img.decode() } catch {   }
      }
      const W = 160
      const H = Math.max(8, Math.round((W * (img.naturalHeight || 1)) / Math.max(1, img.naturalWidth || 1)))
      const canvas = document.createElement('canvas')
      canvas.width = W
      canvas.height = H
      const g = canvas.getContext('2d', { willReadFrequently: true })
      if (!g) return null
      g.drawImage(img, 0, 0, W, H)
      let data
      try { data = g.getImageData(0, 0, W, H).data } catch { return null }

      const alpha = { top: H, bottom: -1, left: W, right: -1, count: 0 }
      for (let y = 0; y < H; y += 1) {
        for (let x = 0; x < W; x += 1) {
          const a = data[(y * W + x) * 4 + 3]
          if (a > 20) {
            if (y < alpha.top) alpha.top = y
            if (y > alpha.bottom) alpha.bottom = y
            if (x < alpha.left) alpha.left = x
            if (x > alpha.right) alpha.right = x
            alpha.count += 1
          }
        }
      }

      let box = alpha
      const transparent = alpha.count > 0 && alpha.count < W * H * 0.9
      if (!transparent) {
        const corners = [[0, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1]]
        let br = 0
        let bg = 0
        let bb = 0
        for (const [x, y] of corners) {
          const i = (y * W + x) * 4
          br += data[i]
          bg += data[i + 1]
          bb += data[i + 2]
        }
        br /= corners.length
        bg /= corners.length
        bb /= corners.length
        const diff = { top: H, bottom: -1, left: W, right: -1, count: 0 }
        for (let y = 0; y < H; y += 1) {
          for (let x = 0; x < W; x += 1) {
            const i = (y * W + x) * 4
            const d = Math.abs(data[i] - br) + Math.abs(data[i + 1] - bg) + Math.abs(data[i + 2] - bb)
            if (d > 48) {
              if (y < diff.top) diff.top = y
              if (y > diff.bottom) diff.bottom = y
              if (x < diff.left) diff.left = x
              if (x > diff.right) diff.right = x
              diff.count += 1
            }
          }
        }
        box = diff
      }

      if (box.bottom <= box.top || box.count < 20) return null
      const contentTop = box.top / H
      const contentH = (box.bottom - box.top + 1) / H
      if (contentH < 0.15 || contentH > 1.2) return null

      const headroom = 0.04
      const chest = contentTop + contentH * 0.32
      const visible = Math.max(0.16, Math.min(0.85, chest + headroom - contentTop))
      const zoom = Math.round(100 / visible)
      const clamped = Math.max(150, Math.min(520, zoom))
      FRAME_CACHE.set(url, clamped)
      return clamped
    } catch {
      return null
    } finally {
      FRAME_PENDING.delete(url)
    }
  })()

  FRAME_PENDING.set(url, job)
  return job
}


function Figure({ name }) {
  const hue = hashHue(name)
  const style = {
    '--gg-fig-a': `hsl(${hue} 42% 68%)`,
    '--gg-fig-b': `hsl(${(hue + 26) % 360} 38% 42%)`,
    '--gg-fig-hair': `hsl(${(hue + 300) % 360} 28% 24%)`,
  }
  return h(
    'div',
    { className: 'gg-figure', style },
    h('div', { className: 'gg-figure-body' },
      h('div', { className: 'gg-figure-hair' }),
      h('div', { className: 'gg-figure-head' },
        h('div', { className: 'gg-figure-face' },
          h('span', { className: 'gg-figure-eye' }),
          h('span', { className: 'gg-figure-eye' }),
        ),
      ),
    ),
  )
}

function Sprite({ name, url, active, index, total, zoom, shotScale = 1, onFrame }) {
  const xs = total === 1 ? [0.5] : total === 2 ? [0.28, 0.72] : [0.22, 0.5, 0.78]
  const heights = total === 1 ? '92%' : total === 2 ? '90%' : '86%'
  const [localZoom, setLocalZoom] = React.useState(zoom || null)

  React.useEffect(() => {
    setLocalZoom(zoom || null)
  }, [zoom])

  React.useEffect(() => {
    if (!url || zoom || !onFrame) return undefined
    const key = spriteKeyOf(url)
    if (!key) return undefined
    let alive = true
    analyzeSpriteImage(url).then((measured) => {
      if (!alive || !measured) return
      setLocalZoom(measured)
      onFrame(key, measured)
    }).catch(() => {})
    return () => { alive = false }
  }, [url, zoom, onFrame])

  const style = {
    position: 'absolute',
    left: `${(xs[Math.min(index, xs.length - 1)] ?? 0.5) * 100}%`,
    height: heights,
    transform: 'translateX(-50%)',
  }
  style['--gg-zoom'] = `${Math.round((localZoom ?? 285) * shotScale)}%`

  return h(
    'div',
    {
      className: cx('gg-sprite', active && 'gg-sprite-active', total > 1 && 'gg-sprite-multi'),
      style,
      'aria-hidden': true,
    },
    url ? h('img', { src: url, alt: name }) : h(Figure, { name }),
    h('span', { className: 'gg-sprite-name' }, name),
  )
}

function Stage({ record, uiHidden, framing, doctorOn, onFrame }) {
  const scene = record?.scene ?? 'day_classroom'
  const tone = timeTone(scene)
  const bgUrl = record?.sceneUrl
  const standings = record?.standings && typeof record.standings === 'object' ? record.standings : {}
  const urls = record?.standingUrl && typeof record.standingUrl === 'object' ? record.standingUrl : {}
  const names = Object.keys(standings)
  const speakers = record?.is_speech && record?.character ? String(record.character).split('&') : []
  const shot = String(record?.shot ?? 'medium')
  const shotScale = shot === 'wide' ? 0.86 : shot === 'close' ? 1.16 : 1
  const entries = names.length
    ? names.map((name, i) => {
      const url = urls[name] ?? null
      const key = spriteKeyOf(url)
      return {
        name,
        url,
        zoom: key ? framing?.[key] ?? null : null,
        shotScale,
        active: speakers.length ? speakers.includes(name) : false,
        index: i,
      }
    })
    : []
  if (!entries.length && record?.standing !== null && record?.standing !== undefined && record?.character) {
    const url = typeof record.standingUrl === 'string' ? record.standingUrl : null
    const key = spriteKeyOf(url)
    entries.push({
      name: record.character,
      url,
      zoom: key ? framing?.[key] ?? null : null,
      shotScale,
      active: Boolean(record.is_speech),
      index: 0,
    })
  }

  return h(
    'div',
    { className: 'gg-stage' },
    h(
      'div',
      { className: cx('gg-bg', bgUrl ? null : `gg-bg-${tone}`, 'gg-bg-anim'), key: scene },
      bgUrl ? h('img', { className: 'gg-bg-img', src: bgUrl, alt: sceneLabel(scene), style: { objectFit: liveGet('GALGAME_ASPECT') === '4:3' ? 'contain' : 'cover' } }) : null,
    ),
    h('div', { className: 'gg-grain' }),
    uiHidden ? null : h(
      'div',
      { className: cx('gg-sprites', `gg-sprites-${Math.max(1, entries.length)}`) },
      entries.map((e, i) => h(Sprite, {
        key: e.name + i,
        name: e.name,
        url: e.url,
        zoom: e.zoom,
        shotScale: e.shotScale,
        active: e.active,
        index: e.index,
        total: entries.length,
        onFrame: doctorOn ? onFrame : undefined,
      })),
    ),
    h('div', { className: 'gg-vignette' }),
  )
}



function Dialogue({ record, shown, typing, onAdvance, bar }) {
  const isNarration = !record?.is_speech || record?.character === '旁白'
  const name = isNarration ? '' : record?.character
  const text = record?.text ?? ''
  const visible = typing ? text.slice(0, shown) : text
  return h(
    'div',
    { className: cx('gg-dialogue', isNarration && 'gg-dialogue-narration', !isNarration && record?.viewpoint_changed === true && 'gg-dialogue-viewpoint'), onClick: onAdvance, role: 'button', tabIndex: 0, 'aria-label': '推进剧情' },
    name ? h('div', { className: 'gg-name' }, name) : null,
    h(
      'div',
      { className: cx('gg-text', isNarration && 'gg-text-narration', record && (record._readAtEntry ?? LIVE.read.has(historyKey(record))) && 'gg-read') },
      visible,
      typing ? h('span', { className: 'gg-carets', style: { opacity: 0.55 } }, '▍') : null,
    ),
    typing ? null : h('div', { className: 'gg-next' }),
    bar ? h('div', { className: 'gg-dialogue-bar' }, bar) : null,
  )
}

function Choices({ choices, record, onChoose, disabled }) {
  if (!choices?.length) return null
  return h(
    'div',
    { className: 'gg-choices' },
    choices.map((choice, index) => h(
      'button',
      {
        key: index,
        className: cx('gg-choice', (record?.lastChosen === index || LIVE.read.has(record?.choiceReadKeys?.[index])) && 'gg-choice-read'),
        disabled,
        onClick: (event) => {
          event.stopPropagation()
          onChoose(index)
        },
      },
      h('span', { className: 'gg-choice-label' }, `${index + 1}. ${choice.label}`),
      choice.hint ? h('span', { className: 'gg-choice-hint' }, choice.hint) : null,
    )),
  )
}

function TopBar({ chapter, mode, model, onSettings, onHide, onFullscreen, mock }) {
  return h(
    'div',
    { className: 'gg-top' },
    h(
      'div',
      { className: 'gg-tools' },
      h('span', { className: 'gg-chip', title: mock ? '当前为离线占位模式' : '当前生成模型' },
        h('span', { className: cx('gg-chip-dot', mock && 'gg-chip-dot-mock') }),
        mock ? '离线占位' : (model || mode),
      ),
      h('button', { className: 'gg-chip', onClick: onFullscreen, title: '全屏' }, '⛶'),
    ),
  )
}

function QuickIcon({ id }) {
  const paths = {
    lastChoice: ['M5 5v14', 'M18 5L8 12l10 7Z'],
    rewindMany: ['M11 5L2 12l9 7Z', 'M22 5l-9 7 9 7Z'],
    back: ['M17 5L7 12l10 7Z'],
    history: ['M5 6h14M5 12h14M5 18h14'],
    auto: ['M8 4l12 8-12 8Z'],
    skip: ['M2 5l9 7-9 7Z', 'M13 5l9 7-9 7Z'],
    replay: ['M3 9h4l5-4v14l-5-4H3Z', 'M16 8q5 4 0 8M19 4q8 8 0 16'],
    fav: ['M12 20S2 14 2 7a5 5 0 0 1 10-1A5 5 0 0 1 22 7c0 7-10 13-10 13Z'],
    fullscreen: ['M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6'],
    hide: ['M2 12q10-14 20 0-10 14-20 0Z', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8'],
  }
  return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    (paths[id] || paths.history).map((d, i) => h('path', { key: i, d })))
}

function QuickBar({ actions, state }) {
  const [tip, setTip] = React.useState('')
  const help = item => ({ onMouseEnter: () => setTip(item.tip), onMouseLeave: () => setTip(''), onFocus: () => setTip(item.tip), onBlur: () => setTip('') })
  const textItems = [
    { id: 'save', label: 'SAVE', tip: '保存' },
    { id: 'load', label: 'LOAD', tip: '读取' },
    { id: 'quickSave', label: 'Q.SAVE', tip: '快速保存' },
    { id: 'quickLoad', label: 'Q.LOAD', tip: '快速读取' },
    { id: 'settings', label: 'SETTING', tip: '设置' },
  ]
  const iconItems = [
    { id: 'lastChoice', glyph: '⏮', tip: '回到上一个选择' },
    { id: 'rewindMany', glyph: '⏪', tip: '快退' },
    { id: 'back', glyph: '◀', tip: '上一句' },
    { id: 'history', glyph: '☰', tip: '历史记录' },
    { id: 'auto', glyph: '⏵', tip: '自动播放', on: state.auto },
    { id: 'skip', glyph: '⏩', tip: '快进', on: state.skip },
    { id: 'replay', glyph: '🔊', tip: '重放当前语音' },
    { id: 'fav', glyph: '♥', tip: '语音收藏', on: state.faved },
    { id: 'fullscreen', glyph: '⛶', tip: '全屏' },
    { id: 'hide', glyph: '👁', tip: '隐藏页面' },
  ]
  return h(
    'div',
    { className: 'gg-quickbar', onClick: (event) => event.stopPropagation() },
    tip ? h('span', { className: 'gg-quick-help', role: 'tooltip' }, tip) : null,
    h('div', { className: 'gg-quick-actions' },
      textItems.map((item) => h(
        'button',
        { key: item.id, ...help(item), className: 'gg-qbtn', 'aria-label': item.tip, onClick: () => actions[item.id]?.() },
        item.label,
      )),
      h('span', { className: 'gg-qsep' }),
      iconItems.map((item) => h(
        'button',
        {
          key: item.id, ...help(item),
          className: cx('gg-qbtn', 'gg-qbtn-icon', item.on && 'gg-qbtn-on'),
          'aria-label': item.tip,
          onClick: () => actions[item.id]?.(),
        },
        h(QuickIcon, { id: item.id }),
      ))),
  )
}



function SurfaceChooser({ busy, onStay, onOther, onClose }) {
  return h('div', { className: 'gg-overlay gg-surface-chooser', role: 'dialog', 'aria-modal': true, 'aria-label': '选择游玩入口' },
    h('div', { className: 'gg-panel' },
      h('div', { className: 'gg-panel-head' }, h('h2', null, '选择游玩入口')),
      h('div', { className: 'gg-panel-body' },
        h('p', null, '两个入口共用游戏进度和设置，同时只允许一个窗口操作。'),
        h('div', { className: 'gg-entry-options' },
          h('button', { className: 'gg-btn gg-btn-primary', disabled: busy, onClick: onStay }, browser ? '在独立网页游玩' : '在 DSH 内游玩'),
          h('button', { className: 'gg-btn', disabled: busy, onClick: onOther }, browser ? '返回 DSH 面板游玩' : '打开独立网页')),
        onClose ? h('button', { className: 'gg-btn', disabled: busy, onClick: onClose }, '返回') : null)))
}

function WindowLocked({ message, onRetry }) {
  return h('div',{className:'gg-window-locked',role:'alertdialog','aria-modal':true},
    h('div',{className:'gg-panel'},h('h2',null,'当前窗口只读'),h('p',null,message||'另一个游玩窗口正在控制这份进度。'),
      h('div',{className:'gg-entry-options'},h('button',{className:'gg-btn gg-btn-primary',onClick:onRetry},'重新选择入口'))))
}

function MainMenu({ project, hasSave, mode, model, onNew, onContinue, onLoad, onSettings, onAbout, busy, onReselect }) {
  return h(
    'div',
    { className: 'gg-menu' },
    h(
      'div',
      { className: 'gg-menu-rail' },
      h(
        'div',
        { className: 'gg-menu-list' },
        h('button', { className: 'gg-menu-btn', onClick: onNew, disabled: busy }, '开始游戏'),
        h('button', { className: 'gg-menu-btn', onClick: onContinue, disabled: !hasSave || busy }, '继续游戏'),
        h('button', { className: 'gg-menu-btn', onClick: onLoad, disabled: busy }, '读取存档'),
        h('button', { className: 'gg-menu-btn', onClick: onSettings, disabled: busy }, '设置'),
        h('button', { className: 'gg-menu-btn', onClick: onAbout }, '关于'),
        h('button', { className: 'gg-menu-btn', onClick: onReselect, disabled: busy }, '重新选择入口'),
      ),
    ),
  )
}


/* ---------- save / load (4 x 2 grid with screenshots) ---------- */

function slotBadge(slot) {
  if (slot === 'auto') return '自动'
  if (slot === 'quick') return '快速'
  return `槽位 ${slot}`
}

function SaveSlots({ saves, selected, onSelect, busy }) {
  return h('div', { className: 'gg-slot-list', role: 'group', 'aria-label': '本页手动存档' }, saves.map(slot => h('button', {
    key: slot.slot, className: cx('gg-slot-card', selected === slot.slot && 'gg-slot-selected'),
    disabled: busy, 'aria-pressed': selected === slot.slot, onClick: () => onSelect(slot.slot),
  }, h('strong', null, slot.label), h('span', null, slot.name || slot.chapter || (slot.hasFiles ? '存档不可读取' : '空槽位')),
  h('small', null, slot.exists ? fmtTime(slot.time) : '选择此槽位'))))
}

function ConfirmAction({ title, detail, onCancel, onConfirm, busy }) {
  return h('div', { className: 'gg-confirm-mask', onClick: e => { e.stopPropagation(); if (!busy) onCancel() } },
    h('div', { className: 'gg-confirm-card', role: 'alertdialog', 'aria-modal': true, 'aria-label': title, onClick: e => e.stopPropagation() },
      h('h3', null, title), h('p', null, detail), h('div', { className: 'gg-confirm-actions' },
        h('button', { className: 'gg-btn', autoFocus: true, disabled: busy, onClick: onCancel }, '取消'),
        h('button', { className: 'gg-btn gg-btn-danger', disabled: busy, onClick: onConfirm }, '确定'))))
}

function SaveOverlay({ saves, mode, onPick, onSave, onLoad, onManage, onClose, onSwitch, onFavorites, onHome, inGame, busy }) {
  const [page, setPage] = React.useState(1)
  const [selected, setSelected] = React.useState('1')
  const [view, setView] = React.useState('manual')
  const [source, setSource] = React.useState(null)
  const [name, setName] = React.useState('')
  const [intent, setIntent] = React.useState(null)
  const [pending, setPending] = React.useState(false)
  const pendingRef = React.useRef(false)
  const locked = busy || pending
  const slot = saves.find(s => s.slot === (view === 'auto' && mode === 'load' ? 'auto' : selected)) || { slot: selected, label: slotLabelClient(selected) }
  React.useEffect(() => setName(slot.name || ''), [slot.slot, slot.name])
  const manual = Array.from({ length: 8 }, (_, i) => {
    const id = String((page - 1) * 8 + i + 1)
    return saves.find(s => s.slot === id) || { slot: id, label: slotLabelClient(id) }
  })
  const run = async action => {
    if (locked || pendingRef.current) return false
    pendingRef.current = true; setPending(true)
    try { const ok = await action(); if (ok === false) return false; setIntent(null); return true }
    catch (error) { logClientError(error, 'save-slot'); return false }
    finally { pendingRef.current = false; setPending(false) }
  }
  const move = next => { setPage(next); setSelected(String((next - 1) * 8 + 1)); setView('manual') }
  const save = () => {
    if (!inGame || view !== 'manual') return
    const action = () => (onSave || onPick)(slot)
    if (slot.exists || slot.hasFiles) setIntent({ title: '替换这个存档？', detail: `${slot.label} 将保存当前游戏进度，原内容会被覆盖。`, action })
    else run(action)
  }
  const copy = () => {
    if (!source) { setSource({ slot: slot.slot, label: slot.label }); return }
    const action = async () => { const result = await onManage({ action: 'copy', source: source.slot, slot: slot.slot }); if (result !== false) setSource(null); return result }
    if (slot.exists || slot.hasFiles) setIntent({ title: '复制并覆盖？', detail: `将 ${source.label} 复制到 ${slot.label}，目标原内容会被覆盖。`, action })
    else run(action)
  }
  return h('div', { className: 'gg-overlay', onClick: () => { if (!locked) onClose() } },
    h('div', { className: 'gg-panel gg-panel-wide gg-save-panel', role: 'dialog', 'aria-modal': true, 'aria-label': '存读档', onClick: e => e.stopPropagation() },
      h('div', { className: 'gg-panel-head' }, h('h2', null, mode === 'save' ? '保存进度' : '读取进度'),
        h('div', { className: 'gg-panel-tabs' },
          h('button', { className: cx('gg-tab', mode === 'save' && 'gg-tab-on'), disabled: locked || !inGame, onClick: () => { setView('manual'); onSwitch('save') } }, '存档'),
          h('button', { className: cx('gg-tab', mode === 'load' && 'gg-tab-on'), disabled: locked, onClick: () => onSwitch('load') }, '读档'),
          h('button', { className: 'gg-close', disabled: locked, onClick: onClose, 'aria-label': '关闭存读档' }, '✕'))),
      h('div', { className: 'gg-panel-body' },
        h('div', { className: 'gg-save-tools' },
          h('button', { className: 'gg-btn', disabled: locked || page === 1, onClick: () => move(page - 1), 'aria-label': '上一页存档' }, '‹'),
          h('span', { className: 'gg-page-number', 'aria-live': 'polite' }, `${String(page).padStart(3, '0')} / 010`),
          h('button', { className: 'gg-btn', disabled: locked || page === 10, onClick: () => move(page + 1), 'aria-label': '下一页存档' }, '›'),
          h('button', { className: cx('gg-btn', view === 'manual' && 'gg-tab-on'), disabled: locked, onClick: () => setView('manual') }, '手动存档'),
          mode === 'load' ? h('button', { className: cx('gg-btn', view === 'auto' && 'gg-tab-on'), disabled: locked, onClick: () => setView('auto') }, '自动存档（只读）') : null),
        view === 'manual' ? h('div', { className: 'gg-save-tools' },
          h('button', { className: 'gg-btn', disabled: locked || (!source && !slot.exists) || source?.slot === slot.slot, onClick: copy }, source ? `复制到 ${slot.label}` : '复制存档'),
          source ? h('button', { className: 'gg-btn', disabled: locked, onClick: () => setSource(null) }, `取消复制 ${source.label}`) : null,
          h('button', { className: 'gg-btn', disabled: locked || !inGame, onClick: save }, slot.exists ? '替换存档' : '保存到此槽'),
          h('button', { className: 'gg-btn gg-btn-danger', disabled: locked || !(slot.exists || slot.hasFiles), onClick: () => setIntent({ title: '删除这个存档？', detail: `${slot.label} 的进度和截图将被删除。`, action: () => onManage({ action: 'delete', slot: slot.slot }) }) }, '删除存档')) : null,
        h('div', { className: 'gg-save-layout' },
          view === 'manual' ? h(SaveSlots, { saves: manual, selected, onSelect: setSelected, busy: locked }) : h('div', { className: 'gg-note' }, '自动存档由系统维护，只能读取。'),
          h('section', { className: 'gg-save-preview', 'aria-label': '所选存档预览' },
            h('div', { className: 'gg-save-image' }, slot.thumbUrl ? h('img', { src: slot.thumbUrl, alt: `${slot.label} 剧情截图` }) : h('span', null, slot.exists ? '此存档没有截图' : '空槽位')),
            h('h3', null, slot.label || slotBadge(slot.slot), ' · ', slot.name || slot.chapter || '未命名'),
            h('p', { className: 'gg-save-time' }, slot.exists ? `${fmtTime(slot.time)} · 第 ${slot.cursor} 拍` : '尚未保存'),
            h('p', { className: 'gg-save-dialogue' }, slot.text || '保存后会在这里显示这一拍的台词。'),
            view === 'manual' ? h('div', { className: 'gg-save-rename' }, h('input', { value: name, maxLength: 128, 'aria-label': '存档名称', disabled: locked || !slot.exists, onChange: e => setName([...e.target.value].slice(0, 64).join('')) }),
              h('button', { className: 'gg-btn', disabled: locked || !slot.exists, onClick: () => run(() => onManage({ action: 'rename', slot: slot.slot, name })) }, '命名')) : null)),
      ),
      h('div', { className: 'gg-save-footer' },
        h('button', { className: 'gg-btn gg-btn-primary', disabled: locked || !slot.exists, onClick: () => run(() => (onLoad || onPick)(slot)) }, '读取所选存档'),
        h('button', { className: 'gg-btn', disabled: locked, onClick: onFavorites }, '语音收藏夹'),
        inGame ? h('button', { className: 'gg-btn', disabled: locked, onClick: onClose }, '返回游戏') : null,
        h('button', { className: 'gg-btn', disabled: locked, onClick: onHome }, '返回主页')),
      intent ? h(ConfirmAction, { title: intent.title, detail: intent.detail, busy: locked, onCancel: () => setIntent(null), onConfirm: () => run(intent.action) }) : null))
}


function StartChoice({ onRegenerate, onRestart, onCancel, busy }) {
  return h(
    'div',
    { className: 'gg-overlay', onClick: onCancel },
    h(
      'div',
      { className: 'gg-panel', onClick: (e) => e.stopPropagation(), style: { width: 'min(860px, 100%)' } },
      h('div', { className: 'gg-panel-head' },
        h('h2', null, '开始游戏'),
        h('button', { className: 'gg-close', onClick: onCancel }, '✕'),
      ),
      h('div', { className: 'gg-panel-body' },
        h('div', { style: { fontSize: 12, color: 'var(--gg-ui-muted)', marginBottom: 16 } }, '选择这一局的起点。'),
        h('div', { style: { display: 'flex', gap: 16 } },
          h('button', {
            className: 'gg-slot',
            style: { flex: 1, padding: 22, cursor: 'pointer', textAlign: 'left' },
            disabled: busy,
            onClick: onRegenerate,
          },
          h('div', { style: { fontSize: 18, color: 'var(--gg-ui-danger)', letterSpacing: '.08em' } }, '重新生成'),
          h('div', { style: { marginTop: 8, fontSize: 12.5, lineHeight: 1.8, color: 'var(--gg-ui-ink)' } },
            '清空剧情历史与全部存档（含快速存档），从第一拍重新生成。'),
          h('div', { style: { marginTop: 10, fontSize: 11, color: 'var(--gg-ui-danger)' } }, '会删除存档'),
          ),
          h('button', {
            className: 'gg-slot',
            style: { flex: 1, padding: 22, cursor: 'pointer', textAlign: 'left' },
            disabled: busy,
            onClick: onRestart,
          },
          h('div', { style: { fontSize: 18, color: 'var(--gg-ui-accent)', letterSpacing: '.08em' } }, '重新开始'),
          h('div', { style: { marginTop: 8, fontSize: 12.5, lineHeight: 1.8, color: 'var(--gg-ui-ink)' } },
            '保留快速存档，把当前进度退回第一拍。'),
          h('div', { style: { marginTop: 10, fontSize: 11, color: 'var(--gg-ui-accent)' } }, '快速存档不变'),
          ),
        ),
        h('div', { style: { marginTop: 18, fontSize: 11.5, color: 'var(--gg-ui-muted)' } },
          '重新生成会同时删除自动存档和普通槽位，操作前会再确认一次。'),
      ),
    ),
  )
}


function historyKey(record) {
  const text = String(record?.text ?? '')
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return `${record?.turn}|${JSON.stringify(record?.path ?? [])}|${(h >>> 0).toString(36)}`
}

function avatarOf(record) {
  const urls = record?.standingUrl
  if (!urls) return null
  if (typeof urls === 'string') return urls
  return urls[record.character] ?? Object.values(urls).find(Boolean) ?? null
}

function HistoryRow({ record, favorited, playerName, playerSprite, onJump, onReplay, onFav }) {
  const isSpeech = Boolean(record.is_speech) && Boolean(record.character) && record.character !== '旁白'
  const isPlayer = Boolean(playerName) && record.character === playerName
  const avatar = avatarOf(record)
  const showAvatar = Boolean(avatar) && !(isPlayer && !playerSprite) && (isSpeech || isPlayer)
  const name = isSpeech || isPlayer ? record.character : ''
  const canReplay = Boolean(record.voiceUrl)
  return h(
    'div',
    { className: cx('gg-log-row', !isSpeech && 'gg-log-row-narration', record.kind === 'choice' && 'gg-log-choice') },
    showAvatar
      ? h('div', { className: 'gg-log-avatar' }, h('img', { src: avatar, alt: name }))
      : (isSpeech || isPlayer)
        ? h('div', { className: 'gg-log-avatar gg-log-avatar-text' }, (name || '？').slice(0, 1))
        : h('div', { className: 'gg-log-avatar gg-log-avatar-empty', 'aria-hidden': true }),
    h('div', { className: 'gg-log-main' },
      name ? h('div', { className: 'gg-log-name' }, name) : null,
      h('div', { className: 'gg-log-body' }, record.text),
    ),
    h('div', { className: 'gg-log-actions' },
      h('button', { className: 'gg-log-btn', title: '回到这一句', onClick: () => onJump(record) }, '↩'),
      h('button', {
        className: 'gg-log-btn',
        title: canReplay ? '重播语音' : '这句没有语音',
        disabled: !canReplay,
        onClick: () => { if (canReplay) onReplay(record) },
      }, '▶'),
      h('button', {
        className: cx('gg-log-btn', favorited && 'gg-log-btn-on'),
        title: favorited ? '取消收藏' : '收藏这一句',
        onClick: () => onFav(record),
      }, '♥'),
    ),
  )
}

function HistoryOverlay({ records, favorites, playerName, playerSprite, onJump, onReplay, onFav, onClose }) {
  const list = Array.isArray(records) ? records : []
  const favSet = favorites instanceof Set ? favorites : new Set()
  const listRef = React.useRef(null)
  React.useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [list.length])
  return h(
    'div',
    { className: 'gg-overlay', onClick: onClose },
    h(
      'div',
      { className: 'gg-panel gg-panel-wide', onClick: (e) => e.stopPropagation() },
      h('div', { className: 'gg-panel-head' },
        h('h2', null, '历史记录'),
        h('div', { className: 'gg-panel-tabs' },
          h('span', { className: 'gg-log-count' }, `${list.length} 句`),
          h('button', { className: 'gg-close', onClick: onClose }, '✕'),
        ),
      ),
      h('div', { className: 'gg-panel-body' },
        list.length
          ? h('div', { className: 'gg-log-list', ref: listRef }, list.map((record, i) => h(HistoryRow, {
            key: historyKey(record) + i,
            record,
            favorited: favSet.has(historyKey(record)),
            playerName,
            playerSprite,
            onJump,
            onReplay,
            onFav,
          })))
          : h('div', { className: 'gg-empty' }, '还没有对话记录。'),
      ),
      h('div', { className: 'gg-log-foot' },
        h('span', null, '点 ↩ 回到这一句；♥ 收藏；▶ 重播语音'),
        h('button', { className: 'gg-btn gg-btn-primary', onClick: onClose }, '返回游戏'),
      ),
    ),
  )
}


function DiaryOverlay({ list, entries, activeName, onSelect, onClose, chapters, tab, onTab }) {
  return h(
    'div',
    { className: 'gg-overlay', onClick: onClose },
    h(
      'div',
      { className: 'gg-panel gg-panel-wide', onClick: (e) => e.stopPropagation() },
      h('div', { className: 'gg-panel-head' },
        h('h2', null, tab === 'diary' ? '她的日记' : '章节'),
        h('div', { className: 'gg-panel-tabs' },
          h('button', { className: cx('gg-tab', tab === 'diary' && 'gg-tab-on'), onClick: () => onTab('diary') }, '日记'),
          h('button', { className: cx('gg-tab', tab === 'chapter' && 'gg-tab-on'), onClick: () => onTab('chapter') }, '章节'),
          h('button', { className: 'gg-close', onClick: onClose, style: { marginLeft: 10 } }, '✕'),
        ),
      ),
      h('div', { className: 'gg-panel-body' },
        tab === 'diary'
          ? h(
            'div',
            { className: 'gg-diary' },
            h('div', { className: 'gg-diary-list' },
              list.length
                ? list.map((item) => h('button', {
                  key: item.name,
                  className: cx('gg-nav-item', item.name === activeName && 'gg-nav-on'),
                  onClick: () => onSelect(item.name),
                }, `${item.name}　${item.count}`))
                : h('div', { className: 'gg-empty', style: { padding: '20px 0' } }, '还没有日记'),
            ),
            h('div', null,
              entries.length
                ? entries.slice().reverse().map((entry, i) => h(
                  'div',
                  { key: i, className: 'gg-diary-entry' },
                  h('time', null, `${entry.day || ''}　${fmtTime(entry.time / 1000)}`),
                  h('p', null, entry.text),
                ))
                : h('div', { className: 'gg-empty' }, activeName ? '这个角色还没有写日记' : '选择左边的角色'),
            ),
          )
          : h(
            'div',
            { className: 'gg-chapters' },
            (chapters?.chapters || []).length
              ? chapters.chapters.map((c) => h(
                'div',
                { key: c.no, className: 'gg-chapter-row', style: c.no === chapters.current ? { borderColor: 'var(--gg-ui-accent)' } : null },
                h('strong', null, c.title || `第${c.no}章`),
                c.begin || c.develop || c.end
                  ? h('p', null, [c.begin, c.develop, c.end].filter(Boolean).join(' → '))
                  : null,
              ))
              : h('div', { className: 'gg-empty' }, '故事还没推进到分章。'),
          ),
      ),
    ),
  )
}



function VoiceFavOverlay({ list, onPlay, onRemove, onClose }) {
  return h(
    'div',
    { className: 'gg-overlay', onClick: onClose },
    h(
      'div',
      { className: 'gg-panel', onClick: (e) => e.stopPropagation() },
      h('div', { className: 'gg-panel-head' },
        h('h2', null, '语音收藏'),
        h('button', { className: 'gg-close', onClick: onClose }, '✕'),
      ),
      h('div', { className: 'gg-panel-body' },
        list.length
          ? h('div', { className: 'gg-favs' }, list.map((item, index) => h(
            'div', { key: index, className: 'gg-fav', onClick: () => onPlay(item) },
            h('div', null,
              h('b', null, item.character || '旁白'),
              h('p', null, item.text || ''),
            ),
            h('button', { onClick: (e) => { e.stopPropagation(); onRemove(index) } }, '删除'),
          )))
          : h('div', { className: 'gg-fav-empty' }, '还没有收藏的语音。播放台词时点功能栏的 ♥ 收藏。'),
      ),
    ),
  )
}


function Switch({ on, onChange }) {
  return h(
    'button',
    { className: cx('gg-switch', on && 'gg-switch-on'), onClick: onChange, role: 'switch', 'aria-checked': on },
    h('span'),
  )
}

function groupItems(group) {
  if (!group) return []
  if (Array.isArray(group.sections) && group.sections.length) return group.sections.flatMap((s) => s.items ?? [])
  return group.items ?? []
}

function normalizeKey(event) {
  const key = event.key
  if (key === 'Control') return 'Ctrl'
  if (key === ' ') return 'Space'
  if (key.length === 1) return key.toUpperCase()
  return key
}

function KeyBindField({ value, restrict, conflict, onChange }) {
  const [listening, setListening] = React.useState(false)
  const pressed = React.useRef(new Set())
  React.useEffect(() => {
    if (!listening) return undefined
    const down = (event) => {
      event.preventDefault()
      event.stopPropagation()
      const key = normalizeKey(event)
      if (key === 'Escape') { setListening(false); return }
      if (restrict && restrict.length) {
        const hit = restrict.includes(key) ? key : (key === 'Ctrl' && restrict.includes('Control') ? 'Control' : '')
        if (!hit) return
        onChange(hit)
        setListening(false)
        return
      }
      if (key === 'Ctrl' || key === 'Shift' || key === 'Alt' || key === 'Meta') {
        pressed.current.add(key)
        return
      }
      pressed.current.add(key)
      const combo = [...pressed.current]
        .filter((k) => k !== 'Shift' && k !== 'Alt' && k !== 'Meta')
        .sort()
        .join('+')
      if (!combo) return
      onChange(combo)
      pressed.current.clear()
      setListening(false)
    }
    const up = (event) => { pressed.current.delete(normalizeKey(event)) }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
    }
  }, [listening, restrict, onChange])
  return h('div', { className: 'gg-keybind' },
    h('button', {
      type: 'button',
      className: cx('gg-input', 'gg-keybind-btn', listening && 'gg-keybind-on', conflict && 'gg-keybind-conflict'),
      onClick: () => { pressed.current.clear(); setListening((on) => !on) },
    }, listening ? '请按下按键…' : (value || '未设置')),
    h('button', { type: 'button', className: 'gg-btn', onClick: () => onChange('') }, '清除'),
  )
}

function hexToRgba(hex, alpha) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ''))
  const n = parseInt(m?.[1] ?? DIALOGUE_COLORS.dialogue.slice(1), 16)
  return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha + ')'
}

function hexToHsv(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ''))
  if (!m) return { h: 0, s: 0, v: 0.2 }
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h = (h * 60 + 360) % 360
  }
  return { h, s: max ? d / max : 0, v: max }
}

function hsvToHex({ h, s, v }) {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  let r = 0, g = 0, b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const to = (t) => Math.round((t + m) * 255).toString(16).padStart(2, '0')
  return '#' + to(r) + to(g) + to(b)
}

function ColorWheel({ color, onChange }) {
  const [hsv, setHsv] = React.useState(() => hexToHsv(color))
  const svRef = React.useRef(null)
  const dragging = React.useRef(false)
  React.useEffect(() => {
    if (hsvToHex(hsv).toLowerCase() !== String(color).toLowerCase()) setHsv(hexToHsv(color))
  }, [color])
  const pickSv = (event) => {
    const el = svRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const s = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const v = Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / rect.height))
    const next = { ...hsv, s, v }
    setHsv(next)
    onChange(hsvToHex(next))
  }
  const setHue = (event) => {
    const next = { ...hsv, h: Number(event.target.value) }
    setHsv(next)
    onChange(hsvToHex(next))
  }
  return h('div', { className: 'gg-picker' },
    h('div', {
      ref: svRef,
      className: 'gg-sv',
      style: { '--gg-hue': String(hsv.h) },
      onPointerDown: (event) => {
        dragging.current = true
        if (event.currentTarget.setPointerCapture) event.currentTarget.setPointerCapture(event.pointerId)
        pickSv(event)
      },
      onPointerMove: (event) => { if (dragging.current) pickSv(event) },
      onPointerUp: () => { dragging.current = false },
      onPointerLeave: () => { dragging.current = false },
    },
      h('div', { className: 'gg-sv-mark', style: { left: hsv.s * 100 + '%', top: (1 - hsv.v) * 100 + '%' } }),
    ),
    h('input', {
      className: 'gg-hue',
      type: 'range',
      min: 0,
      max: 359,
      step: 1,
      value: Math.round(hsv.h),
      onChange: setHue,
    }),
    h('label', { className: 'gg-wheel-hex' }, '颜色值 ', h('input', { type: 'color', value: color, 'aria-label': '颜色值', onChange: e => onChange(e.target.value) }), ' ', String(color).toUpperCase()),
  )
}

const COLOR_TARGETS = [
  { key: 'GALGAME_COLOR_DIALOGUE', label: '对话框' },
  { key: 'GALGAME_COLOR_VIEWPOINT', label: '视点对话框' },
  { key: 'GALGAME_COLOR_UNREAD', label: '未读文字' },
  { key: 'GALGAME_COLOR_READ', label: '已读文字' },
]

function TextSettings({ groups, edit, set }) {
  const [target, setTarget] = React.useState(COLOR_TARGETS[0].key)
  const lookup = (key) => {
    if (Object.prototype.hasOwnProperty.call(edit, key)) return edit[key]
    for (const g of groups) {
      const item = groupItems(g).find((i) => i.key === key)
      if (item) return item.value
    }
    return ''
  }
  const color = String(lookup(target) || DIALOGUE_COLORS.dialogue)
  const alpha = Math.max(0, Math.min(100, Number(lookup('GALGAME_DIALOG_ALPHA')) || 0))
  const cps = Math.max(10, Math.min(120, Number(lookup('GALGAME_TEXT_CPS')) || 36))
  return h('div', { className: 'gg-textsettings' },
    h('div', { className: 'gg-colortargets' },
      COLOR_TARGETS.map((t) => h('button', {
        key: t.key,
        type: 'button',
        className: cx('gg-seg-btn', target === t.key && 'gg-seg-on'),
        onClick: () => setTarget(t.key),
      }, t.label)),
    ),
    h('div', { className: 'gg-picker-col' },
      h(ColorWheel, { key: target, color, onChange: (hex) => set(target, hex) }),
    ),
    h('div', { className: 'gg-preview-col' },
      h(TextPreview, {
        groups, edit, activeKey: target,
        targetLabel: (COLOR_TARGETS.find((t) => t.key === target)?.label || '') + ' ' + color.toUpperCase(),
      }),
    ),
    h('div', { className: 'gg-controls' },
      h('div', { className: 'gg-slider-row' },
        h('span', { className: 'gg-slider-label' }, '不透明度'),
        h('input', { type: 'range', min: 0, max: 100, step: 1, value: alpha, onChange: (e) => set('GALGAME_DIALOG_ALPHA', e.target.value) }),
        h('span', { className: 'gg-slider-val' }, String(alpha)),
      ),
      h('label', { className: 'gg-slider-row' },
        h('span', { className: 'gg-slider-label' }, '字体比例'),
        h('input', { type: 'range', min: 90, max: 115, step: 1, value: clamp(Number(lookup('GALGAME_FONT_SCALE') || 100), 90, 115), 'aria-label': '字体比例', onChange: e => set('GALGAME_FONT_SCALE', e.target.value) }),
        h('span', { className: 'gg-font-scale-value' }, `${lookup('GALGAME_FONT_SCALE') || 100}%`)),
      h('div', { className: 'gg-font-row' },
        h('span', { className: 'gg-slider-label' }, '字体'),
        h(FontField, { value: String(lookup('GALGAME_FONT') || ''), onChange: (v) => set('GALGAME_FONT', v) }),
      ),
      h('div', { className: 'gg-slider-row' },
        h('span', { className: 'gg-slider-label' }, '打字机速度'),
        h('input', { type: 'range', min: 10, max: 120, step: 1, value: cps, onChange: (e) => set('GALGAME_TEXT_CPS', e.target.value) }),
        h('span', { className: 'gg-slider-val' }, String(cps)),
      ),
    ),
  )
}

const DEFAULT_FONTS = [
  'Microsoft YaHei', 'SimSun', 'SimHei', 'KaiTi', 'FangSong', 'DengXian',
  'Noto Serif SC', 'Noto Sans SC', 'Source Han Serif SC', 'Source Han Sans SC',
  'PingFang SC', 'Hiragino Sans GB', 'WenQuanYi Micro Hei', 'Segoe UI', 'Arial', 'Georgia',
]

function FontField({ value, onChange }) {
  const [fonts, setFonts] = React.useState(DEFAULT_FONTS)
  const [busy, setBusyState] = React.useState(false)
  const busyRef = React.useRef(false)
  const setBusy = React.useCallback((value) => {
    busyRef.current = Boolean(value)
    setBusyState(Boolean(value))
  }, [])
  const [notice, setNotice] = React.useState('')
  const load = async () => {
    if (busyRef.current) return
    setBusy(true)
    setNotice('')
    try {
      if (typeof window.queryLocalFonts !== 'function') {
        setNotice('这个浏览器不支持读取系统字体，先从列表里选')
      } else {
        const list = await window.queryLocalFonts()
        const names = [...new Set(list.map((f) => f.family).filter(Boolean))].sort((a, b) => a.localeCompare(b))
        if (names.length) {
          setFonts(names)
          setNotice(`已读取 ${names.length} 个系统字体`)
        }
      }
    } catch {
      setNotice('读取被拒绝，可以继续用列表里的字体')
    }
    setBusy(false)
  }
  const options = value && !fonts.includes(value) ? [value, ...fonts] : fonts
  return h('div', { className: 'gg-fontpick' },
    h('div', { className: 'gg-fontpick-row' },
      h('select', { className: 'gg-input gg-fontpick-select', value: value || '', onChange: (e) => onChange(e.target.value) },
        h('option', { value: '' }, '默认（内置宋体）'),
        options.map((name) => h('option', { key: name, value: name }, name)),
      ),
      h('button', { type: 'button', className: 'gg-btn', disabled: busy, onClick: load }, busy ? '读取中…' : '读取系统字体'),
    ),
    notice ? h('div', { className: 'gg-fontpick-note' }, notice) : null,
  )
}

function TextPreview({ groups, edit, activeKey, targetLabel }) {
  const lookup = (key) => {
    if (Object.prototype.hasOwnProperty.call(edit, key)) return edit[key]
    for (const g of groups) {
      const item = groupItems(g).find((i) => i.key === key)
      if (item) return item.value
    }
    return ''
  }
  const alpha = Math.max(0, Math.min(100, Number(lookup('GALGAME_DIALOG_ALPHA')) || 0)) / 100
  const bg = activeKey === 'GALGAME_COLOR_VIEWPOINT' ? lookup('GALGAME_COLOR_VIEWPOINT') || DIALOGUE_COLORS.viewpoint : lookup('GALGAME_COLOR_DIALOGUE') || DIALOGUE_COLORS.dialogue
  const unread = lookup('GALGAME_COLOR_UNREAD') || DIALOGUE_COLORS.unread
  const readColor = lookup('GALGAME_COLOR_READ') || DIALOGUE_COLORS.read
  const textColor = activeKey === 'GALGAME_COLOR_READ' ? readColor : unread
  const cps = Math.max(1, Number(lookup('GALGAME_TEXT_CPS')) || 36)
  const fontValue = String(lookup('GALGAME_FONT') || '').trim()
  const isFontFile = /\.(ttf|otf|ttc|woff2?)$/i.test(fontValue)
  const fontFamily = isFontFile
    ? '"gg-font", "Noto Serif SC", serif'
    : fontValue ? '"' + fontValue.replace(/"/g, '') + '", "Noto Serif SC", serif' : '"Noto Serif SC", serif'
  const full = 'abc，你好'
  const [shown, setShown] = React.useState(full.length)
  React.useEffect(() => {
    let index = 0
    const step = Math.max(16, Math.round(1000 / cps))
    const timer = setInterval(() => {
      index = index >= full.length ? 0 : index + 1
      setShown(index)
    }, step)
    return () => clearInterval(timer)
  }, [cps])
  return h('div', { className: 'gg-text-preview' },
    h('div', { className: 'gg-text-preview-box', style: { background: hexToRgba(bg, alpha) } },
      h('div', { className: 'gg-text-preview-name' }, '预览'),
      targetLabel
        ? h('div', { className: 'gg-text-preview-target', style: { color: textColor } }, targetLabel)
        : null,
      h('div', { className: 'gg-text-preview-line', style: { color: textColor, fontFamily } },
        full.slice(0, shown),
        shown < full.length ? h('span', { className: 'gg-text-preview-caret' }, '▍') : null,
      ),
      h('div', { className: 'gg-text-preview-cps', style: { color: unread } }, `${cps} 字/秒`),
    ),
  )
}

function OptionField({ item, value, onChange }) {
  const label = item.label || item.key
  const head = (control) => h('div', { className: 'gg-field' },
    h('div', { className: 'gg-field-head' },
      h('div', null,
        h('div', { className: 'gg-field-label' }, label),
        item.conflict
          ? h('div', { className: 'gg-field-hint gg-keybind-warn' }, '按键冲突')
          : item.hint ? h('div', { className: 'gg-field-hint' }, item.hint) : null,
        h('div', { className: 'gg-field-key' }, item.key),
      ),
      control,
    ),
  )
  if(item.readOnly) return head(h('input',{type:'text',readOnly:true,value:item.fixedValue??value,'aria-label':item.label}))
  if (item.kind === 'switch') {
    return head(h(Switch, { on: String(value) === '1', onChange: () => onChange(String(value) === '1' ? '0' : '1') }))
  }
  if (item.kind === 'select') {
    const options = item.options || []
    return head(h('div', { className: 'gg-seg' },
      options.map((opt) => h('button', {
        key: opt.value,
        type: 'button',
        className: cx('gg-seg-btn', String(value) === opt.value && 'gg-seg-on'),
        onClick: () => onChange(opt.value),
      }, opt.label)),
    ))
  }
  if (item.kind === 'slider') {
    const min = Number(item.min ?? 0)
    const max = Number(item.max ?? 100)
    const step = Number(item.step ?? 1)
    const num = Math.max(min, Math.min(max, Number(value) || 0))
    return head(h('div', { className: 'gg-slider' },
      h('input', { type: 'range', min, max, step, value: num, onChange: (e) => onChange(e.target.value) }),
      h('span', { className: 'gg-slider-val' }, String(num)),
    ))
  }
  if (item.kind === 'color') {
    const hex = /^#[0-9a-f]{6}$/i.test(String(value)) ? String(value) : DIALOGUE_COLORS.dialogue
    return head(h('div', { className: 'gg-color' },
      h('input', { type: 'color', value: hex, onChange: (e) => onChange(e.target.value) }),
      h('span', { className: 'gg-color-hex' }, hex),
    ))
  }
  if (item.kind === 'keybind') {
    return head(h(KeyBindField, { value: String(value ?? ''), restrict: item.restrict, conflict: item.conflict, onChange }))
  }
  if (item.kind === 'font') {
    return head(h(FontField, { value: String(value ?? ''), onChange }))
  }
  return head(h('input', {
    className: 'gg-input',
    type: item.kind === 'secret' ? 'password' : item.kind === 'number' ? 'number' : 'text',
    value: value ?? '',
    min: item.min, max: item.max,
    placeholder: item.kind === 'secret' ? '（未设置）' : '',
    onChange: (event) => onChange(event.target.value),
    spellCheck: false,
  }))
}

function ProjectBlock({ rootInput, setRootInput, busy, onOpenProject, onWipe }) {
  return h('div', { className: 'gg-project-block' },
    h('div', { className: 'gg-group-sub' }, '作品目录'),
    h('div', { className: 'gg-project-row' },
      h('input', { className: 'gg-input', style: { flex: 1 }, value: rootInput, onChange: (e) => setRootInput(e.target.value) }),
      h('button', { className: 'gg-btn', disabled: busy, onClick: () => onOpenProject(rootInput) }, '打开'),
    ),
    h('div', { className: 'gg-field-hint' }, '目录里应有 game/seikai.md、game/persona/*.md；设置保存在 savedata/settings.json。空目录会自动用内置示例初始化。'),
    h('div', { className: 'gg-project-row', style: { marginTop: 12 } },
      h('button', { className: 'gg-btn gg-btn-danger', onClick: onWipe }, '清空本作进度（存档、历史、章节、日记）'),
    ),
  )
}

async function decodeMediaProbe(kind, url, signal) {
  if (signal?.aborted) throw new Error('试用已取消')
  if (kind === 'image') {
    const image = new Image()
    image.src = url
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('图片解码超时')), 10000)
      const abort = () => finish(new Error('试用已取消'))
      const finish = error => { clearTimeout(timer); signal?.removeEventListener('abort', abort); if (error) { image.src = ''; reject(error) } else resolve() }
      signal?.addEventListener('abort', abort, { once: true })
      image.decode().then(() => finish(image.naturalWidth > 0 && image.naturalHeight > 0 ? null : new Error('图片尺寸无效')), () => finish(new Error('图片无法解码')))
    })
    return `${image.naturalWidth} × ${image.naturalHeight}`
  }
  const audio = new Audio()
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => finish(new Error('音频解码超时')), 10000)
    const abort = () => finish(new Error('试用已取消'))
    const finish = error => {
      if (settled) return
      settled = true
      const duration = audio.duration
      clearTimeout(timer); signal?.removeEventListener('abort', abort)
      audio.onloadedmetadata = null; audio.onerror = null; audio.pause(); audio.removeAttribute('src'); audio.load()
      if (error) reject(error); else resolve(`${duration.toFixed(2)} 秒`)
    }
    audio.preload = 'metadata'
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? null : new Error('音频时长无效'))
    audio.onerror = () => finish(new Error('音频无法解码'))
    signal?.addEventListener('abort', abort, { once: true })
    audio.src = url; audio.load()
  })
}

function SettingsOverlay({ bootstrap, onApply, onClose, onOpenProject, busy, onWipe, inGame, onBackToMenu, onBackToGame, onDeleteQuick, onFavorites, onReselectEntry }) {
  const groups = bootstrap?.settings?.groups ?? []
  const [group, setGroup] = React.useState(groups[0]?.title ?? '')
  const bodyRef = React.useRef(null)
  const listRef = React.useRef(null)
  const switchGroup = (title) => {
    setGroup(title)
    if (listRef.current) listRef.current.scrollTop = 0
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }
  const [edit, setEdit] = React.useState({})
  const [rootInput, setRootInput] = React.useState(bootstrap?.project?.root ?? '')
  const [confirmWipe, setConfirmWipe] = React.useState(false)
  const [confirmQuick, setConfirmQuick] = React.useState(false)
  const [probeStatus, setProbeStatus] = React.useState('')
  const probeRef = React.useRef(null)
  React.useEffect(() => () => probeRef.current?.abort(), [])

  const active = groups.find((g) => g.title === group) ?? groups[0]
  const dirty = Object.keys(edit).length
  const savePendingRef = React.useRef(false)
  const [savePending, setSavePending] = React.useState(false)
  const draftRevision = React.useRef(null)
  const save = async (leave = false) => {
    if (busy || savePendingRef.current) return false
    if (!dirty) { if (leave) onBackToMenu?.(); return true }
    savePendingRef.current = true; setSavePending(true)
    try {
      const saved = await onApply(edit, draftRevision.current)
      if (saved !== true) return false
      draftRevision.current = null
      setEdit({})
      if (leave) onBackToMenu?.()
      return true
    } catch (error) { logClientError(error, 'settings-save'); return false }
    finally { savePendingRef.current = false; setSavePending(false) }
  }
  const probe = async kind => {
    if (busy || savePendingRef.current || probeRef.current) return
    const controller = new AbortController(); probeRef.current = controller
    try {
      setProbeStatus('正在保存配置并执行一次试用…')
      if (dirty && await save(false) !== true) { setProbeStatus(''); return }
      const result = await api('/diagnostics/probe', { kind }, { timeoutMs: 180000, signal: controller.signal })
      if (!result.ok || !result.url) { logClientError(new Error(result.error || '未返回媒体'), 'media-preview'); setProbeStatus(''); return }
      const decoded = await decodeMediaProbe(kind, result.url + '?probe=' + Date.now(), controller.signal)
      setProbeStatus(`试用通过：${kind === 'voice' ? '音频' : '图片'}已解码，${decoded}。供应商 ${result.provider || ''}；模型 ${result.model || ''}。`)
    } catch (error) { if (!controller.signal.aborted) { logClientError(error, 'media-preview'); setProbeStatus('') } }
    finally { if (probeRef.current === controller) probeRef.current = null }
  }
  React.useEffect(() => {
    const preview = groups.map(g => ({ ...g, items: g.items?.map(i => ({ ...i, value: edit[i.key] ?? i.value })), sections: g.sections?.map(sec => ({ ...sec, items: sec.items.map(i => ({ ...i, value: edit[i.key] ?? i.value })) })) }))
    applyLiveSettings(preview)
    return () => applyLiveSettings(groups)
  }, [edit, groups])
  const selectedProvider = String(edit.GALGAME_VOICE_API ?? groups.flatMap(groupItems).find(i=>i.key==='GALGAME_VOICE_API')?.value ?? 'dashscope')
  const provider = (bootstrap?.voiceProviders || []).find(p=>p.id===selectedProvider)
  const set = (key, value) => {
    draftRevision.current ??= bootstrap?.settings?.revision
    setEdit((prev) => {
      if(key==='GALGAME_VOICE_API'){
      const p=(bootstrap?.voiceProviders||[]).find(p=>p.id===value)
      const mode=prev.GALGAME_VOICE_MODE ?? groups.flatMap(groupItems).find(i=>i.key==='GALGAME_VOICE_MODE')?.value
      return {...prev,[key]:value,...(p?.endpoint?{GALGAME_VOICE_ENDPOINT:p.endpoint,GALGAME_VOICE_MODEL:mode==='clone'?p.cloneModel:p.ttsModel,GALGAME_VOICE_NAME:p.voice,GALGAME_VOICE_KEY:''}:{})}
    }
    if(key==='GALGAME_VOICE_MODE' && provider?.endpoint) return {...prev,[key]:value,GALGAME_VOICE_MODEL:value==='clone'?provider.cloneModel:provider.ttsModel}
      return {...prev,[key]:value}
    })
  }
  const decorateItem = (item) => item.key==='GALGAME_VOICE_ENDPOINT' && provider?.endpoint ? {...item,readOnly:true,fixedValue:provider.endpoint}:item

  const bindingSets = []
  for (const g of groups) {
    for (const item of groupItems(g)) {
      if (item.kind !== 'keybind') continue
      const value = String(edit[item.key] ?? item.value ?? '').trim()
      if (value) bindingSets.push([item.key, new Set(value.split('+').map((k) => k.trim()).filter(Boolean))])
    }
  }
  const conflicts = new Set()
  const subset = (a, b) => [...a].every((k) => b.has(k))
  for (let i = 0; i < bindingSets.length; i += 1) {
    for (let j = i + 1; j < bindingSets.length; j += 1) {
      const [ka, a] = bindingSets[i]
      const [kb, b] = bindingSets[j]
      if (subset(a, b) || subset(b, a)) { conflicts.add(ka); conflicts.add(kb) }
    }
  }

  return h(
    'div',
    { className: 'gg-overlay', onClick: () => { if (!busy && !savePendingRef.current) onClose() } },
    h(
      'div',
      { className: 'gg-panel gg-panel-wide gg-panel-settings', onClick: (e) => e.stopPropagation() },
      h('div', { className: 'gg-panel-head' },
        h('h2', null, '设置'),
        h('div', { className: 'gg-panel-tabs' },
          h('button', {
            className: 'gg-btn',
            disabled: busy || savePending,
            onClick: () => save(true),
          }, '保存设置并返回主页'),
          inGame ? h('button', { className: 'gg-btn gg-btn-primary', disabled: busy || savePending, onClick: onBackToGame }, '返回游戏') : null,
          dirty ? h('button', { className: 'gg-btn gg-btn-primary', disabled: busy || savePending, onClick: () => save(false) }, `保存 ${dirty} 项`) : null,
          h('button', { className: 'gg-close', disabled: busy || savePending, onClick: onClose, style: { marginLeft: 10 } }, '✕'),
        ),
      ),
      h('div', { className: 'gg-panel-body', ref: bodyRef },
        h('div', { className: 'gg-settings' },
          h('div', { className: 'gg-settings-nav' },
            groups.map((g) => h('button', {
              key: g.title,
              className: cx('gg-nav-item', g.title === group && 'gg-nav-on'),
              onClick: () => switchGroup(g.title),
            }, g.title)),
          ),
          h('div', { className: 'gg-settings-body', ref: listRef },
            active ? h('div', null,
              h('div', { className: 'gg-group-title' }, active.title),
              active.hint ? h('div', { className: 'gg-group-hint' }, active.hint) : null,
              Array.isArray(active.sections) && active.sections.length
                ? h('div', null,
                  active.sections.map((section) => h('div', { key: section.title },
                    h('div', { className: 'gg-group-sub' }, section.title),
                    section.items.map((item) => h(OptionField, {
                      key: item.key,
                      item: { ...decorateItem(item), conflict: conflicts.has(item.key) },
                      value: edit[item.key] ?? item.value,
                      onChange: (v) => set(item.key, v),
                    })),
                  )),
                )
                : active.title === '文本'
                  ? h(TextSettings, { groups, edit, set })
                  : active.items.map((item) => h(OptionField, {
                    key: item.key,
                    item: { ...decorateItem(item), conflict: conflicts.has(item.key) },
                    value: edit[item.key] ?? item.value,
                    onChange: (v) => set(item.key, v),
                  })),
              active.title === '游戏设置' ? h(ProjectBlock, {
                rootInput, setRootInput, busy, onOpenProject, onWipe: () => setConfirmWipe(true),
              }) : null,
            ) : h('div', { className: 'gg-empty' }, '这个作品还没有设置。'),
          ),
        ),
      ),
      h('div', { className: 'gg-save-footer' },
        h('button', { className: 'gg-btn', disabled: busy || savePending, onClick: () => probe('voice') }, '试用声音一次'),
        h('button', { className: 'gg-btn', disabled: busy || savePending, onClick: () => probe('image') }, '试用生图一次'),
        h('button', { className: 'gg-btn', disabled: busy, onClick: onFavorites }, '语音收藏夹'),
        h('button', { className: 'gg-btn gg-btn-danger', disabled: busy || !bootstrap?.saves?.some(s => s.slot === 'quick' && s.exists), onClick: () => setConfirmQuick(true) }, '删除快速存档'),
        h('button', { className: 'gg-btn', disabled: busy, onClick: onReselectEntry }, '重新选择入口')),
      probeStatus ? h('div', { className: 'gg-probe-status', role: 'status' }, probeStatus) : null,
      h('div', { className: 'gg-settings-version' }, CLIENT_VERSION),
      confirmQuick ? h(ConfirmAction, { title: '删除快速存档？', detail: '只删除quick，普通存档与自动存档保留。继续游戏将不可用，直到再次快速保存。', busy, onCancel: () => setConfirmQuick(false), onConfirm: async () => { if (await onDeleteQuick() !== false) setConfirmQuick(false) } }) : null,
      confirmWipe
        ? h('div', {
          className: 'gg-confirm-mask',
          onClick: (event) => { event.stopPropagation(); setConfirmWipe(false) },
        }, h('div', { className: 'gg-confirm-card', onClick: (event) => event.stopPropagation() },
          h('div', { className: 'gg-confirm-title' }, '清空本作进度？'),
          h('div', { className: 'gg-confirm-text' }, '存档、历史、章节和日记都会被删除，不可恢复。'),
          h('div', { className: 'gg-confirm-actions' },
            h('button', { className: 'gg-btn', onClick: () => setConfirmWipe(false) }, '取消'),
            h('button', {
              className: 'gg-btn gg-btn-danger',
              disabled: busy || savePending,
              onClick: () => { setConfirmWipe(false); onWipe() },
            }, '确定清空'),
          ),
        ))
        : null,
    ),
  )
}


function AboutOverlay({ bootstrap, onClose }) {
  return h(
    'div',
    { className: 'gg-overlay', onClick: onClose },
    h(
      'div',
      { className: 'gg-panel', onClick: (e) => e.stopPropagation() },
      h('div', { className: 'gg-panel-head' },
        h('h2', null, '关于'),
        h('button', { className: 'gg-close', onClick: onClose }, '✕'),
      ),
      h('div', { className: 'gg-panel-body' },
        h('p', { className: 'gg-text', style: { fontSize: 14, color: 'var(--gg-ui-ink)' } },
          'Girl Agent Love · Harness Edition 是运行在 DeepSeek Harness 上的 AI 视觉小说引擎：'
          + '剧情、旁白与选项按批实时生成，舞台、打字机、存读档、历史、章节和好感度都在 Harness 里完成。'),
        h('div', { style: { marginTop: 16, fontSize: 12.5, lineHeight: 2, color: 'var(--gg-ui-muted)' } },
          h('div', null, `启动来源：${bootstrap?.host === 'standalone' ? '独立' : 'Harness'}`),
          h('div', null, '许可：Apache-2.0'),
          h('div', null, '模型来源：Harness 模型服务，或设置里另配的 OpenAI 兼容接口'),
          h('div', null, '设置：作品目录下的 savedata/settings.json'),
          h('div', null, '作品目录：', h('span', { className: 'gg-path' }, bootstrap?.project?.root ?? '')),
        ),
      ),
    ),
  )
}


function LoadingCurtain({ title, stage, progress }) {
  const width = Math.max(4, Math.min(100, Number(progress) || 4))
  return h(
    'div',
    { className: 'gg-veil' },
    h(
      'div',
      { className: 'gg-load-card' },
      h('div', { className: 'gg-load-title' }, title || '正在准备'),
      h('div', { className: 'gg-load-bar' }, h('div', { className: 'gg-load-fill', style: { width: `${width}%` } })),
      h('div', { className: 'gg-load-stage' }, stage || ''),
    ),
  )
}

function LoadingVeil({ text }) {
  return h('div', { className: 'gg-veil' }, h('div', { className: 'gg-pen' }), h('p', null, text || '正在准备舞台'))
}

function Toast({ text }) {
  if (!text) return null
  return h('div', { className: 'gg-toast' }, text)
}

function ChapterCard({ text }) {
  if (!text) return null
  return h('div', { className: 'gg-chapter-card' },
    h('strong', null, text),
    h('span', null, 'CHAPTER'),
  )
}


const PAGE_MEMORY = { surfaceChosen: false, surfaceRevision: null, mode: null, overlay: null, overlayTab: 'diary', record: null, queue: [], index: 0, choices: [], pending: [] }


function GalgamePage(props) {
  const statusHook = typeof props?.useSessionStatus === 'function' ? props.useSessionStatus : null
  const sessionStatuses = statusHook ? statusHook((snapshot) => snapshot) : null
  const [boot, setBoot] = React.useState(null)
  const [mode, setMode] = React.useState(() => {
    const remembered = PAGE_MEMORY.mode
    if (remembered === 'game' && !PAGE_MEMORY.record) return 'menu'
    return remembered || 'boot'
  })
  const [overlay, setOverlay] = React.useState(PAGE_MEMORY.overlay || null)
  const [overlayTab, setOverlayTab] = React.useState(PAGE_MEMORY.overlayTab || 'diary')
  const [saves, setSaves] = React.useState([])
  const [records, setRecords] = React.useState([])
  const [diaryList, setDiaryList] = React.useState([])
  const [diaryEntries, setDiaryEntries] = React.useState([])
  const [diaryName, setDiaryName] = React.useState('')
  const [chapters, setChapters] = React.useState(null)
  const [view, setView] = React.useState({ textCps: 36 })

  const [queue, setQueue] = React.useState(PAGE_MEMORY.queue || [])
  const [index, setIndex] = React.useState(PAGE_MEMORY.index || 0)
  const [record, setRecord] = React.useState(PAGE_MEMORY.record || null)
  const [choices, setChoices] = React.useState(PAGE_MEMORY.choices || [])
  const [typing, setTyping] = React.useState(false)
  const [shown, setShown] = React.useState(() => (PAGE_MEMORY.record ? String(PAGE_MEMORY.record.text ?? '').length : 0))
  const [auto, setAuto] = React.useState(false)
  const [skip, setSkip] = React.useState(false)
  const [uiHidden, setUiHidden] = React.useState(false)
  const [busy, setBusyState] = React.useState(false)
  const busyRef = React.useRef(false)
  const [busyVisible, setBusyVisible] = React.useState(false)
  const busyMaskTimer = React.useRef(null)
  const setBusy = React.useCallback((value) => {
    busyRef.current=Boolean(value);setBusyState(Boolean(value));clearTimeout(busyMaskTimer.current)
    if(value)busyMaskTimer.current=setTimeout(()=>setBusyVisible(true),200)
    else setBusyVisible(false)
  }, [])
  React.useEffect(()=>()=>clearTimeout(busyMaskTimer.current),[])

  const [busyText, setBusyText] = React.useState('')
  const [windowBlocked, setWindowBlocked] = React.useState('')
  const [surfaceChooser, setSurfaceChooser] = React.useState(!PAGE_MEMORY.surfaceChosen)
  const [hasControl, setHasControl] = React.useState(false)
  const [entryBusy, setEntryBusy] = React.useState(false)
  const entryMounted = React.useRef(false)
  const inputLocked = !hasControl || surfaceChooser || Boolean(windowBlocked) || entryBusy
  const [writing, setWriting] = React.useState(false)
  const nextRequestRef = React.useRef(null)
  const resumeLiveRef = React.useRef(false)
  const choiceIntent = React.useRef(null)
  const settingsRevision = React.useRef(null)
  const [toast, setToast] = React.useState('')
  const [startOpen, setStartOpen] = React.useState(false)
  const [favOpen, setFavOpen] = React.useState(false)
  const [favList, setFavList] = React.useState([])
  const [faved, setFaved] = React.useState(false)
  const [favorites, setFavorites] = React.useState(() => new Set())
  const [loading, setLoading] = React.useState(null)
  const [notices, setNotices] = React.useState([])
  React.useEffect(() => {
    const sync = () => setNotices([...NOTICE.items])
    NOTICE.listeners.add(sync)
    sync()
    return () => { NOTICE.listeners.delete(sync) }
  }, [])

  React.useEffect(() => {
    const body = document.body
    if (!body) return undefined
    const allow = String(liveGet('GALGAME_FLOATING_WIDGETS') ?? '1') !== '0'
    if (allow) {
      body.classList.remove('gg-panel-active')
      return undefined
    }
    body.classList.add('gg-panel-active')
    return () => body.classList.remove('gg-panel-active')
  }, [boot?.settings])

  const statusPrev = React.useRef(null)
  React.useEffect(() => {
    if (!sessionStatuses) return
    if (!statusPrev.current) {
      statusPrev.current = new Map(sessionStatuses)
      return
    }
    const previous = statusPrev.current
    for (const [id, status] of sessionStatuses) {
      const before = previous.get(id)
      const notifyOn = LIVE.audio.isNotifyEnabled !== false
      if (notifyOn && before?.running && status.running === false) noticePush('任务完成', 'done')
      if (!before?.pendingInteraction && status.pendingInteraction) {
        const kind = status.pendingInteraction?.kind
        if (!notifyOn) {  }
        else if (kind === 'approval') noticePush('任务需要审批', 'ask')
        else if (kind === 'plan-review') noticePush('任务需要确认计划', 'ask')
        else noticePush('任务需要选择', 'ask')
      }
    }
    statusPrev.current = new Map(sessionStatuses)
  }, [sessionStatuses])

  const rootRef = React.useRef(null)
  React.useEffect(() => {
    if (!overlay && !startOpen && !favOpen && !surfaceChooser && !windowBlocked) return
    const root = rootRef.current
    if (!root) return
    const previous = document.activeElement
    const top = () => [...root.querySelectorAll('.gg-confirm-card, .gg-overlay .gg-panel, .gg-window-locked .gg-panel')].filter(el => el.getClientRects().length).pop()
    const focusable = panel => [...panel.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')].filter(el => el.getClientRects().length)
    const timer = setTimeout(() => { const panel = top(); if (panel && !panel.contains(document.activeElement)) focusable(panel)[0]?.focus() }, 16)
    const tab = event => {
      if (event.key !== 'Tab') return
      const panel = top(); if (!panel) return
      const controls = focusable(panel)
      if (!controls.length) { event.preventDefault(); return }
      const i = controls.indexOf(document.activeElement)
      if (i < 0 || (!event.shiftKey && i === controls.length - 1) || (event.shiftKey && i === 0)) {
        event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0].focus()
      }
    }
    document.addEventListener('keydown', tab, true)
    return () => { clearTimeout(timer); document.removeEventListener('keydown', tab, true); if (previous?.isConnected) previous.focus?.() }
  }, [overlay, startOpen, favOpen, surfaceChooser, windowBlocked])
  const bgm = useAudio()
  const voice = useVoice()
  React.useEffect(() => {
    const keys = boot?.readKeys
    if (Array.isArray(keys)) for (const key of keys) LIVE.read.add(key)
    try {
      const local = JSON.parse(localStorage.getItem('gg-read-keys:'+encodeURIComponent(LIVE.project||'legacy')) || localStorage.getItem('gg-read-keys') || '[]')
      if (Array.isArray(local)) for (const key of local) LIVE.read.add(key)
    } catch {  }
  }, [boot?.readKeys])

  React.useEffect(() => {
    if (boot?.settings && overlay !== 'settings') applyLiveSettings(boot.settings.groups)
    bgm.syncVolume()
  }, [boot?.settings, overlay])
  const queueRef = React.useRef(PAGE_MEMORY.queue || [])
  const indexRef = React.useRef(PAGE_MEMORY.index || 0)
  const choicesRef = React.useRef(PAGE_MEMORY.choices || [])
  const pendingRef = React.useRef(PAGE_MEMORY.pending || [])
  const advanceChainRef = React.useRef(Promise.resolve())
  const cursorWriterRef = React.useRef(null)
  if (!cursorWriterRef.current) {
    cursorWriterRef.current = createCursorWriter((job) =>
      api('/advance', { cursor: job.cursor, views: job.views }, { epoch: job.epoch, project: job.project, timeoutMs: 10000 }))
  }
  const flushAdvance = React.useCallback(() => cursorWriterRef.current.flush(), [])
  const shownChapter = React.useRef('')
  const typingRef = React.useRef(false)
  const recordRef = React.useRef(null)

  typingRef.current = typing
  recordRef.current = record

  const toggleFullscreen = React.useCallback(() => {
    const el = rootRef.current
    if (!el) return
    try {
      if (document.fullscreenElement) document.exitFullscreen?.()
      else el.requestFullscreen?.()?.catch?.(() => {})
    } catch {   }
  }, [])

  const saveFrame = React.useCallback((key, zoom) => {
    setBoot((prev) => (prev ? { ...prev, framing: { ...(prev.framing || {}), [key]: zoom } } : prev))
    api('/framing', { key, zoom }).catch(() => {})
  }, [])

  React.useEffect(() => {
    globalThis.__ggPlaying = true
    return () => { globalThis.__ggPlaying = false }
  }, [])

  const readFlushRef = React.useRef(null)
  const queueReadKey = React.useCallback((key) => {
    if (!key) return
    LIVE.read.add(key)
    try {
      const saved = JSON.parse(localStorage.getItem('gg-read-keys:'+encodeURIComponent(LIVE.project||'legacy')) || localStorage.getItem('gg-read-keys') || '[]')
      const list = Array.isArray(saved) ? saved : []
      list.push(key)
      localStorage.setItem('gg-read-keys:'+encodeURIComponent(LIVE.project||'legacy'), JSON.stringify([...new Set(list)].slice(-5000)))
    } catch {   }
    try {
      clearTimeout(readFlushRef.current)
      const project = LIVE.project
      readFlushRef.current = setTimeout(() => {
        readFlushRef.current = null
        if(LIVE.project!==project)return
        const keys = [...LIVE.read].slice(-5000)
        api('/read-keys', { keys }).catch(() => {})
      }, 800)
    } catch {  }
  }, [])

  const say = React.useCallback((text, ms = 2200) => {
    setToast(text)
    setTimeout(() => setToast((cur) => (cur === text ? '' : cur)), ms)
  }, [])

  const endpointAsk = null
  const endpointAskRef = React.useRef(null)
  const reportActionError = React.useCallback(error => {
    logClientError(error, 'ui-action', recordRef.current?.turn)
    return false
  }, [])
  const cancelNext = React.useCallback(() => {
    const request = nextRequestRef.current
    if (!request) return
    nextRequestRef.current = null
    request.abort()
    setWriting(false)
  }, [])
  React.useEffect(() => () => nextRequestRef.current?.abort(), [])

  const runLoading = React.useCallback(async (title, stages, task) => {
    setBusy(true)
    setLoading({ title, stage: stages[0] || '准备中', progress: 6 })
    let step = 0
    const timer = setInterval(() => {
      step = Math.min(step + 1, stages.length - 1)
      setLoading((cur) => (cur ? { ...cur, stage: stages[step], progress: Math.min(86, cur.progress + 12) } : cur))
    }, 900)
    try {
      const data = await task()
      setLoading((cur) => (cur ? { ...cur, progress: 100, stage: '准备完成' } : cur))
      await new Promise((resolve) => setTimeout(resolve, 320))
      return data
    } finally {
      clearInterval(timer)
      setLoading(null)
      setBusy(false)
    }
  }, [])

  React.useEffect(() => {
    PAGE_MEMORY.mode = mode
    PAGE_MEMORY.overlay = overlay
    PAGE_MEMORY.overlayTab = overlayTab
    PAGE_MEMORY.record = record
    PAGE_MEMORY.queue = queue
    PAGE_MEMORY.index = index
    PAGE_MEMORY.choices = choices
    PAGE_MEMORY.pending = [...pendingRef.current]
  }, [mode, overlay, overlayTab, record, queue, index, choices])

  const resetPlayback = React.useCallback(() => {
    cancelNext()
    setMode('menu')
    setOverlay(null)
    setStartOpen(false)
    setFavOpen(false)
    setToast('')
    setAuto(false)
    setSkip(false)
    setUiHidden(false)
    typingTimerRef.current?.()
    clearTimeout(readFlushRef.current)
    cursorWriterRef.current.reset()
    voice.stop()
    bgm.play(null)
    queueRef.current = []; pendingRef.current = []; choicesRef.current = []; indexRef.current = 0; recordRef.current = null
    setQueue([]); setRecord(null); setChoices([]); setIndex(0)
  }, [bgm, voice])

  const lockWindow = (message) => {
    clearInterval(CONTROL.heartbeat)
    CONTROL.heartbeat = null
    CONTROL.token = null
    try { sessionStorage.removeItem(CONTROL_KEY) } catch {   }
    PAGE_MEMORY.surfaceChosen = false
    setHasControl(false)
    setSurfaceChooser(false)
    setWindowBlocked(message)
    resetPlayback()
  }

  const claimControlWindow = async (resumeToken = '') => {
    if (CONTROL.token) return CONTROL.token
    const token = browser ? browser.pageToken : (
      globalThis.crypto?.randomUUID?.() || ('gg-' + Date.now() + '-' + Math.random().toString(36).slice(2))
    )
    const lease = await api('/window/claim', { token, surface: SURFACE, resumeToken }, { windowToken: false })
    const grantedToken = lease.token || token
    if (!entryMounted.current) {
      await api('/window/release', { token: grantedToken }, { windowToken: grantedToken }).catch(() => {})
      return null
    }
    CONTROL.token = grantedToken
    resumeLiveRef.current = Boolean(lease.handoff)
    if (PAGE_MEMORY.surfaceRevision != null && PAGE_MEMORY.surfaceRevision !== lease.surfaceRevision) {
      PAGE_MEMORY.mode = 'menu'
      resetPlayback()
    }
    PAGE_MEMORY.surfaceRevision = lease.surfaceRevision
    if (browser) {
      try { sessionStorage.setItem(CONTROL_KEY, grantedToken) } catch {   }
    }
    CONTROL.heartbeat = setInterval(() => {
      api('/window/heartbeat', {}, { windowToken: grantedToken }).catch(error => {
        if (CONTROL.token === grantedToken && error.status === 423) lockWindow(error.message)
      })
    }, 5000)
    return grantedToken
  }

  const releaseControlWindow = React.useCallback(async () => {
    const token = CONTROL.token
    if (!token) return
    cancelNext()
    await flushAdvance()
    if (readFlushRef.current) {
      clearTimeout(readFlushRef.current)
      readFlushRef.current = null
      await api('/read-keys', { keys: [...LIVE.read].slice(-5000) })
    }
    await api('/window/release', { token }, { windowToken: token })
  }, [cancelNext, flushAdvance])

  const adoptSettings = React.useCallback(data => {
    settingsRevision.current = data.settings?.revision ?? null
    setBoot(data)
    applyLiveSettings(data.settings?.groups)
    applyDisplayMode()
    setSaves(data.saves || [])
    setView({ textCps: data.project?.textCps || data.view?.textCps || 36 })
  }, [])

  React.useEffect(() => {
    if (!hasControl || !CONTROL.token) return
    const token = CONTROL.token
    const stream = new AbortController()
    const options = { signal: stream.signal, windowToken: token, timeoutMs: 6000, track: false }
    let checking = false
    const sync = async () => {
      if (checking || stream.signal.aborted || busyRef.current) return
      checking = true
      try {
        const version = await api('/sync', undefined, options)
        if (!version?.settingsRevision || version.settingsRevision === settingsRevision.current || busyRef.current) return
        const currentRevision = settingsRevision.current
        const data = await api('/bootstrap', undefined, options)
        if (stream.signal.aborted || busyRef.current || currentRevision !== settingsRevision.current) return
        if (data.project?.root !== LIVE.project || (data.state?.epoch ?? data.epoch) !== LIVE.epoch) {
          await loadBoot(() => !stream.signal.aborted, false, data)
          return
        }
        adoptSettings(data)
      } catch (error) {
        if (error.status === 423 && CONTROL.token === token) lockWindow(error.message)
      } finally { checking = false }
    }
    watchPlayEvents(token, stream.signal, sync).catch(error => logClientError(error, 'play-events'))
    const timer = setInterval(sync, 15000)
    return () => { clearInterval(timer); stream.abort() }
  }, [hasControl, adoptSettings])

  const loadBoot = React.useCallback(async (isAlive = () => true, allowAutostart = true, snapshot) => {
    const previousProject = LIVE.project
    const previousEpoch = LIVE.epoch
    const data = snapshot ?? await api('/bootstrap', undefined, { track: false })
    if (!isAlive()) return null
    LIVE.project = data.project?.root ?? null
    LIVE.epoch = data.state?.epoch ?? data.epoch ?? null
    const projectChanged = previousProject && previousProject !== data.project?.root
    const cachedRecord = PAGE_MEMORY.record
    const behindHost = CONTROL.token && PAGE_MEMORY.mode === 'game' && cachedRecord && data.state &&
      (cachedRecord.turn !== data.state.cursor || (previousEpoch != null && previousEpoch !== data.state.epoch))
    if (projectChanged || behindHost) {
      LIVE.read.clear()
      resetPlayback()
      Object.assign(PAGE_MEMORY, { mode: 'menu', record: null, queue: [], index: 0, choices: [], pending: [] })
      resumeLiveRef.current = Boolean(data.livePlayback)
    }
    adoptSettings(data)
    const legacy=data.project?.legacyMemory||{personaDetails:data.project?.legacyPersonaMemoryCount||0,diaryFiles:0,hasLegacyChapters:false}
    const legacyCount=Number(legacy.personaDetails||0)+Number(legacy.diaryFiles||0)+(legacy.hasLegacyChapters?1:0)
    if(legacyCount>0){const key='gg-route-memory-migration:'+encodeURIComponent(data.project.root);try{if(!localStorage.getItem(key)){noticePush(`发现旧版未归属到路线的资料：人物记忆${legacy.personaDetails||0}条、角色日记${legacy.diaryFiles||0}份${legacy.hasLegacyChapters?'，以及旧章节档':''}。原文件保留，新系统不会猜测归属。`, 'info');localStorage.setItem(key,'1')}}catch{ }}
    applyDisplayMode()
    const ui = data.project?.ui || {}
    if (typeof document !== 'undefined') {
      const rootEl = document.documentElement
      rootEl.style.setProperty('--gg-ui-dialogue', ui.dialogue ? `url("${ui.dialogue}")` : 'none')
      rootEl.style.setProperty('--gg-ui-choice', ui.choice ? `url("${ui.choice}")` : 'none')
      rootEl.style.setProperty('--gg-ui-title', ui.title ? `url("${ui.title}")` : 'none')
    }
    if (allowAutostart && data.autostart && PAGE_MEMORY.surfaceChosen && !(PAGE_MEMORY.mode === 'game' && PAGE_MEMORY.record)) {
      const hasSave = Boolean((data.saves || []).find((slot) => slot.slot === 'quick')?.exists)
      const token = CONTROL.token
      const resumeLive = resumeLiveRef.current && data.livePlayback
      setTimeout(() => {
        if (!isAlive() || !entryMounted.current || !token || CONTROL.token !== token) return
        if (resumeLive || hasSave) continueGame(Boolean(resumeLive))
        else newGame()
      }, 60)
    }
    setMode((cur) => (cur === 'boot' ? 'menu' : cur))
    return data
  }, [adoptSettings])

  const selectCurrentSurface = async () => {
    setEntryBusy(true)
    try {
      if (!await claimControlWindow()) return
      PAGE_MEMORY.surfaceChosen = true
      await loadBoot()
      setHasControl(true)
      setWindowBlocked('')
      setSurfaceChooser(false)
    } catch (error) {
      if (browser && error.code === 'window-token-expired') { window.location.reload(); return }
      setSurfaceChooser(false)
      setWindowBlocked(error.message)
    } finally {
      setEntryBusy(false)
    }
  }

  const selectOtherSurface = async () => {
    const popup = !browser ? window.open('about:blank', '_blank') : null
    setEntryBusy(true)
    try {
      if (browser) {
        await releaseControlWindow()
        lockWindow('已交还控制权。请回到 DSH 面板选择“在 DSH 内游玩”。')
      } else {
        if (!await claimControlWindow()) { popup?.close(); return }
        const result = await api('/standalone/start', {})
        await releaseControlWindow()
        lockWindow('独立网页已打开。请在网页选择“在独立网页游玩”。')
        if (popup) popup.location.replace(result.url)
        else window.location.assign(result.url)
      }
    } catch (error) {
      popup?.close()
      if (error.status === 423) lockWindow(error.message)
      else {
        setSurfaceChooser(false)
        setWindowBlocked(error.message)
      }
    } finally {
      setEntryBusy(false)
    }
  }

  React.useEffect(() => {
    entryMounted.current = true
    setEntryBusy(true)
    const restore = async () => {
      let prior = ''
      if (browser && performance.getEntriesByType('navigation')[0]?.type === 'reload') {
        try { prior = sessionStorage.getItem(CONTROL_KEY) || '' } catch {   }
      }
      if (PAGE_MEMORY.surfaceChosen || prior) {
        if (!await claimControlWindow(prior)) return
        PAGE_MEMORY.surfaceChosen = true
        await loadBoot(() => entryMounted.current)
        if (entryMounted.current) { setHasControl(true); setSurfaceChooser(false) }
      } else if (!browser) {
        await loadBoot(() => entryMounted.current)
      } else {
        setMode('menu')
      }
    }
    restore().catch(error => {
      if (entryMounted.current) lockWindow(error.message)
    }).finally(() => {
      if (entryMounted.current) setEntryBusy(false)
    })
    return () => {
      entryMounted.current = false
      const token = CONTROL.token
      clearInterval(CONTROL.heartbeat)
      CONTROL.heartbeat = null
      CONTROL.token = null
      if (!browser && token) {
        fetch(API + '/window/release', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-galgame-client-version': CLIENT_VERSION, 'x-galgame-window-token': token },
          body: JSON.stringify({ token }),
          keepalive: true,
        }).catch(() => {})
      }
    }
  }, [loadBoot])


  const typingTimerRef = React.useRef(null)
  React.useEffect(() => () => {
    typingTimerRef.current?.()
    clearTimeout(readFlushRef.current)
    PAGE_MEMORY.pending = [...pendingRef.current]
  }, [])
  const startTyping = React.useCallback((rec) => {
    if (typingTimerRef.current) {
      try { typingTimerRef.current() } catch {  }
      typingTimerRef.current = null
    }
    const text = String(rec?.text ?? '')
    setShown(0)
    setTyping(text.length > 0)
    if (!text.length) return undefined
    const cps = Math.max(6, Number(liveGet('GALGAME_TEXT_CPS')) || Number(view.textCps) || 36)
    const step = Math.max(14, Math.round(1000 / cps))
    const startedAt = Date.now()
    const timer = setInterval(() => {
      const elapsed = Date.now() - startedAt
      const chars = Math.min(text.length, Math.floor(elapsed / step) + 1)
      setShown(chars)
      if (chars >= text.length) {
        clearInterval(timer)
        typingTimerRef.current = null
        setTyping(false)
      }
    }, 40)
    const stop = () => {
      clearInterval(timer)
      if (typingTimerRef.current === stop) typingTimerRef.current = null
    }
    typingTimerRef.current = stop
    return stop
  }, [view.textCps])

  const showRecord = React.useCallback((rec, options = {}) => {
    if (!rec) return
    const readKey = historyKey(rec)
    rec = { ...rec, _readAtEntry: LIVE.read.has(readKey) }
    const previous = recordRef.current
    if (options.markRead !== false && previous && previous.turn !== undefined && previous.turn !== null) {
      queueReadKey(historyKey(previous))
    }
    recordRef.current = rec
    setRecord(rec)
    startTyping(rec)
    voice.stop()
    if (rec.bgmUrl) bgm.play(rec.bgmUrl)
    else if (rec.bgm === 0) bgm.play(null)
    if (rec.voiceUrl) voice.play(rec.voiceUrl)
    else voice.playOrFetch?.(rec, () => recordRef.current === rec)
    if (rec.turn !== undefined && rec.turn !== null) {
      const { epoch, project } = LIVE
      const isCurrent = () => epoch === LIVE.epoch && project === LIVE.project
      const onError = error => { if (isCurrent()) reportActionError(error) }
      advanceChainRef.current = cursorWriterRef.current.enqueue({
        cursor: rec.turn, epoch, project, readKey, readAtEntry: rec._readAtEntry,
        voiceReadyAtEntry: Boolean(rec.voiceUrl),
        presentation: choicesRef.current.length ? 'choices' : 'dialogue',
      })
      advanceChainRef.current.catch(onError)
    }
    if (rec.chapter) shownChapter.current = rec.chapter
  }, [bgm, voice, startTyping, reportActionError])

  const loadSaves = React.useCallback(async () => {
    try { const data = await api('/saves'); setSaves(data.saves || []) } catch {  }
  }, [])

  const prefetchRef = React.useRef(false)
  React.useEffect(() => {
    if (inputLocked || mode !== 'game' || endpointAskRef.current || !queue.length) return
    const tail = queue[queue.length - 1]
    const key = JSON.stringify([LIVE.project, LIVE.epoch, tail.path, tail.turn])
    if (prefetchRef.current === key) return
    prefetchRef.current = key
    const epoch = LIVE.epoch
    api('/prefetch', {}, { epoch }).catch(() => {
      if (prefetchRef.current === key) prefetchRef.current = false
    })
  }, [inputLocked, mode, queue, endpointAsk])
  const fetchNext = React.useCallback(async ({ afterChoice = false } = {}) => {
    if (endpointAskRef.current || busyRef.current || nextRequestRef.current) return false
    const request = new AbortController()
    const { epoch, project } = LIVE
    const token = CONTROL.token
    nextRequestRef.current = request
    const isCurrent = () => nextRequestRef.current === request && LIVE.epoch === epoch
      && LIVE.project === project && CONTROL.token === token
    setWriting(true)
    try {
      if (!afterChoice) await flushAdvance()
      if (!isCurrent()) return false
      const data = await getNextBatch(recordRef.current?.turn, { signal: request.signal, epoch, project, windowToken: token, timeoutMs: 15000 })
      if (!isCurrent()) return false
      prefetchRef.current = false
      const beats = data.batch?.beats ?? []
      if (!beats.length) {
        const offered = data.batch?.choices ?? []
        setChoices(offered); choicesRef.current = offered
        if (!offered.length) throw new Error('模型没有返回新剧情拍')
        return false
      }
      setQueue(beats); queueRef.current = beats
      setIndex(0); indexRef.current = 0
      setChoices([]); choicesRef.current = []
      pendingRef.current = data.batch?.choices ?? []
      showRecord(beats[0])
      return true
    } catch (error) {
      if (isCurrent()) {
        setAuto(false); setSkip(false)
        reportActionError(error)
      }
      return false
    } finally {
      if (nextRequestRef.current === request) {
        nextRequestRef.current = null
        setWriting(false)
      }
    }
  }, [flushAdvance, reportActionError, showRecord])

  const advance = React.useCallback(() => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    if (endpointAskRef.current) return
    const curQueue = queueRef.current
    if (!curQueue.length) {
      if (choicesRef.current.length) return
      fetchNext()
      return
    }
    if (typingRef.current && !skip) {
      if (typingTimerRef.current) {
        try { typingTimerRef.current() } catch {  }
      }
      setTyping(false)
      setShown(String(recordRef.current?.text ?? '').length)
      return
    }
    const next = indexRef.current + 1
    if (next < curQueue.length) {
      indexRef.current = next
      setIndex(next)
      showRecord(curQueue[next])
      return
    }
    if (pendingRef.current.length) {
      setChoices(pendingRef.current); choicesRef.current = pendingRef.current; pendingRef.current = []
      return
    }
    if (choicesRef.current.length) return
    fetchNext()
  }, [fetchNext, showRecord, skip])

  React.useEffect(() => {
    if (hasControl && !windowBlocked && mode==='game' && record && !typing && String(record.text??'').length <= shown) queueReadKey(historyKey(record))
  }, [hasControl,windowBlocked,mode,record,typing,shown,queueReadKey])
  React.useEffect(() => {
    if (!hasControl) { voice.stop(); bgm.play(null) }
    else if (mode === 'menu') { voice.stop(); bgm.play(boot?.project?.titleBgmUrl || null) }
  }, [hasControl,mode,boot?.project?.titleBgmUrl])

  React.useEffect(() => {
    if (inputLocked || !auto || typing || busy || writing || choices.length || overlay || mode !== 'game') return
    const text = String(record?.text ?? '')
    const skipRead = String(liveGet('GALGAME_SKIP_READ') || '0') === '1'
    const isRead = Boolean(record && (record._readAtEntry ?? LIVE.read.has(historyKey(record))))
    const delay = skipRead && isRead ? 220 : Math.max(900, Math.min(4200, text.length * 90))
    const timer = setTimeout(() => advance(), delay)
    return () => clearTimeout(timer)
  }, [inputLocked, auto, typing, busy, writing, choices, overlay, mode, record, advance])

  React.useEffect(() => {
    if (inputLocked || !skip || writing || mode !== 'game' || overlay) return
    const skipUnread = String(liveGet('GALGAME_SKIP_UNREAD') || '0') === '1'
    const isRead = Boolean(record && (record._readAtEntry ?? LIVE.read.has(historyKey(record))))
    if (!skipUnread && !isRead) return
    if (typing) {
      if (typingTimerRef.current) {
        try { typingTimerRef.current() } catch {  }
      }
      setTyping(false)
      setShown(String(record?.text ?? '').length)
      return
    }
    const timer = setTimeout(() => advance(), 60)
    return () => clearTimeout(timer)
  }, [inputLocked, skip, typing, writing, mode, overlay, record, advance])


  const captureThumb = React.useCallback(async (rec) => {
    if (!rec) return null
    try {
      const canvas = document.createElement('canvas')
      canvas.width = 484
      canvas.height = 254
      const g = canvas.getContext('2d')
      if (!g) return null
      const tone = timeTone(rec.scene)
      const grad = g.createLinearGradient(0, 0, 0, 254)
      if (tone === 'dusk') { grad.addColorStop(0, '#f2a878'); grad.addColorStop(0.5, '#c1749b'); grad.addColorStop(1, '#4a3d74') }
      else if (tone === 'night') { grad.addColorStop(0, '#131b33'); grad.addColorStop(0.5, '#222d55'); grad.addColorStop(1, '#382b52') }
      else { grad.addColorStop(0, '#cfe6f7'); grad.addColorStop(0.5, '#e8f1ea'); grad.addColorStop(1, '#f8e8d3') }
      g.fillStyle = grad
      g.fillRect(0, 0, 484, 254)
      if (rec.sceneUrl) {
        try {
          const img = new Image()
          img.src = rec.sceneUrl
          await Promise.race([
            new Promise((resolve) => { img.onload = resolve; img.onerror = resolve }),
            new Promise((resolve) => setTimeout(resolve, 3000)),
          ])
          if (img.width && img.height) {
            const scale = Math.max(484 / img.width, 254 / img.height)
            const w = img.width * scale
            const hh = img.height * scale
            g.drawImage(img, (484 - w) / 2, (254 - hh) / 2, w, hh)
          }
        } catch {  }
      }
      g.fillStyle = 'rgba(255,252,246,.94)'
      g.fillRect(0, 254 - 78, 484, 78)
      g.fillStyle = '#805316'
      g.font = '600 14px "Noto Serif SC", "Songti SC", serif'
      g.fillText(String(rec.chapter || '').slice(0, 22), 14, 254 - 48)
      g.fillStyle = '#242a32'
      g.font = '13px "Noto Serif SC", "Songti SC", serif'
      g.fillText(String(rec.text || '').slice(0, 34), 14, 254 - 24)
      return canvas.toDataURL('image/png')
    } catch {
      return null
    }
  }, [])


  const beginPlayback = React.useCallback((data) => {
    resumeLiveRef.current = false
    cancelNext()
    cursorWriterRef.current.reset()
    const beats = data?.batch?.beats ?? []
    const ahead = Array.isArray(data?.ahead) ? data.ahead : []
    prefetchRef.current = false
    voice.stop()
    bgm.play(null)
    setAuto(false); setSkip(false)
    setMode('game')
    setOverlay(null)
    setStartOpen(false)
    setChoices(data?.choices ?? []); choicesRef.current = data?.choices ?? []
    pendingRef.current = []
    if (beats.length) {
      setQueue(beats); queueRef.current = beats
      setIndex(0); indexRef.current = 0
      pendingRef.current = data.batch?.choices ?? []
      showRecord(beats[0], { markRead: false, quietChapter: true })
    } else if (ahead.length) {
      pendingRef.current = ahead[ahead.length - 1]?.choices ?? []
      setQueue(ahead); queueRef.current = ahead
      setIndex(-1); indexRef.current = -1
      if (data.record) showRecord(data.record, { markRead: false, quietChapter: true })
    } else if (data?.record) {
      setQueue([]); queueRef.current = []
      setIndex(-1); indexRef.current = -1
      showRecord(data.record, { markRead: false, quietChapter: true })
    }
  }, [showRecord])

  const newGame = React.useCallback(async () => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    try {
      const data = await runLoading('开始游戏', ['读取舞台', '写第一拍', '准备必需素材和语音'], () =>
        api('/prepare', { mode: 'restart' }, { timeoutMs: 600000 }))
      if (data?.ready === false) return false
      beginPlayback(data)
      loadSaves()
    } catch (e) { reportActionError(e) }
  }, [beginPlayback, loadSaves, runLoading])

  const regenerate = React.useCallback(async () => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    try {
      setStartOpen(false)
      const data = await runLoading('重新生成', ['清空进度', '读取舞台', '写第一拍', '准备必需素材和语音'], async () => {
        await api('/wipe', {})
        cursorWriterRef.current.reset()
        setSaves([])
        return api('/prepare', { mode: 'new' }, { timeoutMs: 600000 })
      })
      if (data?.ready === false) return false
      beginPlayback(data)
      loadSaves()
    } catch (e) { reportActionError(e) }
  }, [beginPlayback, loadSaves, runLoading])

  const chooseEntryAgain = React.useCallback(() => {
    if (!busyRef.current) setSurfaceChooser(true)
  }, [])

  const continueGame = React.useCallback(async (preferLive) => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    try {
      const data = await runLoading('继续游戏', ['读取存档', '准备后续', '准备语音'], () =>
        api('/prepare', { mode: preferLive === true || (preferLive !== false && resumeLiveRef.current && boot?.livePlayback) ? 'live' : 'continue' }, { timeoutMs: 180000 }))
      beginPlayback(data)
    } catch (e) { reportActionError(e) }
  }, [beginPlayback, boot?.livePlayback, runLoading])

  const choose = React.useCallback(async choiceIndex => {
    if (busyRef.current || endpointAskRef.current) return false
    const turn = recordRef.current?.turn
    const scope = JSON.stringify([CONTROL.token, LIVE.project, LIVE.epoch, turn, choiceIndex])
    if (choiceIntent.current?.scope !== scope) {
      choiceIntent.current = { scope, operation: { index: choiceIndex, turn,
        operationId: operationId() } }
    }
    const { operation } = choiceIntent.current
    const options = { windowToken: CONTROL.token, project: LIVE.project, epoch: LIVE.epoch }
    setBusy(true); setBusyText('正在确认选择')
    try {
      await flushAdvance()
      const result = await confirmRequest('/choose', operation, options)
      if (result.choiceReadKey) LIVE.read.add(result.choiceReadKey)
      choiceIntent.current = null
      setChoices([]); choicesRef.current = []
      setQueue([]); queueRef.current = []
      pendingRef.current = []
      if (String(liveGet('GALGAME_SKIP_CLEAR_ON_CHOICE') || 'clear') !== 'keep') setSkip(false)
      if (String(liveGet('GALGAME_AUTO_CLEAR_ON_CHOICE') || 'clear') !== 'keep') setAuto(false)
    } catch (error) {
      setAuto(false); setSkip(false)
      reportActionError(error)
      return false
    } finally {
      setBusy(false)
    }
    return fetchNext({ afterChoice: true })
  }, [fetchNext, flushAdvance, reportActionError, setBusy])

  const saveTo = React.useCallback(async (slot) => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    if (slot.slot === 'auto') { say('自动存档在每批剧情后由系统写入'); return }
    setBusy(true); setBusyText('正在写存档')
    try {
      const snapshot = recordRef.current
      const thumbImage = await captureThumb(snapshot)
      const thumb = {
        chapter: snapshot?.chapter || boot?.project?.title || '',
        text: String(snapshot?.text || '').slice(0, 40),
        scene: snapshot?.scene || '',
      }
      const cursor = snapshot?.turn ?? 0
      await flushAdvance()
      const data = await api('/save', { slot: slot.slot, cursor, thumb, thumbImage }, { timeoutMs: 20000 })
      setSaves(data.saves || [])
      setOverlay(null)
      say(slot.slot === 'quick' ? '已快速保存' : `已保存到槽位 ${slot.slot}`)
      return true
    } catch (e) { reportActionError(e); return false } finally { setBusy(false) }
  }, [boot, captureThumb, say])

  const manageSlot = React.useCallback(async (intent) => {
    if (busyRef.current) return false
    setBusy(true)
    try { const data = await api('/slots/manage', intent); setSaves(data.saves || []); say('存档管理已完成'); return true }
    catch (error) { reportActionError(error); return false }
    finally { setBusy(false) }
  }, [say])

  const loadFrom = React.useCallback(async (slot) => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    cancelNext()
    setBusy(true); setBusyText('正在读取存档')
    try {
      await flushAdvance().catch(() => {})
      const data = await api('/load', { slot: slot.slot, prepare: true })
      cursorWriterRef.current.reset()
      setMode('game'); setOverlay(null)
      const ahead = Array.isArray(data.ahead) ? data.ahead : []
      setQueue(ahead); queueRef.current = ahead
      setIndex(-1); indexRef.current = -1
      setChoices(data.choices ?? []); choicesRef.current = data.choices ?? []
      pendingRef.current = ahead[ahead.length - 1]?.choices ?? []
      prefetchRef.current = false
      voice.stop(); bgm.play(null)
      setAuto(false); setSkip(false)
      if (data.record) showRecord(data.record, { markRead: false, quietChapter: true })
      say(`已读取${slotLabelClient(slot.slot)}`)
      return true
    } catch (e) { reportActionError(e); return false } finally { setBusy(false) }
  }, [say, showRecord])

  const rewind = React.useCallback(async (steps = 1) => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    cancelNext()
    setBusy(true); setBusyText('正在回退')
    try {
      await flushAdvance()
      const data = await api('/rewind', { steps })
      if (!data.record) { say('已经到这一段的最前面了'); return false }
      setChoices(data.choices ?? []); choicesRef.current = data.choices ?? []
      setQueue([]); queueRef.current = []
      pendingRef.current = []
      prefetchRef.current = false
      if (data.record) showRecord(data.record, { markRead: false })
      else say('已经到这一段的最前面了')
    } catch (e) { reportActionError(e) } finally { setBusy(false) }
  }, [say, showRecord])

  const lastChoice = React.useCallback(async () => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    cancelNext()
    setBusy(true); setBusyText('正在回到上一次选择')
    try {
      await flushAdvance()
      const data = await api('/last-choice', {})
      if (!data.record) { say('还没有可返回的选择'); return false }
      setQueue([]); queueRef.current = []
      pendingRef.current = []
      setChoices(data.choices ?? []); choicesRef.current = data.choices ?? []
      showRecord(data.record, { markRead: false })
      say('回到上一次选择')
    } catch (e) { reportActionError(e) } finally { setBusy(false) }
  }, [say, showRecord])

  const openHistory = React.useCallback(async () => {
    try {
      const [log, fav] = await Promise.all([api('/records?limit=300'), api('/favorite')])
      setRecords(log.records || [])
      setFavorites(new Set((fav.list || []).map((item) => item.key)))
      setOverlay('history')
    } catch (e) { reportActionError(e) }
  }, [])

  const openDiary = React.useCallback(async (tab = 'diary') => {
    setOverlayTab(tab); setOverlay('diary')
    try {
      if (tab === 'chapter') {
        const data = await api('/chapters')
        setChapters(data.chapters || null)
        return
      }
      const data = await api('/diary')
      const list = data.list || []
      setDiaryList(list)
      const first = list[0]?.name || ''
      setDiaryName(first)
      if (first) {
        const entries = await api('/diary?name=' + encodeURIComponent(first))
        setDiaryEntries(entries.entries || [])
      }
    } catch (e) { reportActionError(e) }
  }, [])

  const selectDiary = React.useCallback(async (name) => {
    setDiaryName(name)
    try {
      const data = await api('/diary?name=' + encodeURIComponent(name))
      setDiaryEntries(data.entries || [])
    } catch (e) { reportActionError(e) }
  }, [])

  const openSaves = React.useCallback(async (kind) => {
    await loadSaves()
    setOverlay(kind)
  }, [loadSaves])

  const applySettings = React.useCallback(async (patch, revision = settingsRevision.current) => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    cancelNext()
    setBusy(true); setBusyText('正在保存设置')
    try {
      const clean = {}
      for (const [key, value] of Object.entries(patch ?? {})) {
        if (String(value) === '********') continue
        clean[key] = value
      }
      await flushAdvance().catch(reportActionError)
      const data = await api('/options', { patch: clean, revision }, { timeoutMs: 20000 })
      prefetchRef.current = false
      adoptSettings(data.bootstrap)
      say(`已保存 ${data.changed.length} 项设置`)
      return true
    } catch (error) {
      reportActionError(error)
      if (error.code === 'settings-conflict') {
        try { adoptSettings(await api('/bootstrap')) } catch (refreshError) { reportActionError(refreshError) }
      }
      return false
    } finally { setBusy(false) }
  }, [adoptSettings, flushAdvance, reportActionError, say])

  const openProject = React.useCallback(async (root) => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    if (!root) return
    cancelNext()
    setBusy(true); setBusyText('正在打开作品')
    try {
      const data = await api('/open', { root })
      LIVE.read = new Set(data.readKeys || [])
      cursorWriterRef.current.reset()
      adoptSettings(data)
      prefetchRef.current = false
      pendingRef.current = []; choicesRef.current = []; setChoices([])
      voice.stop(); bgm.play(null)
      setAuto(false); setSkip(false)
      setMode('menu'); setOverlay(null)
      setQueue([]); queueRef.current = []
      setRecord(null)
      say('已切换作品')
    } catch (e) { reportActionError(e) } finally { setBusy(false) }
  }, [say])

  const wipe = React.useCallback(async () => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    cancelNext()
    setBusy(true); setBusyText('正在清空进度')
    try {
      await api('/wipe', {})
      cursorWriterRef.current.reset()
      prefetchRef.current = false
      pendingRef.current = []; choicesRef.current = []; setChoices([])
      recordRef.current = null; setRecord(null)
      setBoot(current => current && { ...current, livePlayback: false })
      voice.stop(); bgm.play(null)
      setAuto(false); setSkip(false)
      setSaves([])
      setMode('menu'); setOverlay(null)
      setQueue([]); queueRef.current = []
      say('已清空本作进度')
    } catch (e) { reportActionError(e) } finally { setBusy(false) }
  }, [say])

  const toggleFav = React.useCallback(async () => {
    if (!recordRef.current?.is_speech) { say('这一拍没有可收藏的语音'); return }
    try {
      const data = await api('/voice-fav', { record: recordRef.current })
      setFavList(data.list || [])
      setFaved(Boolean(data.faved))
      say(data.available === false ? '当前语音尚未准备好，稍后再收藏' : data.faved ? '已收藏当前语音' : '已取消当前语音收藏')
    } catch (e) { reportActionError(e) }
  }, [say])

  const openVoiceFavorites = React.useCallback(async () => {
    try { const data = await api('/voice-fav'); setFavList(data.list || []); setFavOpen(true) } catch (error) { reportActionError(error) }
  }, [])

  const removeFav = React.useCallback(async (index) => {
    try {
      const data = await api('/voice-fav', { action: 'remove', index })
      setFavList(data.list || [])
    } catch (e) { reportActionError(e) }
  }, [])

  const toggleLineFav = React.useCallback(async (record) => {
    try {
      const data = await api('/favorite', { record })
      setFavorites(new Set((data.list || []).map((item) => item.key)))
      say(data.favorited ? '已收藏这一句' : '已取消收藏')
    } catch (error) { reportActionError(error) }
  }, [say])

  const jumpToLine = React.useCallback(async (record) => {
    if (busyRef.current) { say('正在处理上一项操作，请稍候'); return false }
    cancelNext()
    setBusy(true); setBusyText('正在回到这一句')
    try {
      await flushAdvance()
      const data = await api('/jump', { turn: record.turn })
      setOverlay(null)
      const ahead = Array.isArray(data.ahead) ? data.ahead : []
      setQueue(ahead); queueRef.current = ahead
      setIndex(-1); indexRef.current = -1
      setChoices(data.choices ?? []); choicesRef.current = data.choices ?? []
      pendingRef.current = ahead[ahead.length - 1]?.choices ?? []
      prefetchRef.current = false
      voice.stop(); bgm.play(null)
      if (data.record) showRecord(data.record, { markRead: false })
    } catch (error) { reportActionError(error) } finally { setBusy(false) }
  }, [showRecord])

  const replayLine = React.useCallback((record) => {
    if (record?.voiceUrl) voice.play(record.voiceUrl)
  }, [voice])

  const playFav = React.useCallback((item) => {
    if (item?.voice) voice.play('/galgame/asset/' + String(item.voice).split('/').map(encodeURIComponent).join('/'))
  }, [voice])

  const liveState = React.useRef({})
  liveState.current = {
    mode, overlay, startOpen, favOpen, busy, choices, uiHidden, inputLocked, record: recordRef.current,
    actions: {
      advance, openSaves, saveTo, loadFrom, rewind, openHistory,
      setOverlay, setFavOpen, setUiHidden, setMode, setAuto, setSkip, toggleFullscreen,
      voice, toggleFav,
    },
  }

  React.useEffect(() => {
    const pressed = new Set()
    let ctrlTimer = null
    const stopCtrl = () => {
      if (ctrlTimer) { clearInterval(ctrlTimer); ctrlTimer = null }
      LIVE.ctrlHeld = false
      bgm.syncVolume()
    }
    const startCtrl = () => {
      if (ctrlTimer) return
      LIVE.ctrlHeld = true
      bgm.syncVolume()
      const scope = String(liveGet('GALGAME_CTRL_SCOPE') || 'read')
      ctrlTimer = setInterval(() => {
        const cur = liveState.current
        if (cur.inputLocked) { stopCtrl(); return }
        if (cur.mode !== 'game' || cur.overlay || cur.startOpen || cur.busy || cur.choices.length) return
        if (scope === 'read' && cur.record && !(cur.record._readAtEntry ?? LIVE.read.has(historyKey(cur.record)))) { stopCtrl(); return }
        cur.actions.advance()
      }, 420)
    }
    const fire = (key) => {
      const cur = liveState.current
      const act = cur.actions
      switch (key) {
        case 'GALGAME_KEY_SAVE':
          if (cur.mode === 'game' && !cur.overlay) act.openSaves('save')
          break
        case 'GALGAME_KEY_LOAD':
          if (cur.mode === 'game' && !cur.overlay) act.openSaves('load')
          break
        case 'GALGAME_KEY_QUICKSAVE':
          if (cur.mode === 'game') act.saveTo({ slot: 'quick' })
          break
        case 'GALGAME_KEY_QUICKLOAD':
          if (cur.mode === 'game') act.loadFrom({ slot: 'quick' })
          break
        case 'GALGAME_KEY_SETTINGS':
          if (cur.mode === 'game') act.setOverlay('settings')
          break
        case 'GALGAME_KEY_FULLSCREEN':
          act.toggleFullscreen()
          break
        case 'GALGAME_KEY_ADVANCE':
          if (cur.mode === 'game' && !cur.overlay && !cur.startOpen && !cur.busy && !cur.choices.length) {
            if (cur.uiHidden) act.setUiHidden(false)
            else act.advance()
          }
          break
        case 'GALGAME_KEY_AUTO':
          if (cur.mode === 'game') act.setAuto((v) => !v)
          break
        case 'GALGAME_KEY_SKIP':
          if (cur.mode === 'game') act.setSkip((v) => !v)
          break
        case 'GALGAME_KEY_HISTORY':
          if (cur.mode === 'game') act.openHistory()
          break
        case 'GALGAME_KEY_HISTORY_PREV': {
          const list = document.querySelector('.gg-log-list')
          if (list) list.scrollBy({ top: -Math.round(list.clientHeight * 0.8), behavior: 'smooth' })
          break
        }
        case 'GALGAME_KEY_HISTORY_NEXT': {
          const list = document.querySelector('.gg-log-list')
          if (list) list.scrollBy({ top: Math.round(list.clientHeight * 0.8), behavior: 'smooth' })
          break
        }
        case 'GALGAME_KEY_BACK':
          if (cur.mode === 'game') act.rewind(1)
          break
        case 'GALGAME_KEY_REWIND':
          if (cur.mode === 'game') act.rewind(5)
          break
        case 'GALGAME_KEY_TITLE':
          if (cur.mode === 'game') { act.setOverlay(null); act.setMode('menu') }
          break
        case 'GALGAME_KEY_HIDE':
          if (cur.mode === 'game') act.setUiHidden(true)
          break
        case 'GALGAME_KEY_VOICE_REPLAY': {
          const rec = cur.record
          act.voice.playOrFetch(rec, () => liveState.current.record === rec, true)
          break
        }
        case 'GALGAME_KEY_VOICE_FAV':
          if (cur.mode === 'game') act.toggleFav()
          break
        default:
          break
      }
    }
    const down = (event) => {
      if (liveState.current.inputLocked) return
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      const key = normalizeKey(event)
      if (key === 'Space' && !Object.entries(LIVE.bindings).some(([k,v])=>k!=='GALGAME_KEY_ADVANCE'&&v==='Space') && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        const cur = liveState.current
        if (cur.mode === 'game' && !cur.overlay && !cur.startOpen && !cur.busy && !cur.choices.length) { event.preventDefault(); cur.actions.advance() }
        return
      }
      pressed.add(key)
      if (key === 'Escape') {
        const cur = liveState.current
        if (cur.favOpen) { event.preventDefault(); cur.actions.setFavOpen(false); return }
        if (cur.overlay) { event.preventDefault(); cur.actions.setOverlay(null); return }
        if (cur.mode === 'game') { event.preventDefault(); cur.actions.setUiHidden((v) => !v); return }
      }
      if (key === 'Ctrl' && liveGet('GALGAME_KEY_CTRL')) {
        event.preventDefault()
        startCtrl()
        return
      }
      const combo = [...pressed]
        .filter((k) => k !== 'Shift' && k !== 'Alt' && k !== 'Meta')
        .sort()
        .join('+')
      const hit = Object.entries(LIVE.bindings).find(([, value]) => String(value) === combo)
      if (!hit) return
      event.preventDefault()
      fire(hit[0])
    }
    const up = (event) => {
      const key = normalizeKey(event)
      pressed.delete(key)
      if (key === 'Ctrl') stopCtrl()
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    const blur = () => { pressed.clear(); stopCtrl() }
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
      stopCtrl()
    }
  }, [])

  React.useEffect(() => {
    const seconds = Number(liveGet('GALGAME_HIDE_CURSOR') || 0)
    if (!seconds) {
      document.body.style.cursor = ''
      return undefined
    }
    let timer = null
    const reset = () => {
      document.body.style.cursor = ''
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { document.body.style.cursor = 'none' }, seconds * 1000)
    }
    reset()
    window.addEventListener('mousemove', reset)
    return () => {
      window.removeEventListener('mousemove', reset)
      if (timer) clearTimeout(timer)
      document.body.style.cursor = ''
    }
  }, [boot?.settings])


  const quickActions = {
    save: () => openSaves('save'),
    load: () => openSaves('load'),
    quickSave: () => saveTo({ slot: 'quick' }),
    quickLoad: () => loadFrom({ slot: 'quick' }),
    settings: () => setOverlay('settings'),
    lastChoice: () => lastChoice(),
    rewindMany: () => rewind(5),
    back: () => rewind(1),
    history: () => openHistory(),
    auto: () => setAuto((v) => !v),
    skip: () => setSkip((v) => !v),
    replay: () => {
      const current = recordRef.current
      voice.playOrFetch(current, () => recordRef.current === current)
    },
    fav: () => toggleFav(),
    hide: () => setUiHidden(true),
    fullscreen: () => toggleFullscreen(),
  }

  const hasSave = (resumeLiveRef.current && boot?.livePlayback) || Boolean((saves || []).find((s) => s.slot === 'quick')?.exists)
  const playerName = (boot?.project?.cast || []).find((c) => c.player)?.name ?? '我'
  const showDialogue = mode === 'game' && record && !uiHidden && !choices.length && !overlay
  const showChoices = mode === 'game' && choices.length > 0 && !overlay && !startOpen && !favOpen
  const fontCss = boot?.project?.font?.url
    ? `@font-face{font-family:'GalGameFont';src:url('${boot.project.font.url}');font-display:swap}`
      + ".gg-text,.gg-menu-title,.gg-chapter,.gg-chapter-card strong,.gg-slot-title{font-family:'GalGameFont','Noto Serif SC','Songti SC',serif}"
    : ''

  return h(
    'div',
    {
      className: 'gg-root',
      ref: rootRef,
      onContextMenu: (event) => event.preventDefault(),
    },
    h('style', { key: 'gg-css', nonce: browser?.styleNonce }, CSS + fontCss),
    h('div', { className: 'gg-play-surface', ref: element => { if (element) element.inert = inputLocked } },
    h('audio', { ref: bgm.ref, loop: true, preload: 'auto', style: { display: 'none' } }),
    h('audio', { ref: voice.ref, preload: 'auto', style: { display: 'none' } }),

    mode === 'game' ? h(Stage, { record, uiHidden, framing: boot?.framing, doctorOn: boot?.doctorOn, onFrame: saveFrame }) : null,
    mode === 'game'
      ? h('div', {
        className: 'gg-stage',
        style: { cursor: 'default' },
        onClick: () => {
          if (inputLocked) return
          if (uiHidden) { setUiHidden(false); return }
          if (!choices.length && !overlay && !startOpen && !favOpen && !busy) advance()
        },
      })
      : null,



    showDialogue
      ? h(Dialogue, {
        record, shown, typing, onAdvance: advance,
        bar: h(QuickBar, { actions: quickActions, state: { auto, skip, faved } }),
      })
      : null,
    showChoices ? h(Choices, { choices, record, onChoose: choose, disabled: busy }) : null,



    mode === 'menu'
      ? h(MainMenu, {
        project: boot?.project,
        hasSave,
        mode: boot?.mode,
        model: boot?.model,
        busy,
        onNew: () => setStartOpen(true),
        onContinue: continueGame,
        onLoad: () => openSaves('load'),
        onSettings: () => setOverlay('settings'),
        onAbout: () => setOverlay('about'),
        onReselect: chooseEntryAgain,
      })
      : null,

    toast ? h(Toast, { text: toast }) : null,
    startOpen
      ? h(StartChoice, {
        busy,
        onCancel: () => setStartOpen(false),
        onRegenerate: regenerate,
        onRestart: () => { setStartOpen(false); return newGame() },
      })
      : null,

    favOpen ? h(VoiceFavOverlay, { list: favList, onPlay: playFav, onRemove: removeFav, onClose: () => setFavOpen(false) }) : null,

    overlay === 'save' || overlay === 'load'
      ? h(SaveOverlay, {
        saves,
        mode: overlay,
        busy,
        onPick: overlay === 'save' ? saveTo : loadFrom,
        onSave: saveTo, onLoad: loadFrom, onManage: manageSlot,
        inGame: mode === 'game', onFavorites: openVoiceFavorites,
        onHome: () => { setOverlay(null); setMode('menu') },
        onSwitch: (next) => setOverlay(next),
        onClose: () => setOverlay(null),
      })
      : null,

    overlay === 'history'
      ? h(HistoryOverlay, {
        records,
        favorites,
        playerName,
        playerSprite: Boolean(boot?.project?.playerSprite),
        onJump: jumpToLine,
        onReplay: replayLine,
        onFav: toggleLineFav,
        onClose: () => setOverlay(null),
      })
      : null,

    overlay === 'diary'
      ? h(DiaryOverlay, {
        list: diaryList, entries: diaryEntries, activeName: diaryName,
        onSelect: selectDiary, chapters, tab: overlayTab,
        onTab: (tab) => openDiary(tab), onClose: () => setOverlay(null),
      })
      : null,

    overlay === 'settings'
      ? h(SettingsOverlay, {
        bootstrap: { ...boot, saves }, busy,
        onDeleteQuick: () => manageSlot({ action: 'delete', slot: 'quick' }), onFavorites: openVoiceFavorites, onReselectEntry: chooseEntryAgain,
        onApply: applySettings, onOpenProject: openProject, onWipe: wipe,
        onClose: () => setOverlay(null),
        inGame: mode === 'game',
        onBackToMenu: () => { setOverlay(null); setMode('menu') },
        onBackToGame: () => setOverlay(null),
      })
      : null,

    overlay === 'about' ? h(AboutOverlay, { bootstrap: boot, onClose: () => setOverlay(null) }) : null,

    uiHidden && mode === 'game'
      ? h('div', { style: { position: 'absolute', left: 0, right: 0, bottom: 20, textAlign: 'center', fontSize: 11, letterSpacing: '.3em', color: 'var(--gg-ui-ink)', textShadow: '0 1px 4px #fff, 0 0 8px #fff', pointerEvents: 'none' } }, '点击任意处恢复界面')
      : null,

    LIVE.audio.isNotifyEnabled === false ? null : h('div', { className: 'gg-notices' },
      notices.map((n) => h('div', { key: n.id, className: cx('gg-notice', 'gg-notice-' + (n.tone || 'info')) }, n.text)),
    ),
    ),
    surfaceChooser && !windowBlocked ? h(SurfaceChooser, {
      busy: busy || entryBusy,
      onStay: hasControl ? () => setSurfaceChooser(false) : selectCurrentSurface,
      onOther: selectOtherSurface,
      onClose: hasControl ? () => setSurfaceChooser(false) : null,
    }) : null,
    windowBlocked ? h(WindowLocked, {
      message: windowBlocked,
      onRetry: () => { setWindowBlocked(''); setSurfaceChooser(true) },
    }) : null,
    mode === 'boot' ? h(LoadingVeil, { text: '正在准备舞台' }) : null,
    loading ? h(LoadingCurtain, { ...loading }) : null,
    busy && busyVisible && !loading ? h(LoadingVeil, { text: busyText || '处理中' }) : null,
  )
}

function slotLabelClient(slot) {
  if (slot === 'auto') return '自动存档'
  if (slot === 'quick') return '快速存档'
  const n = Number(slot)
  return Number.isInteger(n) && n >= 1 && n <= 80 ? `${String(Math.ceil(n / 8)).padStart(3, '0')}-${(n - 1) % 8 + 1}` : String(slot)
}


function PanelIcon({ size, active }) {
  const edge = typeof size === 'number' && size > 0 ? size : 20
  return h(
    'svg',
    { viewBox: '0 0 64 64', width: edge, height: edge, role: 'img', 'aria-hidden': true, style: { display: 'block', opacity: active ? 1 : 0.86 } },
    h('defs', null,
      h('linearGradient', { id: 'gg-panel-sky', x1: '0', y1: '0', x2: '0', y2: '1' },
        h('stop', { offset: '0', stopColor: '#f7b7c8' }),
        h('stop', { offset: '0.55', stopColor: '#c9a2d8' }),
        h('stop', { offset: '1', stopColor: '#6f7bb6' }),
      ),
    ),
    h('rect', { x: 2, y: 2, width: 60, height: 60, rx: 14, fill: 'url(#gg-panel-sky)' }),
    h('path', {
      d: 'M12 18h40a5 5 0 0 1 5 5v16a5 5 0 0 1-5 5H30l-9 8v-8h-9a5 5 0 0 1-5-5V23a5 5 0 0 1 5-5z',
      fill: '#fffaf6', stroke: '#2b2a3a', strokeWidth: 2.4, strokeLinejoin: 'round',
    }),
    h('circle', { cx: 22, cy: 31, r: 3.2, fill: '#d2587d' }),
    h('circle', { cx: 32, cy: 31, r: 3.2, fill: '#8a6fb5' }),
    h('circle', { cx: 42, cy: 31, r: 3.2, fill: '#4f7fb8' }),
  )
}

const LOCALE_DICTS = {
  zh: {
    panel: 'Galgame',
    'meta.title': 'Galgame 引擎',
  },
  en: {
    panel: 'Galgame',
    'meta.title': 'Galgame Engine',
  },
}

function registerLocale(ctx) {
  if (typeof ctx.locale?.register !== 'function') return () => {}
  try {
    const dispose = ctx.locale.register(NS, LOCALE_DICTS)
    return typeof dispose === 'function' ? dispose : () => {}
  } catch (error) {
    const disposers = []
    for (const [locale, dict] of Object.entries(LOCALE_DICTS)) {
      try {
        const dispose = ctx.locale.register(NS, locale, dict)
        if (typeof dispose === 'function') disposers.push(dispose)
      } catch {  }
    }
    if (disposers.length) {
      return () => { for (const dispose of disposers) dispose() }
    }
    throw error
  }
}

function apply(ctx) {
  ctx.effect(() => {
    try {
      return registerLocale(ctx)
    } catch (error) {
      console.warn('[galgame] locale registration failed; using literal labels', error)
      return () => {}
    }
  }, 'galgame: locale')

  installTaskNotifier(ctx)
  try {
    if (ctx.layout) {
      globalThis.__ggLayout = ctx.layout
      if (ctx.layout.panelInfo?.subscribe && typeof ctx.layout.selectPanel === 'function') {
        let keepTimer = null
        let previousPanel = ctx.layout.panelInfo.getSnapshot?.()?.activePanelId ?? null
        panelLog('panel-init', { activePanelId: previousPanel, keep: liveGet('GALGAME_KEEP_PANEL') })
        const unsubscribe = ctx.layout.panelInfo.subscribe((info) => {
          const activePanelId = info?.activePanelId ?? null
          if (activePanelId !== previousPanel) {
            panelLog('panel-switch', { from: previousPanel, to: activePanelId, keep: liveGet('GALGAME_KEEP_PANEL'), playing: Boolean(globalThis.__ggPlaying) })
            previousPanel = activePanelId
          }
          if (String(liveGet('GALGAME_KEEP_PANEL') || '0') !== '1') return
          const fallback = PAGE_MEMORY.mode === 'game'
          const shouldReturn = Boolean(globalThis.__ggPlaying) || fallback
          if (!shouldReturn) return
          if (activePanelId === PANEL_ID) return
          if (keepTimer) clearTimeout(keepTimer)
          keepTimer = setTimeout(() => {
            keepTimer = null
            if (!(PAGE_MEMORY.mode === 'game')) return
            panelLog('panel-return', { to: PANEL_ID })
            try { ctx.layout.selectPanel(PANEL_ID) } catch (error) { panelLog('panel-return-failed', { message: String(error?.message ?? error) }) }
          }, 400)
        })
        ctx.effect(() => () => {
          if (keepTimer) { clearTimeout(keepTimer); keepTimer = null }
          try { if (typeof unsubscribe === 'function') unsubscribe() } catch {  }
        }, 'galgame: keep panel')
      }
    }
  } catch {   }

  if (typeof ctx.slots?.register !== 'function') {
    console.warn('[galgame] this Harness release exposes no slots service; the panel is not registered')
    return
  }

  const label = () => {
    try {
      const text = ctx.locale?.bind?.(NS)?.('panel')
      if (typeof text === 'string' && text.length > 0 && text !== 'panel') return text
    } catch {  }
    return 'Galgame'
  }

  const mount = (slot, register) => {
    try {
      if (typeof ctx.slots.inject === 'function') ctx.slots.inject(slot, register)
      else register()
    } catch {
      try { register() } catch {  }
    }
  }
  mount('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 30, label, locale: NS }, PanelIcon),
  )
  mount('main', () =>
    ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, GalgamePage),
  )
}

apply.css = CSS


    if (browser) return { Page: GalgamePage }
    return { inject: ['slots', 'locale'], apply }
  },
})

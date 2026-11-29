import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ASSET_PREFIX, BUILTIN_PREFIX, serveAsset } from './web-assets.js'

const MAX_BODY = 4 * 1024 * 1024
const STATIC_FILES = new Map([
  ['/client.js', 'client.js'],
  ['/standalone-ui.js', 'standalone-ui.js'],
  ['/standalone-react.js', 'vendor/standalone-react.js'],
  ['/standalone.css', 'standalone.css'],
])

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.statusCode = status
  res.setHeader('content-type', type)
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(data)
}

function json(res, status, data) {
  send(res, status, JSON.stringify(data))
}

async function readBody(req) {
  let bytes = 0
  const chunks = []
  for await (const part of req) {
    bytes += part.length
    if (bytes > MAX_BODY) throw new Error('请求体过大')
    chunks.push(part)
  }
  if (!chunks.length) return {}
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('请求体必须是 JSON 对象')
  return data
}

export function createStandaloneServer({
  root, saveDir, packageDir, port = 3081, dispatch, logError, windowControl,
  claimWindow = (token, resumeToken) => windowControl.claim(token, 'web', resumeToken),
  releaseWindow = (token, surface) => windowControl.release(token, surface),
}) {
  const pageTokens = new Map()
  let server, boundPort = port
  const origin = () => `http://127.0.0.1:${boundPort}`

  async function handler(req, res) {
    const host = String(req.headers.host || '').toLowerCase()
    const localhost = `localhost:${boundPort}`
    if (host !== `127.0.0.1:${boundPort}` && host !== localhost) {
      return json(res, 403, { ok: false, error: '只允许本机访问' })
    }
    const requestOrigin = req.headers.origin
    if (requestOrigin && requestOrigin !== origin() && requestOrigin !== `http://${localhost}`) {
      return json(res, 403, { ok: false, error: '来源不匹配' })
    }
    const url = new URL(req.url, origin())
    const pathname = url.pathname
    if (req.method === 'GET' && pathname === '/') {
      const token = randomUUID() + randomUUID()
      const nonce = randomUUID()
      pageTokens.set(token, Date.now() + 60000)
      for (const [key, expires] of pageTokens) if (expires < Date.now()) pageTokens.delete(key)
      while (pageTokens.size > 256) pageTokens.delete(pageTokens.keys().next().value)
      try {
        const template = await fs.readFile(path.join(packageDir, 'standalone.html'), 'utf8')
        res.setHeader('content-security-policy', `default-src 'self'; script-src 'self'; style-src 'self' 'nonce-${nonce}'; img-src 'self' data:; media-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`)
        send(res, 200, template.replace('__TOKEN__', token).replace('__NONCE__', nonce), 'text/html; charset=utf-8')
      } catch {
        json(res, 500, { ok: false, error: '独立网页资源缺失' })
      }
      return
    }
    const staticFile = STATIC_FILES.get(pathname)
    if (req.method === 'GET' && staticFile) {
      try {
        const data = await fs.readFile(path.join(packageDir, staticFile))
        send(res, 200, data, pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8')
      } catch { json(res, 404, { ok: false, error: '网页资源缺失' }) }
      return
    }
    if (pathname.startsWith(BUILTIN_PREFIX + '/')) {
      return serveAsset(req, res, pathname, { prefix: BUILTIN_PREFIX, root: path.join(packageDir, 'assets'), builtin: true })
    }
    const assetPrefix = pathname.startsWith(ASSET_PREFIX + '/') ? ASSET_PREFIX : '/asset'
    if (pathname.startsWith(assetPrefix + '/')) {
      return serveAsset(req, res, pathname, {
        prefix: assetPrefix,
        root: typeof root === 'function' ? root() : root,
        saveDir: await saveDir?.(),
      })
    }
    if (!pathname.startsWith('/api/')) return json(res, 404, { ok: false, error: '地址不存在' })

    const route = pathname.slice(4)
    const method = req.method || 'GET'
    try {
      if (method !== 'GET' && method !== 'POST') return json(res, 405, { ok: false, error: '不支持此请求方法' })
      const data = method === 'POST' ? await readBody(req) : {}
      const token = String(req.headers['x-galgame-window-token'] || '')
      let result
      if (method === 'POST' && route === '/window/claim') {
        const ticket = String(data.token || '')
        const expires = pageTokens.get(ticket)
        if (!expires || expires < Date.now()) {
          throw Object.assign(new Error('入口网页已过期，请刷新后重试'), { code: 'window-token-expired' })
        }
        pageTokens.delete(ticket)
        try {
          const grant = await claimWindow(ticket, String(data.resumeToken || ''))
          result = { ...grant, token: ticket }
        } catch (error) {
          if (expires > Date.now()) pageTokens.set(ticket, expires)
          throw error
        }
      } else if (method === 'POST' && route === '/window/heartbeat') {
        result = windowControl.heartbeat(token, 'web')
      } else if (method === 'POST' && route === '/window/release') {
        result = await releaseWindow(String(data.token || token), 'web')
      } else {
        windowControl.assert(token, 'web')
        result = await dispatch(route, method, data, url, {
          token, surface: 'web', requestEpoch: req.headers['x-galgame-epoch'],
          requestProject: req.headers['x-galgame-project'], res,
        })
      }
      if (!res.headersSent && !res.destroyed) json(res, 200, { ok: true, data: result })
    } catch (error) {
      await logError?.(error, route)
      if (!res.headersSent && !res.destroyed) json(res, error.status || 400, { ok: false, error: String(error.message || error), code: error.code, details: error.details })
      else if (!res.destroyed) res.destroy()
    }
  }

  return {
    start: () => new Promise((resolve, reject) => {
      if (server?.listening) return resolve({ url: origin(), port: boundPort })
      server = createServer((req, res) => {
        handler(req, res).catch(async error => {
          await logError?.(error, '/standalone')
          if (!res.headersSent) json(res, 500, { ok: false, error: '独立网页请求失败' })
          else res.destroy()
        })
      })
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        boundPort = server.address().port
        resolve({ url: origin(), port: boundPort })
      })
    }),
    close: () => new Promise(resolve => {
      if (!server?.listening) return resolve()
      server.close(() => { server = null; resolve() })
      server.closeAllConnections()
    }),
  }
}

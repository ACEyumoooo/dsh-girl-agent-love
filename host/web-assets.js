import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import path from 'node:path'
import { ALL_SLOTS } from './save-slots.js'

export const ASSET_PREFIX = '/galgame/asset'
export const BUILTIN_PREFIX = '/galgame/builtin'

const THUMBNAILS = new Set(ALL_SLOTS.map(slot => `slot_${slot}.png`))

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  '.gif': 'image/gif', '.svg': 'text/plain',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.ttc': 'font/collection', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
}

function fail(res, status, error) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify({ ok: false, error }))
}

function sensitive(relative, isThumbnail) {
  return (!isThumbnail && /(^|\/)savedata(\/|$)/i.test(relative))
    || /(^|\/)(settings|state|key|options)\.(json|txt)$/i.test(relative)
    || /(^|\/)voice_clones\.json$/i.test(relative)
}

function isWithin(root, file) {
  return file.startsWith(root + path.sep)
}

export async function serveAsset(req, res, pathname, { prefix, root, saveDir, builtin = false }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, '不支持此请求方法')
  if (!root) return fail(res, 404, '作品尚未打开')
  let relative
  try { relative = decodeURIComponent(pathname.slice(prefix.length)).replace(/^\/+/, '') }
  catch { return fail(res, 400, '资源路径无效') }
  const file = path.resolve(root, relative)
  if (!isWithin(path.resolve(root), file)) return fail(res, 403, '路径越界')

  let realRoot, realFile, stat
  try {
    realRoot = await fs.realpath(root)
    realFile = await fs.realpath(file)
    stat = await fs.stat(realFile)
  } catch { return fail(res, 404, '文件不存在') }
  if (!isWithin(realRoot, realFile)) return fail(res, 403, '路径越界')
  if (!stat.isFile()) return fail(res, 404, '不是文件')

  const extension = path.extname(realFile).toLowerCase()
  if (!builtin) {
    const isThumbnail = Boolean(saveDir && path.dirname(realFile) === saveDir && THUMBNAILS.has(path.basename(realFile)))
    if ((!isThumbnail && saveDir && isWithin(saveDir, realFile)) || sensitive(relative, isThumbnail)
      || sensitive(path.relative(realRoot, realFile).split(path.sep).join('/'), isThumbnail)
      || !MIME[extension] || ['.json', '.txt', '.md'].includes(extension)) {
      return fail(res, 403, '不可访问')
    }
  }
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('content-security-policy', "default-src 'none'; sandbox")
  res.setHeader('content-type', MIME[extension] || 'application/octet-stream')
  res.setHeader('cache-control', builtin ? 'private, no-cache' : 'private, max-age=60')
  res.setHeader('accept-ranges', 'bytes')
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''))
  let range
  if (match && (match[1] || match[2])) {
    const start = match[1] ? Number(match[1]) : Math.max(0, stat.size - Number(match[2]))
    const end = match[1] && match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1
    if (start >= stat.size || start > end) {
      res.statusCode = 416
      res.setHeader('content-range', `bytes */${stat.size}`)
      res.end()
      return
    }
    range = { start, end }
    res.statusCode = 206
    res.setHeader('content-range', `bytes ${start}-${end}/${stat.size}`)
    res.setHeader('content-length', String(end - start + 1))
  } else {
    res.statusCode = 200
    res.setHeader('content-length', String(stat.size))
  }
  if (req.method === 'HEAD') { res.end(); return }
  const stream = createReadStream(realFile, range)
  stream.on('error', error => {
    if (!res.headersSent) fail(res, 404, '文件不可读取')
    else res.destroy(error)
  })
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

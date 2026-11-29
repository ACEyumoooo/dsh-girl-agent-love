import http from 'node:http'
import https from 'node:https'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export function isPublicAddress(address) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113))
  }
  if (isIP(address) === 6) {
    const normalized = new URL('http://[' + address + ']/').hostname.slice(1, -1)
    const halves = normalized.split('::')
    const left = halves[0] ? halves[0].split(':').map((part) => parseInt(part, 16)) : []
    const right = halves.length > 1 && halves[1] ? halves[1].split(':').map((part) => parseInt(part, 16)) : []
    const words = halves.length === 1 ? left : [...left, ...Array(8 - left.length - right.length).fill(0), ...right]
    return (words[0] & 0xe000) === 0x2000
      && !(words[0] === 0x2001 && words[1] < 0x0200)
      && !(words[0] === 0x2001 && words[1] === 0x0db8)
      && words[0] !== 0x2002
      && !(words[0] === 0x3fff && words[1] < 0x1000)

  }
  return false
}

export async function resolvePublicAddress(value, resolve = lookup, trustedOrigin) {
  let url
  try { url = new URL(String(value)) } catch { throw new Error('非法媒体下载地址') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('媒体下载地址协议或凭据不允许')
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }]
    : await resolve(hostname, { all: true, verbatim: true })
  const trusted = trustedOrigin && url.origin === new URL(trustedOrigin).origin
  if (!addresses.length || (!trusted && addresses.some(({ address }) => !isPublicAddress(address)))) throw new Error('媒体下载地址指向非公网网络')
  return { url, ...addresses[0] }
}

function requestPinned(target, signal, maxBytes) {
  return new Promise((resolve, reject) => {
    const request = (target.url.protocol === 'https:' ? https : http).request(target.url, {
      method: 'GET', agent: false, signal,
      headers: { accept: 'image/*, audio/*, application/octet-stream' },
      lookup: (_hostname, options, callback) => {
        const pinned = { address: target.address, family: target.family }
        if (options?.all) callback(null, [pinned])
        else callback(null, pinned.address, pinned.family)
      },
    }, (response) => {
      const status = Number(response.statusCode)
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location
        response.destroy()
        if (!location) reject(new Error('媒体重定向缺少目标地址'))
        else {
          try { resolve({ redirect: new URL(location, target.url).href }) } catch { reject(new Error('媒体重定向地址不合法')) }
        }
        return
      }
      if (status < 200 || status >= 300) {
        response.destroy(); reject(new Error('媒体下载 HTTP ' + status)); return
      }
      const length = Number(response.headers['content-length'])
      if (Number.isFinite(length) && length > maxBytes) {
        response.destroy(); reject(new Error('媒体下载超过大小上限')); return
      }
      const chunks = []
      let size = 0
      response.on('data', (chunk) => {
        size += chunk.length
        if (size > maxBytes) response.destroy(new Error('媒体下载超过大小上限'))
        else chunks.push(chunk)
      })
      response.on('error', reject)
      response.on('aborted', () => reject(new Error('媒体下载中断')))
      response.on('end', () => resolve({ bytes: Buffer.concat(chunks) }))
    })
    request.on('error', reject)
    request.end()
  })
}

export async function downloadPublicMedia(value, { timeoutMs = 60000, maxBytes = 32 * 1024 * 1024, trustedOrigin } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let abort
  const deadline = new Promise((_, reject) => {
    abort = () => reject(new Error('媒体下载超时'))
    controller.signal.addEventListener('abort', abort, { once: true })
  })
  const work = (async () => {
    let url = value
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      const target = await resolvePublicAddress(url, lookup, trustedOrigin)
      if (controller.signal.aborted) throw new Error('媒体下载超时')
      const result = await requestPinned(target, controller.signal, maxBytes)
      if (result.bytes) return result.bytes
      url = result.redirect
    }
    throw new Error('媒体重定向次数过多')
  })()
  try { return await Promise.race([work, deadline]) } finally {
    clearTimeout(timer)
    controller.signal.removeEventListener('abort', abort)
  }
}

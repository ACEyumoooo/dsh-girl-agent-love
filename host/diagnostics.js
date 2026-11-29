import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export function beijingTime(ms = Date.now()) {
 return new Date(ms + 8 * 60 * 60 * 1000).toISOString().replace('Z', '+08:00')
}

const CREDENTIAL = /^(authorization|proxy-authorization|cookie|set-cookie|key|(?:.*[_-])?(?:api[_-]?key|(?:access[_-]?|refresh[_-]?|auth[_-]?)?token|password|secret))$/i

function mask(value, secrets) {
 let text = String(value ?? '').replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
 for (const secret of secrets) {
  if (typeof secret === 'string' && secret.length >= 4) text = text.split(secret).join('[redacted]')
 }
 return text
}

export function redact(value, secrets = []) {
 return mask(value, secrets).replace(/[\r\n\x00]/g, ' ').slice(0, 600)
}

export function redactBody(body, secrets) {
 return JSON.parse(JSON.stringify(body, (key, value) => {
  if (CREDENTIAL.test(key)) return '[redacted]'
  if (typeof value !== 'string') return value
  const text = mask(value, secrets)
  return text.replace(/"([\w-]+)"(\s*:\s*)"(?:\\.|[^"\\])*"/g, (pair, field, separator) =>
   CREDENTIAL.test(field) ? `"${field}"${separator}"[redacted]"` : pair)
 }))
}

export async function traceModelRequest(log, { requestBody, ...meta }, run) {
 const requestId = randomUUID()
 const started = Date.now()
 const event = { event: 'model.request', requestId, ...meta }
 let responseBody = null
 let status
 const capture = (body, httpStatus) => { responseBody = body; status = httpStatus }
 log('model request start', { ...event, stage: 'start', requestBody })
 try {
  const result = await run(capture)
  log('model request complete', { ...event, stage: 'complete', responseBody, status, latencyMs: Date.now() - started })
  return result
 } catch (error) {
  log('model request failed', {
   ...event, stage: 'failed', responseBody, status, failure: error?.message,
   code: error?.code ?? (/超时/.test(error?.message ?? '') ? 'timeout' : undefined), latencyMs: Date.now() - started,
  })
  throw error
 }
}

export async function appendEvent(dir,channel,event){
 await fs.mkdir(dir,{recursive:true})
 const file=path.join(dir,channel==='requests'?'ai_requests.log':channel==='ai'?'ai_debug.log':channel==='errors'?'errors.log':'engine_debug.log')
 const stat=await fs.stat(file).catch(()=>null)
 if(stat?.size>2*1024*1024){await fs.rm(file+'.1',{force:true});await fs.rename(file,file+'.1')}
 const line = JSON.stringify({at:beijingTime(),...event})+'\n'
 if (channel !== 'requests' && channel !== 'errors') {
  await fs.appendFile(file, line, { mode: 0o600 })
  return
 }
 const handle = await fs.open(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
 try {
  await handle.chmod(0o600)
  await handle.appendFile(line)
 } finally {
  await handle.close()
 }
}
export async function tailLog(file,maxBytes=32768){
 let h
 try{h=await fs.open(file,'r');const s=await h.stat();const bytes=Buffer.alloc(Math.min(maxBytes,s.size));await h.read(bytes,0,bytes.length,Math.max(0,s.size-bytes.length));return bytes.toString('utf8')}catch{return ''}finally{await h?.close()}
}
export function analyzeLogText(text){
 const counts={timeout:0,http400:0,http401:0,http429:0,stale:0,slow:0};const suggestions=[]
 for(const line of String(text).split('\n')){
  if(/timeout|超时/i.test(line))counts.timeout++
  if(/HTTP 400|"status":400/.test(line))counts.http400++
  if(/HTTP 401|"status":401/.test(line))counts.http401++
  if(/HTTP 429|"status":429/.test(line))counts.http429++
  if(/epoch|过期|状态已切换/.test(line))counts.stale++
  try{if(JSON.parse(line).latencyMs>5000)counts.slow++}catch{}
 }
 if(counts.http400)suggestions.push('按供应商错误码检查请求协议/模型/参数；400不等同没有模型权限')
 if(counts.http401)suggestions.push('检查该供应商Key及地域/项目，不输出Key')
 if(counts.http429)suggestions.push('降低并发并遵循限流，不连续重试所有角色')
 if(counts.timeout||counts.slow)suggestions.push('检查准备窗口与预取命中；先测延迟再调整超时')
 if(counts.stale)suggestions.push('核对任务owner和当前前沿，勿清掉已有剧情后盲目重写')
 return {counts,suggestions}
}

export const VOICE_PROVIDERS = Object.freeze([
 {id:'dashscope',label:'阿里云',endpoint:'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',ttsModel:'qwen3-tts-flash',cloneModel:'qwen-audio-3.1-tts-plus',voice:'Cherry'},
 {id:'mimo',label:'MiMo',endpoint:'https://api.xiaomimimo.com/v1/chat/completions',ttsModel:'mimo-v2.5-tts',cloneModel:'mimo-v2.5-tts-voiceclone',voice:'mimo_default'},
 {id:'openai_official',label:'OpenAI',endpoint:'https://api.openai.com/v1/audio/speech',ttsModel:'gpt-4o-mini-tts',cloneModel:'gpt-4o-mini-tts',voice:'alloy'},
 {id:'other',label:'其他',endpoint:'',ttsModel:'',cloneModel:'',voice:''},
])
export function voiceProvider(id){return VOICE_PROVIDERS.find(x=>x.id===id)}
export function effectiveVoiceEndpoint(id,custom=''){return voiceProvider(id)?.endpoint || String(custom).trim()}
export function voiceRequest({text,persona={},cfg,reference,clonedVoice}) {
 const provider=cfg.voiceApi
 let endpoint=effectiveVoiceEndpoint(provider,cfg.voiceEndpoint)
 if(!endpoint)throw new Error('请填写语音接口')
 let model=cfg.voiceMode==='clone'?(cfg.voiceCloneModel||cfg.voiceModel):cfg.voiceModel
 const preset=voiceProvider(provider)
 model=model || (cfg.voiceMode==='clone'?preset?.cloneModel:preset?.ttsModel)
 if(!model)throw new Error('请填写语音模型')
 let voice=persona.voiceName||cfg.voiceName||preset?.voice||'alloy'
 if(provider==='mimo'){
  const audio={format:cfg.voiceFormat==='mp3'?'mp3':'wav'}
  if(cfg.voiceMode==='clone'){
   if(!reference?.length)throw new Error('MiMo克隆需要有权使用的WAV或MP3参考音频')
   audio.voice=Buffer.from(reference).toString('base64')
  }else audio.voice=voice==='Cherry'?'mimo_default':voice
  return {endpoint,body:{model,messages:[{role:'assistant',content:text}],audio,stream:false}}
 }
 if(provider==='openai_official'){
  if(cfg.voiceMode==='clone'){
   if(!/^voice_[A-Za-z0-9_-]+$/.test(voice))throw new Error('OpenAI克隆需要账户中已授权的自定义语音ID')
   voice={id:voice}
  }else if(voice==='Cherry')voice='alloy'
  return {endpoint,body:{model,input:text,voice,response_format:cfg.voiceFormat||'wav'}}
 }
 if(provider==='dashscope'){
  if(cfg.voiceMode==='clone'){
   if(!clonedVoice)throw new Error('阿里云克隆音色尚未就绪')
   let origin=new URL(endpoint).origin
   if(cfg.voiceCloneWorkspace){if(!/^[A-Za-z0-9-]+$/.test(cfg.voiceCloneWorkspace))throw new Error('业务空间ID不合法');origin=`https://${cfg.voiceCloneWorkspace}.cn-beijing.maas.aliyuncs.com`}
   endpoint=origin+'/api/v1/services/audio/tts/SpeechSynthesizer'
   return {endpoint,body:{model,input:{text,voice:clonedVoice,format:'wav',sample_rate:24000}}}
  }
  const headers = /^qwen3-tts-flash(?:-\d{4}-\d{2}-\d{2})?$/.test(model) ? { 'X-DashScope-SSE': 'enable' } : undefined
  return {endpoint,headers,body:{model,input:{text,voice,language_type:cfg.voiceLang||'Chinese'}}}
 }
 if(/\/v\d+\/?$/.test(endpoint))endpoint=endpoint.replace(/\/+$/,'')+'/audio/speech'
 return {endpoint,body:{model,input:text,voice,response_format:cfg.voiceFormat||'wav'}}
}
export function pcmWav(pcm,sampleRate=24000){
 if(pcm.length%2)throw new Error('PCM音频长度无效')
 const h=Buffer.alloc(44);h.write('RIFF');h.writeUInt32LE(36+pcm.length,4);h.write('WAVEfmt ',8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(sampleRate,24);h.writeUInt32LE(sampleRate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write('data',36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm])
}
export function audioPayload(data){
 const audio=data?.choices?.[0]?.message?.audio ?? data?.output?.audio ?? data?.data?.[0]
 if(audio?.data){if(!/^[A-Za-z0-9+/=\r\n]+$/.test(audio.data))throw new Error('音频Base64格式不合法');return {bytes:Buffer.from(audio.data,'base64')}}
 return {url:audio?.url ?? data?.output?.audio?.url}
}
export async function readVoiceStream(response, onChunk = () => {}) {
 const reader = response.body.getReader()
 const decoder = new TextDecoder()
 const chunks = []
 let pending = '', data = [], finished = false
 const dispatch = () => {
  if (!data.length) return
  const value = data.join('\n').trim()
  data = []
  if (!value || value === '[DONE]') return
  const event = JSON.parse(value)
  if (event.code) throw safeProviderError(event, 400)
  const { bytes } = audioPayload(event)
  if (bytes?.length) chunks.push(bytes)
  if (event.output?.finish_reason === 'stop') finished = true
 }
 const line = value => {
  if (!value) dispatch()
  else if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''))
 }
 try {
  while (true) {
   const { value, done } = await reader.read()
   if (done) break
   onChunk(value.byteLength)
   pending += decoder.decode(value, { stream: true })
   let match
   while ((match = /\r\n|\n|\r(?!$)/.exec(pending))) {
    line(pending.slice(0, match.index))
    pending = pending.slice(match.index + match[0].length)
   }
   if (finished) break
  }
  pending += decoder.decode()
  if (pending) line(pending.replace(/\r$/, ''))
  dispatch()
  if (!finished || !chunks.length) throw new Error('流式音频不完整')
  const bytes = Buffer.concat(chunks)
  return bytes.subarray(0, 4).toString() === 'RIFF' ? bytes : pcmWav(bytes)
 } finally {
  await reader.cancel().catch(() => {})
  reader.releaseLock()
 }
}
export function safeProviderError(data,status,operation='语音'){
 const code=String(data?.error?.code ?? data?.code ?? '').replace(/[^A-Za-z0-9_.-]/g,'').slice(0,64)
 const e=new Error(`${operation}请求失败 HTTP ${status}${code?' '+code:''}`);e.code='provider-error';e.details={status,providerCode:code};return e
}

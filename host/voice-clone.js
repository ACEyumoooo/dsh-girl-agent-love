import {safeProviderError} from './voice-providers.js'
export async function cloneVoice({audio,filename='voice.wav',cfg,fetchImpl=fetch,log=()=>{}}){
 const key=cfg.voiceKey||cfg.key
 if(!key)throw new Error('声音复刻需要语音密钥')
 if(!audio?.length||audio.length>10*1024*1024)throw new Error('参考音频为空或超过10MiB')
 let origin='https://dashscope.aliyuncs.com'
 if(cfg.voiceCloneWorkspace){if(!/^[A-Za-z0-9-]+$/.test(cfg.voiceCloneWorkspace))throw new Error('业务空间ID不合法');origin=`https://${cfg.voiceCloneWorkspace}.cn-beijing.maas.aliyuncs.com`}
 else if(cfg.voiceEndpoint){const u=new URL(cfg.voiceEndpoint);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw new Error('语音接口不合法');origin=u.origin}
 const url=origin+'/api/v1/services/audio/tts/customization';const model=cfg.voiceCloneModel||cfg.voiceModel||'qwen-audio-3.1-tts-plus'
 const deadline=Date.now()+Math.max(5000,(cfg.voiceTimeout||60)*1000)
 const post=async input=>{
  const res=await fetchImpl(url,{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({model:'voice-enrollment',input}),signal:AbortSignal.timeout(Math.max(1,deadline-Date.now()))})
  const data=await res.json();if(!res.ok||data.code)throw safeProviderError(data,res.status);return data.output||{}
 }
 const mime=filename.toLowerCase().endsWith('.mp3')?'audio/mpeg':'audio/wav'
 const out=await post({action:'create_voice',target_model:model,prefix:String(cfg.voiceClonePrefix||'galgame').replace(/[^A-Za-z0-9]/g,'').slice(0,10)||'galgame',audio:`data:${mime};base64,${Buffer.from(audio).toString('base64')}`})
 const voiceId=out.voice_id;if(!voiceId)throw new Error('创建接口未返回voice_id')
 let status=out.status||''
 while(status!=='OK'){
  if(['UNDEPLOYED','FAILED','ERROR'].includes(status))throw new Error('复刻音色未通过或不可用')
  if(Date.now()>=deadline)throw new Error('复刻音色尚未就绪，检测超时')
  const info=await post({action:'query_voice',voice_id:voiceId});status=String(info.status||'').toUpperCase()
  if(status!=='OK')await new Promise(resolve=>setTimeout(resolve,Math.min(1000,Math.max(1,deadline-Date.now()))))
 }
 log('voice clone ready');return {voiceId,model,fileId:''}
}

import path from 'node:path'
import {pathToFileURL} from 'node:url'
import fs from 'node:fs/promises'
import {Project, isPlayerCard, mdSection} from './project.js'
import {readSettings} from './settings.js'
import {makeConfig} from './options.js'
export async function inspectProject(root){
 const rows=[];const add=(level,message)=>rows.push({level,message})
 root=path.resolve(root)
 const settings=await readSettings(root,{readOnly:true});const cfg=makeConfig(settings.values);const project=new Project(root)
 await project.load(cfg,{readOnly:true})
 if(!project.seikai)add('FAIL','缺少或为空的game/seikai.md');else add('OK','世界观已读取')
 if(!project.entries.length)add('FAIL','没有实际人物卡（下划线模板不会被加载）');else add('OK',`已读取${project.entries.length}个人物`)
 const locations = mdSection(project.seikai, '主要场所')
 const sceneIds = new Set(Array.from(locations.matchAll(/`((?:day|dusk|night)_[^\s`/<>]+)`/g), match => match[1]))
 for (const id of sceneIds) {
  if (!project.sceneUrl(id)) add('WARN', `game/seikai.md 的主要场所缺少背景 ${id}`)
 }
 const cast = project.entries.filter(persona => !isPlayerCard(persona))
 for (const persona of cast) {
  if (!project.safeId(persona.id) || persona.file.slice(0, -3) !== persona.id) {
   add('WARN', `game/persona/${persona.file} 的文件名与角色 ID 不一致或 ID 不合法`)
  }
  const images = project.standings.get(persona.dir) ?? {}
  for (const id of project.standingIds(persona)) {
   if (!Object.hasOwn(images, id)) add('WARN', `game/persona/${persona.file} 缺少立绘差分 ${id}`)
  }
 }
 if(!cfg.usingHarness && !(cfg.endpoint&&cfg.model&&cfg.key))add('FAIL','自配语言模型需要地址、模型和Key')
 if(cfg.usingHarness)add('INFO','Harness模型是否可用需由宿主验证；静态检查不伪报通过')
 if(cfg.voice){
  if(!cfg.voiceKey)add('FAIL','语音Key为空')
  const speakers = cfg.voicePlayer ? project.entries : cast
  if (cfg.voiceApi === 'openai_official' && cfg.voiceMode === 'clone') {
   const missing = speakers.filter(persona => !/^voice_[A-Za-z0-9_-]+$/.test(persona.voiceName || cfg.voiceName || ''))
   for (const persona of missing) {
    add('WARN', `game/persona/${persona.file} 缺少格式有效的 OpenAI 自定义语音 ID`)
   }
   if (speakers.length && missing.length === speakers.length) add('FAIL', 'OpenAI 克隆需要已授权的自定义语音 ID')
  }
  if (cfg.voiceMode === 'clone' && ['dashscope', 'mimo'].includes(cfg.voiceApi)) {
   const extensions = cfg.voiceApi === 'dashscope' ? ['wav'] : ['wav', 'mp3']
   let hasReference = false
   for (const persona of speakers) {
    const id = project.safeId(persona.id)
    if (!id) continue
    let reference = null
    for (const extension of extensions) {
     const file = path.join(root, 'game/voice_example', `${id}.${extension}`)
     reference = await fs.lstat(file).catch(() => null)
     if (reference) break
    }
    if (!reference?.isFile() || reference.size === 0 || (cfg.voiceApi === 'mimo' && reference.size > 10 * 1024 * 1024)) {
     add('WARN', `game/persona/${persona.file} 缺少可用的克隆参考音频（${extensions.join('/')}）`)
    } else {
     hasReference = true
    }
   }
   if (cfg.voiceApi === 'mimo' && speakers.length && !hasReference) {
    add('FAIL', 'MiMo 克隆没有可用的角色参考音频')
   }
  }
 }
 if((cfg.genScene||cfg.genStanding)&&!(cfg.imageEndpoint&&cfg.imageModel&&cfg.imageKey))add('FAIL','已启用生图但地址、模型或Key不全')
 if(!project.scenes.some(x=>x.url))add('WARN','没有背景图片，将使用界面兜底或等待生图')
 if(!rows.some(x=>x.level==='FAIL'))add('OK','DSH作品静态结构检查通过（不代表远端API已实测）')
 return rows
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 try{
  const root=process.argv[2];if(!root)throw new Error('用法：inspect_project.py <作品目录> [--strict]')
  const rows=await inspectProject(root);for(const r of rows)console.log(`[${r.level}] ${r.message}`)
  process.exitCode=process.argv.includes('--strict')&&rows.some(x=>x.level==='FAIL')?1:0
 }catch(error){console.error('[FAIL] '+error.message);process.exitCode=1}
}

import {createHash} from 'node:crypto'
import {mergeRouteMemory} from './route-memory.js'
export function coreRecord(r){return [r.turn,r.path??[],r.text??'',r.character??r.speaker??'',r.scene??null,r.bgm??null,r.choices??null]}
export function recordId(r){return `${r.turn}|${JSON.stringify(r.path??[])}`}
export function validateSave(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.history)) throw new Error('存档结构无效')
  if (input._schemaVersion != null && input._schemaVersion !== 1) throw new Error('不支持此存档版本，请使用匹配的插件')
  if (input._runId != null && (typeof input._runId !== 'string' || input._runId.length > 128)) throw new Error('存档局次身份无效')
  const defaults = { path: input.path ?? [], flags: input.flags ?? [], affections: input.affections ?? {}, cursor: input.cursor ?? 0 }
  if (!Array.isArray(defaults.path) || !defaults.path.every(n => Number.isInteger(n) && n >= 0)
      || !Array.isArray(defaults.flags) || !Number.isInteger(defaults.cursor) || defaults.cursor < 0) throw new Error('存档路径或游标无效')
  const ids = new Set()
  for (const record of input.history) {
    if (!record || !Number.isInteger(record.turn) || record.turn < 1 || !Array.isArray(record.path)
        || !record.path.every(n => Number.isInteger(n) && n >= 0) || typeof record.text !== 'string' || ids.has(recordId(record))) throw new Error('存档剧情记录无效')
    ids.add(recordId(record))
  }
  if (defaults.cursor && !input.history.some(r => r.turn === defaults.cursor && r.path.length <= defaults.path.length
      && r.path.every((value, i) => defaults.path[i] === value))) throw new Error('存档当前拍不存在')
  return defaults
}

export function normalizeSave(input) {
  const defaults = validateSave(input)
  const state = JSON.parse(JSON.stringify({ ...input, ...defaults }))
  for (const record of state.history) delete record._voicePending
  state._schemaVersion = 1
  if (!state._runId) state._runId = 'legacy-' + createHash('sha256').update(JSON.stringify(state.history.map(coreRecord))).digest('hex')
  return state
}

export function mergeContinuation(target,candidate,{persistedIdentity = false} = {}){
 if(target.ended)return 0
 if(!candidate||!target._runId||(target._runId.startsWith('legacy-') && !persistedIdentity)||candidate._runId!==target._runId||!Array.isArray(candidate.history))return 0
 try { candidate=normalizeSave(candidate) } catch { return 0 }
 const source=new Map(candidate.history.map(r=>[recordId(r),r]));const current=new Map(target.history.map(r=>[recordId(r),r]))
 for(const [id,r] of current){const other=source.get(id);if(!other||JSON.stringify(coreRecord(r))!==JSON.stringify(coreRecord(other))
   || JSON.stringify(r.gal_next_event)!==JSON.stringify(other.gal_next_event)
   || (r._branchChoices && other._branchChoices && JSON.stringify(r._branchChoices)!==JSON.stringify(other._branchChoices)))return 0}
 let added=0
 for(const [id,r] of source)if(!current.has(id)){target.history.push(JSON.parse(JSON.stringify(r)));added++}
 for(const r of target.history){const other=source.get(recordId(r));if(other?.voice)r.voice=other.voice}
 mergeRouteMemory(target,candidate.routeMemory)
 if(added && JSON.stringify(target.path)===JSON.stringify(candidate.path))target._frontierLast=candidate._frontierLast??candidate.last
 target.history.sort((a,b)=>a.turn-b.turn)
 return added
}

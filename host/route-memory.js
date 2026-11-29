import { branchChoices } from './timeline.js'

export const ROUTE_MEMORY_VERSION = 2
export const routeKey = (route = []) => JSON.stringify(Array.isArray(route) ? route : [])
const prefixes = route => Array.from({ length: route.length + 1 }, (_, i) => routeKey(route.slice(0, i)))
export function emptyRouteMemory() { return { version: ROUTE_MEMORY_VERSION, routes: {} } }
export function routeMemoryAt(state, route = state?.path ?? [], cursor = state?._memoryCursor ?? state?.cursor ?? Number.MAX_SAFE_INTEGER) {
  const result = { diaries: {}, personaDetails: {}, chapters: { current: 1, chapters: [] } }
  const updates=[]
  const choices = state?.history ? branchChoices(state, route) : []
  for (const [depth, key] of prefixes(route).entries()) {
    const row=state?.routeMemory?.routes?.[key]
    if (!row || typeof row !== 'object') continue
    for (const update of row.updates ?? []) {
      const turn = Number(update.turn ?? 0)
      if (turn > Math.min(Number(cursor), choices[depth] ?? Infinity)) continue
      if (turn && turn <= (choices[depth - 1] ?? 0)) continue
      if (update.branchChoices && !update.branchChoices.every((entry, index) => entry == null || choices[index] === entry)) continue
      updates.push(update)
    }
    for (const [name,entries] of Object.entries(row.diaries ?? {})) if(Array.isArray(entries))for(const entry of entries)updates.push({kind:'diary',turn:0,name,entry})
    for (const [id,details] of Object.entries(row.personaDetails ?? {})) if(Array.isArray(details))updates.push({kind:'persona',turn:0,id,details})
    if(row.chapters)updates.push({kind:'chapters',turn:0,chapters:row.chapters})
  }
  updates.sort((a,b)=>Number(a.turn??0)-Number(b.turn??0))
  const chapterMap=new Map()
  for(const update of updates){
    if(update.kind==='diary'&&update.name&&update.entry)result.diaries[update.name]=[...(result.diaries[update.name]??[]),update.entry].slice(-200)
    else if(update.kind==='persona'&&update.id&&Array.isArray(update.details))result.personaDetails[update.id]=[...update.details]
    else if(update.kind==='chapters'&&update.chapters&&typeof update.chapters==='object'){
      for(const chapter of update.chapters.chapters??[])if(Number.isInteger(Number(chapter.no)))chapterMap.set(Number(chapter.no),chapter)
      result.chapters={current:Number(update.chapters.current)||1,chapters:[...chapterMap.values()].sort((a,b)=>Number(a.no)-Number(b.no))}
    }
  }
  return result
}
export function updateRouteMemory(state,patch,route=state?.path??[],turn=state?.cursor??0){
  if(!state||!Array.isArray(route))throw new Error('路线记忆状态无效')
  const memory=state.routeMemory&&typeof state.routeMemory==='object'?state.routeMemory:emptyRouteMemory()
  memory.version=ROUTE_MEMORY_VERSION;memory.routes??={}
  const key=routeKey(route),row=memory.routes[key]&&typeof memory.routes[key]==='object'?memory.routes[key]:{}
  row.updates??=[]
  const anchors = branchChoices(state, route)
  if(patch.diaryAppend)for(const [name,entry] of Object.entries(patch.diaryAppend))row.updates.push({kind:'diary',branchChoices:anchors,turn:Number(turn)||0,name,entry})
  if(patch.personaDetails)for(const [id,details]of Object.entries(patch.personaDetails))row.updates.push({kind:'persona',branchChoices:anchors,turn:Number(turn)||0,id,details:[...details]})
  if(patch.chapters)row.updates.push({kind:'chapters',branchChoices:anchors,turn:Number(turn)||0,chapters:JSON.parse(JSON.stringify(patch.chapters))})
  memory.routes[key]=row;state.routeMemory=memory
  const effective=routeMemoryAt(state,route,turn);state.diaries=effective.diaries;state.personaDetails=effective.personaDetails;state.chapters=effective.chapters
  return effective
}
export function mergeRouteMemory(target,candidate){
  if(!target||!candidate||candidate.version!==ROUTE_MEMORY_VERSION||!candidate.routes)return false
  target.routeMemory??=emptyRouteMemory();target.routeMemory.routes??={}
  for(const [key,source]of Object.entries(candidate.routes)){
    if(!source||!Array.isArray(source.updates))continue
    const row=target.routeMemory.routes[key]??{updates:[]};row.updates??=[]
    const known=new Set(row.updates.map(x=>JSON.stringify(x)))
    for(const update of source.updates){const id=JSON.stringify(update);if(!known.has(id)){row.updates.push(JSON.parse(id));known.add(id)}}
    target.routeMemory.routes[key]=row
  }
  target.routeMemory.version=ROUTE_MEMORY_VERSION
  return true
}
export function hydrateRouteMemory(state){
  if(!state||typeof state!=='object')return state
  if(!state.routeMemory||typeof state.routeMemory!=='object'||!state.routeMemory.routes)state.routeMemory=emptyRouteMemory()
  if(state.routeMemory.version!==ROUTE_MEMORY_VERSION){
    const old=state.routeMemory.routes??{},converted=emptyRouteMemory()
    for(const [key,row]of Object.entries(old)){
      const updates=[]
      for(const [name,entries]of Object.entries(row.diaries??{}))for(const entry of entries??[])updates.push({kind:'diary',turn:0,name,entry})
      for(const [id,details]of Object.entries(row.personaDetails??{}))updates.push({kind:'persona',turn:0,id,details})
      if(row.chapters)updates.push({kind:'chapters',turn:0,chapters:row.chapters})
      converted.routes[key]={updates}
    }
    state.routeMemory=converted
  }
  const effective=routeMemoryAt(state,state.path,state._memoryCursor??state.cursor);state.diaries=effective.diaries;state.personaDetails=effective.personaDetails;state.chapters=effective.chapters;return state
}

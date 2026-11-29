export const SLOTS_PER_PAGE = 8
export const MANUAL_SLOTS = Object.freeze(Array.from({length:80},(_,i)=>String(i+1)))
export const ALL_SLOTS = Object.freeze(['auto','quick',...MANUAL_SLOTS])
const known = new Set(ALL_SLOTS)
export function normalizeSlot(value) {
  const slot=String(value??'').trim()
  if (!known.has(slot)) throw new Error('无效的存档槽位')
  return slot
}
export function isManualSlot(value) { return MANUAL_SLOTS.includes(String(value)) }
export function slotLabel(value) {
  const slot=normalizeSlot(value)
  if(slot==='auto')return '自动存档'
  if(slot==='quick')return '快速存档'
  const n=Number(slot)-1
  return `${String(Math.floor(n/8)+1).padStart(3,'0')}-${n%8+1}`
}

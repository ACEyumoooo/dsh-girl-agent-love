export const CONTROL_LEASE_MS = 15000
export class WindowControlError extends Error {
  constructor(message, code='window-locked') { super(message); this.name='WindowControlError'; this.code=code; this.status=423 }
}
export class WindowControl {
  constructor({ ttl=CONTROL_LEASE_MS, now=()=>Date.now() }={}) { this.ttl=ttl;this.now=now;this.current=null;this.engaged=false;this.lastSurface=null;this.surfaceRevision=0 }
  expire() { if(this.current && this.current.expiresAt<=this.now())this.current=null;return this.current }
  claim(token, surface, resumeToken) {
    if(typeof token!=='string'||token.length<24||token.length>128)throw new WindowControlError('游玩窗口令牌无效','window-token-invalid')
    if(!['dsh','web'].includes(surface))throw new WindowControlError('未知游玩入口','window-surface-invalid')
    const held=this.expire()
    const sameWindow = held && held.surface === surface && (held.token === token || (surface === 'web' && held.token === resumeToken))
    if (held && !sameWindow) throw new WindowControlError(held.surface==='web'?'独立网页正在游玩，请先在网页选择“重新选择入口”':'DSH面板正在游玩，请先在DSH面板选择“重新选择入口”')
    this.engaged=true
    const handoff = this.lastSurface !== null && this.lastSurface !== surface
    if (this.lastSurface !== surface) {
      this.lastSurface = surface
      this.surfaceRevision += 1
    }
    this.current=sameWindow && held.token===token ? held : {token,surface}
    this.current.expiresAt=this.now()+this.ttl
    return {surface,expiresAt:this.current.expiresAt,surfaceRevision:this.surfaceRevision,handoff}
  }
  heartbeat(token, surface) {
    const held=this.expire()
    if(!held || held.token!==token || (surface && held.surface!==surface))throw new WindowControlError('游玩入口已切换，请重新选择入口')
    held.expiresAt=this.now()+this.ttl
    return {surface:held.surface,expiresAt:held.expiresAt}
  }
  release(token, surface) {
    const held=this.expire()
    if(!held)return {released:false}
    if(held.token!==token || (surface && held.surface!==surface))throw new WindowControlError('当前游玩入口属于另一个窗口')
    this.current=null;return {released:true}
  }
  assert(token, surface) {
    const held=this.expire()
    if(!held){if(this.engaged || surface==='web')throw new WindowControlError('游玩入口已释放，请重新选择入口','window-lock-required');return}
    if(held.token!==token || (surface && held.surface!==surface))throw new WindowControlError(held.surface==='web'?'独立网页正在游玩，DSH面板已锁定':'DSH面板正在游玩，其他窗口已锁定')
    return held
  }
  assertLease(token, surface, lease) {
    const held = this.assert(token, surface)
    if (!held || (lease && held !== lease)) throw new WindowControlError('游玩入口已切换，请重新选择入口')
    return held
  }
}

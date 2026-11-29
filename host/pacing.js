
const WINDOW = 8

function median(values) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export class PacingAdvisor {
  constructor({ log, enabled = true } = {}) {
    this.log = log ?? (() => {})
    this.enabled = enabled
    this.samples = []
    this.ctxRatio = null
    this.castChunk = null
    this.timeoutScale = 1
    this.cooldown = 0
    this.slowRounds = 0
    this.lastAction = null
    this.lastActionAt = 0
    this.actions = []
    this.stopped = false
  }

  reset(reason = '') {
    if (this.actions.length) this.log('pacing self-heal reset' + (reason ? ': ' + reason : ''))
    this.stopped = Boolean(reason)
    this.ctxRatio = null
    this.castChunk = null
    this.timeoutScale = 1
    this.cooldown = 0
    this.slowRounds = 0
    this.lastAction = null
    this.actions = []
  }

  record({ waitMs = 0, latencyMs = 0, hit = false, failure = false } = {}) {
    if (!this.enabled) return
    this.samples.push({ waitMs, latencyMs, hit, failure })
    if (this.samples.length > WINDOW) this.samples.shift()
    if (this.cooldown > 0) { this.cooldown -= 1; return }
    if (this.samples.length < 4) return
    const slow = this.isSlow()
    if (!slow) {
      this.slowRounds = 0
      return
    }
    this.slowRounds += 1
    if (this.slowRounds >= 2) this.act()
  }

  isSlow() {
    const waits = this.samples.map((s) => s.waitMs)
    const latencies = this.samples.map((s) => s.latencyMs)
    const hits = this.samples.filter((s) => s.hit).length
    const failure = this.samples.filter((s) => s.failure).length
    const hitRate = hits / this.samples.length
    const latencySlow = median(latencies) > 12000 && hitRate < 0.8
    return median(waits) > 800 || hitRate < 0.5 || latencySlow || failure >= 2
  }

  act() {
    if (this.stopped) return
    this.slowRounds = 0
    this.cooldown = 30
    const before = median(this.samples.map((s) => s.waitMs))
    if (this.lastAction && before >= this.lastActionAt && this.ctxRatio && this.castChunk && this.timeoutScale > 1) {
      this.log('pacing self-heal: knobs exhausted without improvement, rolling back')
      this.reset('no improvement')
      return
    }
    this.lastActionAt = before
    if (this.ctxRatio === null) {
      this.ctxRatio = 0.8
      this.lastAction = 'context'
      this.actions.push('context=0.8')
      this.log('pacing self-heal: context ratio -> 0.8')
      return
    }
    if (this.castChunk === null) {
      this.castChunk = 4
      this.lastAction = 'cast'
      this.actions.push('castChunk=4')
      this.log('pacing self-heal: child agents chunked to 4')
      return
    }
    if (this.timeoutScale === 1) {
      this.timeoutScale = 1.3
      this.lastAction = 'timeout'
      this.actions.push('timeout=1.3x')
      this.log('pacing self-heal: timeout x1.3')
      return
    }
    this.reset('all knobs applied')
  }

  snapshot() {
    return {
      enabled: this.enabled,
      ctxRatio: this.ctxRatio,
      castChunk: this.castChunk,
      timeoutScale: this.timeoutScale,
      slowSamples: this.samples.length,
      actions: [...this.actions],
    }
  }
}

import { randomUUID } from 'node:crypto'

function staleJob() {
  return Object.assign(new Error('剧情任务已不适用于当前进度'), { status: 409, code: 'play-job-stale' })
}

export class PlayJobs {
  #jobs = new Map()
  #stream
  #sequence = 0
  constructor(logError) {
    this.logError = logError
  }

  start(engine, context, intent) {
    for (const [id, job] of this.#jobs) {
      if (job.engine !== engine || job.epoch !== context.epoch) this.#jobs.delete(id)
      else if (job.cursor === context.cursor && job.state === context.state) {
        if (job.phase !== 'failed' || job.intent === intent || Date.now() - job.failedAt < 3000) return this.status(job)
        this.#jobs.delete(id)
      }
    }
    if (this.#jobs.size >= 16) this.#jobs.delete(this.#jobs.keys().next().value)
    const job = { ...context, engine, intent, id: randomUUID(), phase: 'pending' }
    this.#jobs.set(job.id, job)
    Promise.resolve().then(async () => {
      try {
        return await engine.prepareNext(context)
      } catch (error) {
        if (!['invalid-output', 'tool-missing', 'tool-unsupported', 'subagent-incomplete'].includes(error?.code)) throw error
        engine.assertNextPosition(context)
        engine.recordError(error, { operation: 'next-recovery', jobId: job.id })
        return engine.prepareNext(context)
      }
    }).then(
      prepared => { job.prepared = prepared; job.phase = 'ready' },
      error => { this.fail(job, error) },
    ).then(() => {
      if (this.#jobs.get(job.id) === job) this.notify()
    })
    return this.status(job)
  }

  get(engine, id) {
    const job = this.#jobs.get(id)
    if (!job || job.engine !== engine || job.epoch !== engine.epoch || job.state !== engine.state) throw staleJob()
    return job
  }

  status(job) {
    if (job.phase === 'failed') throw job.error
    return { id: job.id, phase: job.phase }
  }

  fail(job, error) {
    job.phase = 'failed'
    job.failedAt = Date.now()
    job.error = Object.assign(new Error('本段剧情未完成，详情见错误日志'), {
      code: error?.code ?? 'play-job-failed', status: 422,
    })
    this.logError(job.engine, error, job.id)
  }

  async consume(engine, id) {
    const job = this.get(engine, id)
    engine.assertNextPosition(job)
    if (job.phase === 'committed') return job.result
    if (job.phase !== 'ready') return this.status(job)
    try {
      job.result = await engine.commitNext(job.prepared, { holdCursor: true })
    } catch (error) {
      if (error?.code === 'progress-write-failed') throw error
      this.fail(job, error)
      return this.status(job)
    }
    job.prepared = null
    job.phase = 'committed'
    return job.result
  }

  notify() {
    const stream = this.#stream
    if (!stream) return
    if (!stream.isCurrent() || stream.res.writableLength > 4096) {
      stream.res.end()
      return
    }
    stream.res.write('id: ' + (++this.#sequence) + '\ndata: sync\n\n')
  }

  subscribe(res, isCurrent) {
    this.#stream?.res.end()
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    })
    const stream = { res, isCurrent }
    this.#stream = stream
    const heartbeat = setInterval(() => this.notify(), 10000)
    heartbeat.unref?.()
    res.once('close', () => {
      clearInterval(heartbeat)
      if (this.#stream === stream) this.#stream = null
    })
    this.notify()
  }

  close() {
    this.#stream?.res.end()
    this.#stream = null
    this.#jobs.clear()
  }
}

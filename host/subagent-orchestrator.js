import { ROLE_OUTPUT, roleLines } from './model-output.js'
import { extractJson } from './generator.js'
import { lineageRecords, onLineage, positionOf } from './timeline.js'
import { routeMemoryAt } from './route-memory.js'
import { traceModelRequest, redact } from './diagnostics.js'
import { Prompter } from './prompt.js'
import { isPlayerCard } from './project.js'

import path from 'node:path'
import { randomUUID } from 'node:crypto'

const JSON_RULE = '只输出 JSON，不要 Markdown 代码块，不要解释。格式：{"lines":[{"text":"台词","standing":立绘id,"bgm":null,"is_speech":true}]}。'

function agentDepth(agent) {
  const candidates = [agent?.session?.header?.delegationDepth, agent?.options?.subagentDepth,
    agent?.delegationDepth, agent?.options?.delegationDepth]
  let depth = 0
  for (const value of candidates) {
    if (value === undefined || value === null) continue
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number < 0 || Object.is(number, -0)) return Infinity
    depth = Math.max(depth, number)
  }
  return depth
}

export class SubagentOrchestrator {
  constructor({ ctx, project, cfg, log, root, getState, complete }) {
    this.ctx = ctx
    this.project = project
    this.cfg = cfg
    this.log = log ?? (() => {})
    this.root = root
    this.getState = getState
    this.complete = complete
    this.parentAgent = null
    this.reinjectedTurn = -1
    this.injectedSteps = new Map()
    this.installed = false
    this.offs = []
    this.pending = new Set()
    this.disposed = false
    this.generation = 0
  }

  get subagents() {
    try {
      return this.ctx?.get ? this.ctx.get('subagents') : null
    } catch {
      return null
    }
  }

  get available() {
    return Boolean(!this.disposed && this.cfg?.subagents
      && (typeof this.subagents?.startActivation === 'function' || typeof this.subagents?.start === 'function'))
  }

  updateCfg(cfg) {
    this.cfg = cfg
  }

  install() {
    if (this.installed) return
    if (!this.cfg?.subagents) return
    if (typeof this.ctx?.on !== 'function') return
    this.installed = false
    try {
      try {
        const disposeCreated = this.ctx.on('agent/created', (payload) => {
          const agent = payload?.agent
          if (!agent) return
          const depth = agentDepth(agent)
          if (depth === 0) this.parentAgent = agent
        })
        if (typeof disposeCreated === 'function') this.offs.push(disposeCreated)
      } catch {   }
      const dispose = this.ctx.on('agent/pre-step', async (payload, next) => {
        const decision = await next()
        if (!decision || decision.kind === 'reject') return decision
        if (payload?.signal?.aborted) return decision
        if (!payload?.agent) return decision
        this.captureParent(payload.agent)
        const text = this.injectionFor(payload.agent, payload.step)
        if (!text) return decision
        const message = {
          id: randomUUID(),
          role: 'user',
          content: [{ type: 'text', text }],
          source: { kind: 'user' },
        }
        return { ...decision, messages: [...decision.messages, message] }
      })
      if (typeof dispose === 'function') this.offs.push(dispose)
      this.installed = true
    } catch (error) {
      this.log('subagent hook not installed: ' + (error?.message ?? error))
      try { this.dispose() } catch {  }
      this.installed = false
    }
  }

  dispose() {
    this.disposed = true
    this.cancelPending()
    for (const off of this.offs) {
      try { off() } catch {  }
    }
    this.offs = []
    this.installed = false
  }

  cancelPending() {
    this.generation += 1
    for (const cancel of this.pending) cancel()
    this.pending.clear()
  }

  captureParent(agent) {
    if (!agent) return
    const depth = agentDepth(agent)
    if (depth > 0) return
    this.parentAgent = agent
  }

  roleOf(agent) {
    const label = String(agent?.label ?? agent?.options?.label ?? '')
    const match = /^galgame:([^:]+)$/.exec(label)
    return match ? match[1] : ''
  }

  injectionFor(agent, step) {
    if (!this.cfg?.subagents) return ''
    const state = this.getState?.()
    if (!state) return ''
    const roleId = this.roleOf(agent)
    const turn = Number(state.cursor ?? 0)
    const every = Math.max(0, Number(this.cfg.reinjectEvery ?? 0))
    if (roleId) {
      const entry = this.project.entries.find((e) => e.id === roleId || e.name === roleId)
      const snapshot = this.snapshot(state, Number(this.cfg.recent ?? 8))
      const parts = ['【近况（当前状态全字段）】' + JSON.stringify(snapshot)]
      if (entry) {
        parts.push('【你的人设】你是「' + entry.name + '」：\n' + (entry.body ?? ''))
        const memories=snapshot.personaDetails?.[entry.id]??[]
        if(memories.length)parts.push('【当前路线中你已经历的变化】\n'+memories.map(x=>'- '+x).join('\n'))
      }
      const world = String(this.project.seikai ?? '')
      if (world) parts.push('【世界观】\n' + world)
      if (every > 0 && turn > 0 && turn % every === 0 && this.reinjectedTurn !== turn) {
        this.reinjectedTurn = turn
        parts.push('【重新注入】以上设定是当前唯一有效的版本。')
      }
      parts.push(JSON_RULE)
      return parts.join('\n\n')
    }
    return ''
  }

  isParentLike(agent) {
    if (!this.parentAgent) return false
    return agent === this.parentAgent
  }

  snapshot(state, recent) {
    const keep = Math.max(1, Math.min(40, recent))
    const history = lineageRecords(state).slice(-keep)
    return { ...state, history }
  }

  resolveParent() {
    if (this.parentAgent) return this.parentAgent
    try {
      const list = this.ctx?.get ? (this.ctx.get('agents')?.list?.() ?? []) : []
      const root = list.find((agent) => agentDepth(agent) === 0)
      if (root) this.parentAgent = root
    } catch {   }
    return this.parentAgent
  }

  async dispatch(state, count, batchId, cue, context) {
    if (!this.available) return null
    const parent = this.resolveParent()
    if (!parent) {
      this.log('subagent dispatch skipped: no live parent agent captured yet')
      return null
    }
    const cast = (this.project.entries ?? []).filter((entry) => entry?.name && !isPlayerCard(entry))
    const snapshot = this.snapshot(state, Number(this.cfg.recent ?? 8))
    const memory=routeMemoryAt(state,state.path,state._memoryCursor??state.cursor);snapshot.diaries=memory.diaries;snapshot.personaDetails=memory.personaDetails;snapshot.chapters=memory.chapters
    const chunk = Math.max(0, Number(this.castChunk ?? 0))
    const groups = chunk > 0 ? chunkList(cast, chunk) : [cast]
    const lines = []
    let answered = !cast.length
    const generation = this.generation
    for (const group of groups) {
      if (this.disposed || this.generation !== generation) break
      const settle = await Promise.allSettled(group.map((entry) => this.runRole(entry, snapshot, count, parent, batchId, cue, context)))
      for (let i = 0; i < settle.length; i += 1) {
        const result = settle[i]
        if (result.status === 'fulfilled' && result.value !== null) {
          answered = true
          lines.push(...result.value)
        }
        else if (result.status === 'rejected') this.log('subagent ' + group[i].name + ' failed: ' + (result.reason?.message ?? result.reason))
      }
    }
    return this.disposed || this.generation !== generation || !answered ? null : lines
  }

  async runRole(entry, snapshot, count, parent, batchId, cue, context) {
    const generation = this.generation
    if (this.disposed) return null
    try {
      return await this.runRoleOnce(entry, snapshot, count, parent, { ...context, batchId, attempt: 1 }, cue)
    } catch (error) {
      if (this.disposed || this.generation !== generation) return null
      this.log('subagent ' + entry.name + ' retry after: ' + (error?.message ?? error))
      try {
        return await this.runRoleOnce(entry, snapshot, count, parent, { ...context, batchId, attempt: 2 }, cue, error.message)
      } catch (again) {
        this.log('subagent ' + entry.name + ' failed twice: ' + (again?.message ?? again))
        return null
      }
    }
  }

  childAgentOptions() {
    const raw = String(this.cfg.subagentModel || '').trim()
    if (!raw) return undefined
    const slash = raw.indexOf('/')
    if (slash > 0) return { provider: raw.slice(0, slash), model: raw.slice(slash + 1) }
    return { model: raw }
  }

  async runRoleOnce(entry, snapshot, count, parent, trace, cue, previousFailure) {
    const service = this.subagents
    const outputSchema = service?.getProvider?.('spawn')?.capabilities?.outputSchema === true
      ? ROLE_OUTPUT : undefined
    const taskLabel = 'galgame-task:' + entry.id
    const prompter = new Prompter(this.project, this.cfg)
    const prompt = [
      prompter.roleSystemPrompt(entry, snapshot, snapshot.diaries, Boolean(outputSchema)),
      prompter.roleUserPrompt(entry, snapshot, cue, count),
      outputSchema
        ? '最终结果必须调用 structured_output 工具提交 lines 列表，每条至少包含 text，可带 standing 和 bgm。普通文本中的 JSON 不算提交结果。无台词时也调用该工具提交 {"lines":[]}。'
        : JSON_RULE,
      previousFailure ? '上次任务失败：' + redact(previousFailure) + '。本次按上述提交方式重新完成当前角色，保留相同事件指令。' : '',
    ].join('\n\n')
    if (this.disposed) throw new Error('子智能体已关闭')
    const controller = new AbortController()
    let activation = null
    let terminal = false
    let disposed = false
    const release = () => {
      if (!activation || disposed) return
      disposed = true
      try { Promise.resolve(activation.dispose()).catch(() => {}) } catch {  }
    }
    let rejectDeadline
    const deadline = new Promise((_, reject) => { rejectDeadline = reject })
    const cancel = () => {
      terminal = true
      controller.abort()
      release()
      rejectDeadline(new Error('子智能体生成超时或已取消'))
    }
    this.pending.add(cancel)
    const timeout = setTimeout(cancel, this.timeoutMs())
    const requestBody = {
      prompt: [{ type: 'text', text: prompt }], cwd: this.root,
      ...(outputSchema ? { outputSchema } : {}),
      ...(this.childAgentOptions() ? { agentOptions: this.childAgentOptions() } : {}),
    }
    const request = { ...requestBody, parent }
    return traceModelRequest(this.log, {
      ...trace, mode: 'native-subagent', purpose: 'role', characterId: entry.id,
      model: this.cfg.subagentModel || null, requestBody,
    }, async capture => {
      const work = (async () => {
        activation = typeof service?.startActivation === 'function'
          ? await service.startActivation({ provider: 'spawn', label: taskLabel,
            ...request, request, signal: controller.signal, delivery: 'caller' })
          : await service.start('spawn', { ...request, label: taskLabel, signal: controller.signal })
        if (terminal || this.disposed) { release(); throw new Error('子智能体已取消') }
        const result = await activation.result
        if (terminal || this.disposed) throw new Error('子智能体已取消')
        const diagnostic = result?.diagnostic ? redact(result.diagnostic) : undefined
        capture({ output: result?.output, structured: result?.structured, stopReason: result?.stopReason, diagnostic })
        if (result?.stopReason !== 'completed') throw Object.assign(
          new Error('子智能体未完成：' + String(result?.stopReason ?? 'missing-stop-reason') + (diagnostic ? '；' + diagnostic : '')),
          { code: 'subagent-incomplete' },
        )
        const value = outputSchema
          ? result.structured
          : extractJson((result?.output ?? []).map(block => block?.text ?? '').join(''))
        return roleLines(value, entry, this.project.defaultStanding(entry))
      })()
      try {
        return await Promise.race([work, deadline])
      } finally {
        terminal = true
        clearTimeout(timeout)
        this.pending.delete(cancel)
        release()
      }
    })
  }

  timeoutMs() {
    return Math.max(5, Number(this.cfg.subagentTimeout ?? 30)) * 1000
  }
}

function chunkList(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}


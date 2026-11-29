import { ModelOutputError } from './model-output.js'
import { lineageRecords } from './timeline.js'

export function currentStoryEvent(state) {
  for (const record of lineageRecords(state).reverse()) {
    const cue = record.gal_next_event
    if (!cue || !['open', 'play', 'close'].includes(cue.phase) || typeof cue.cause !== 'string' || !cue.cause.trim()) continue
    if (cue.phase === 'close' && (typeof cue.ending !== 'string' || !cue.ending.trim())) continue
    return cue
  }
  return null
}

export function openStoryEvent(cause) {
  if (!cause.trim()) throw new ModelOutputError('开场规划缺少具体起因，请通过 cause 提交')
  return { phase: 'open', cause: cause.trim().slice(0, 600) }
}

export function nextStoryEvent(cue, control = {}) {
  const ending = control.ending?.trim()
  const nextCause = control.next_cause?.trim()
  if (cue.phase === 'close') {
    if (ending) throw new ModelOutputError('正在收笔，请继续达到已指定的末尾，完成后只提交 event_control.next_cause')
    if (!nextCause) return cue
    if (nextCause === cue.cause) throw new ModelOutputError('event_control.next_cause 必须是下一件事的新起因')
    return openStoryEvent(nextCause)
  }
  if (nextCause) throw new ModelOutputError('当前事件尚未进入收笔，请先通过 event_control.ending 指定收笔末尾')
  return ending ? { phase: 'close', cause: cue.cause, ending: ending.slice(0, 600) }
    : { phase: 'play', cause: cue.cause }
}

export function storyEventInstruction(cue) {
  if (!cue) return ''
  const instructions = {
    open: '从起因开始演出。',
    play: '继续当前事件，暂不开始下一件事。',
    close: '即将收笔。本轮只处理当前事件，向指定末尾自然推进。',
  }
  return '【导演指令】' + instructions[cue.phase] + '\n事件起因：' + cue.cause
    + (cue.phase === 'close' ? '\n指定末尾：' + cue.ending : '')
}

export function storyEventControlRule(cue) {
  const rule = cue.phase === 'close'
    ? '最后一拍确实到达指定末尾时才附上 {"event_control":{"next_cause":"下一件事的具体起因"}}；下一件事留到下一批演出。未到达请省略 event_control，下一批继续收笔。当前阶段禁止提交 ending 字段，也不要重复提交原收笔目标。'
    : '适合收笔时附上 {"event_control":{"ending":"下一批收笔应达成的具体末尾"}}，本批先推进，下一批再演到该末尾。还要发展就省略 event_control。当前阶段禁止提交 next_cause 字段。'
  return storyEventInstruction(cue) + '\n' + rule
}

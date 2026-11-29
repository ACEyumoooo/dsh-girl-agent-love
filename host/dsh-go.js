import { lineageRecords, onLineage } from './timeline.js'

export function installDshGo(ctx, logger, peekEngine) {
  if (!ctx || typeof ctx.inject !== 'function') return
  const safeEngine = () => {
    try { return peekEngine?.() ?? null } catch { return null }
  }
  try {
    ctx.inject(['dshGo'], (inner) => {
      const bridge = inner?.dshGo
      if (!bridge) return
      try {
        bridge.strip('galgame-status', (scope, emit) => {
          const send = () => {
            const state = safeEngine()?.state
            const chapter = String(state?.chapter || '').trim()
            emit({ text: chapter ? chapter.slice(0, 16) : 'galgame', icon: 'play' })
          }
          send()
          const timer = setInterval(send, 5000)
          return () => clearInterval(timer)
        })
      } catch (error) {
        logger?.('dshGo strip failed: ' + (error?.message ?? error))
      }
      try {
        bridge.panel('galgame', {
          view: () => galgameView(safeEngine()),
          data: (scope, emit) => {
            const send = () => {
              try { emit(galgameData(safeEngine())) } catch {  }
            }
            send()
            const timer = setInterval(send, 4000)
            return () => clearInterval(timer)
          },
          actions: {
            refresh: () => ({ refresh: 'galgame' }),
          },
        })
      } catch (error) {
        logger?.('dshGo panel failed: ' + (error?.message ?? error))
      }
    })
  } catch (error) {
    logger?.('dshGo bridge unavailable: ' + (error?.message ?? error))
  }
}

export function galgameData(engine) {
  const state = engine?.state
  if (!state) return { started: false, chapter: '', progress: 0, scene: '', recent: [] }
  const recent = lineageRecords(state).slice(-4).map((record) => ({
    name: String(record.character || ''),
    text: String(record.text || '').slice(0, 60),
    speech: Boolean(record.is_speech),
  }))
  return {
    started: Boolean((state.history ?? []).length),
    chapter: String(state.chapter || ''),
    progress: Number(state.cursor ?? 0),
    scene: String(state.scene || ''),
    recent,
  }
}

export function galgameView(engine) {
  const data = galgameData(engine)
  if (!data.started) {
    return {
      type: 'stack',
      children: [
        { type: 'callout', text: '还没有开始游戏。在网页版面板点「开始游戏」，这里会显示章节与进度。', tone: 'info' },
        { type: 'text', text: '横屏网页版面板已适配；没有进度时这个面板只做展示。', tone: 'muted' },
      ],
    }
  }
  const children = [
    {
      type: 'keyValue',
      items: [
        ['章节', data.chapter || '—'],
        ['进度', data.progress],
        ['场景', data.scene || '—'],
      ],
    },
  ]
  if (data.recent.length) {
    children.push({
      type: 'list',
      items: data.recent.map((record) => ({
        title: record.text || '…',
        subtitle: record.name,
        trailing: record.speech ? '台词' : '旁白',
      })),
    })
  }
  children.push({ type: 'actions', items: [{ label: '刷新', action: 'refresh', style: 'primary' }] })
  return { type: 'stack', children }
}

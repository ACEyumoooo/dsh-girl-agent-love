export function onLineage(record, state) {
  const rp = record?.path ?? []
  const cp = state?.path ?? []
  return Array.isArray(rp) && Array.isArray(cp) && rp.length <= cp.length
    && rp.every((value, i) => value === cp[i])
}

export function branchChoices(state, route = state.path ?? [], before = Number(state.cursor ?? Infinity) + 1) {
  if (route === state.path && state._branchChoices?.length === route.length) return state._branchChoices
  const choices = Array(route.length).fill(null)
  const history = state.history ?? []
  for (let depth = route.length - 1; depth >= 0; depth -= 1) {
    const parent = route.slice(0, depth)
    const decision = history.reduce((latest, row) => {
      if (!row.choices?.[route[depth]] || row.turn >= before || row.turn <= (latest?.turn ?? 0)
        || row.path?.length !== depth || !onLineage(row, { path: parent })) return latest
      return row
    }, null)
    if (decision) {
      choices[depth] = decision.turn
      before = decision.turn
      if (decision._branchChoices?.length === depth) {
        choices.splice(0, depth, ...decision._branchChoices)
        break
      }
    }
  }
  return choices
}

export function lineageRecords(state, { throughCursor = true } = {}) {
  const cursor = throughCursor && Number.isFinite(Number(state?.cursor)) ? Number(state.cursor) : Infinity
  const history = Array.isArray(state?.history) ? state.history : []
  const cp = state?.path ?? []
  const choices = branchChoices(state)
  const nextDecision = cp.map((_, depth) => history.reduce((next, row) => {
    if (!row.choices?.length || row.path?.length !== depth || !onLineage(row, state)
      || row.turn <= (choices[depth] ?? Infinity)) return next
    return Math.min(next, row.turn)
  }, Infinity))
  return history.filter((row) => {
    if (!onLineage(row, state) || row.turn > cursor) return false
    const depth = (row.path ?? []).length
    if (depth < cp.length && row.turn > (choices[depth] ?? Infinity)) return false
    if (row._branchChoices?.length === depth) {
      return row._branchChoices.every((turn, index) => turn === choices[index])
    }
    return choices.slice(0, depth).every((turn, index) => (turn == null || row.turn > turn)
      && row.turn < nextDecision[index])
  }).sort((a, b) => a.turn - b.turn)
}

export function positionOf(state, turn = state?.cursor ?? 0) {
  const marker = Number(turn)
  if (!Number.isFinite(marker)) return 0
  if (marker < 0) return marker
  return lineageRecords(state, { throughCursor: false }).filter((record) => Number(record.turn) <= marker).length
}

export function recordKey(record) {
  const text = String(record?.text ?? '')
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return `${record?.turn}|${JSON.stringify(record?.path ?? [])}|${(h >>> 0).toString(36)}`
}

export function choiceReadKey(record, index) {
  const choice = record.choices?.[index]
  if (!Number.isInteger(index) || !choice) return null
  return 'choice|' + recordKey({
    ...record,
    text: JSON.stringify([record.text, index, choice.label]),
  })
}

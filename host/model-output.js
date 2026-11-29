const string = { type: 'string' }
const number = { type: 'number' }
const integer = { type: 'integer' }
const boolean = { type: 'boolean' }
const nullableId = { oneOf: [integer, string, { type: 'null' }] }
const array = items => ({ type: 'array', items })
const object = (properties, required = []) => ({ type: 'object', properties, required })

export const ROLE_OUTPUT = object({
  lines: array(object({ text: string, standing: nullableId, bgm: nullableId, is_speech: boolean }, ['text'])),
}, ['lines'])

const presentation = {
  standing: nullableId, bgm: nullableId, shot: string, viewpoint_changed: boolean,
  time: string, place: string,
}
const batchFields = {
  plan: string,
  chapter: string,
  ending: string,
  event_control: { ...object({ ending: string, next_cause: string }), additionalProperties: false },
  bgm: nullableId,
  scene_plan: array(object({ at: integer, time: string, place: string }, ['at', 'time', 'place'])),
  choices: array(object({ label: string, hint: string, add: number, target: string, flag: string, react: string }, ['label'])),
  new_characters: array(object({ id: string, name: string, temporary: boolean }, ['name'])),
}

export const EVENT_OPEN_OUTPUT = { ...object({ cause: string }, ['cause']), additionalProperties: false }

export const STORY_OUTPUT = object({
  ...batchFields,
  beats: array(object({
    ...presentation, character: string, speaker: string, text: string,
    is_speech: boolean, standings: object({}),
  }, ['text'])),
}, ['beats'])

export const DIRECTOR_OUTPUT = object({
  ...batchFields,
  beats: array({ ...object({ ...presentation, line_id: integer, text: string }), additionalProperties: false }),
}, ['beats'])

export function storyEventSchema(schema, cue) {
  const property = cue.phase === 'close' ? 'next_cause' : 'ending'
  return {
    ...schema,
    properties: {
      ...schema.properties,
      event_control: { ...object({ [property]: string }), additionalProperties: false },
    },
  }
}

export const CHAPTER_OUTPUT = object({ title: string, begin: string, develop: string, end: string },
  ['title', 'begin', 'develop', 'end'])
export const DIARY_OUTPUT = object({ text: string }, ['text'])
export const DETAIL_OUTPUT = object({ details: array(string) }, ['details'])

export class ModelOutputError extends Error {
  constructor(message, code = 'invalid-output') {
    super(message)
    this.code = code
  }
}

function schemaIssue(value, schema, path) {
  if (schema.oneOf) {
    return schema.oneOf.some(option => !schemaIssue(value, option, path)) ? null : path
  }
  switch (schema.type) {
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) return path
      for (const key of schema.required) {
        if (!Object.hasOwn(value, key)) return path + '.' + key
      }
      for (const [key, child] of Object.entries(schema.properties)) {
        if (!Object.hasOwn(value, key)) continue
        const issue = schemaIssue(value[key], child, path + '.' + key)
        if (issue) return issue
      }
      if (schema.additionalProperties === false) {
        const unexpected = Object.keys(value).find(key => !Object.hasOwn(schema.properties, key))
        if (unexpected !== undefined) return path + '.' + unexpected
      }
      return null
    case 'array':
      if (!Array.isArray(value)) return path
      for (const [index, item] of value.entries()) {
        const issue = schemaIssue(item, schema.items, path + '[' + index + ']')
        if (issue) return issue
      }
      return null
    case 'integer':
      return Number.isSafeInteger(value) ? null : path
    case 'number':
      return Number.isFinite(value) ? null : path
    case 'null':
      return value === null ? null : path
    default:
      return typeof value === schema.type ? null : path
  }
}

export function validateOutput(value, schema) {
  const issue = schemaIssue(value, schema, '$')
  if (issue) throw new ModelOutputError('模型输出字段无效：' + issue)
  return value
}

export function roleLines(value, entry, defaultStanding) {
  const { lines } = validateOutput(value, ROLE_OUTPUT)
  const usable = lines.map(line => ({
    ...line, text: line.text.trim().replace(/^「([\s\S]*)」$/, '$1').trim(),
  })).filter(line => line.text)
  if (lines.length && !usable.length) throw new ModelOutputError('请提供可用台词，沉默时返回空 lines')
  return usable.map(line => ({
    character: entry.name,
    standing: line.standing ?? defaultStanding,
    is_speech: true,
    text: line.text,
    bgm: line.bgm ?? null,
  }))
}

export function assertNarrationText(text, position, director = false) {
  const quotes = /[「『“‘"]([^」』”’"\n]+)[」』”’"]/gu
  for (const match of text.matchAll(quotes)) {
    const before = text.slice(0, match.index).trimEnd()
    const after = text.slice(match.index + match[0].length).trimStart()
    if (/^(?:[一二三四五六七八九十几两\d]+(?:个)?字|字样|一词)/u.test(after)) continue
    if (before && !/(?:说|问|喊|答|道|嘀咕|低语|应声|开口|[:：—])$/u.test(before)
      && !/[。！？!?]$/u.test(match[1])) continue
    const correction = director ? '请将动作独立成旁白，对白只能引用候选 line_id'
      : '请将角色对白和动作各写为独立的拍，并标明说话人'
    throw new ModelOutputError(`第 ${position} 拍旁白中夹有直接对白。${correction}`)
  }
}

export function validateTogether(run) {
  const issues = []
  const check = validate => {
    try { return validate() } catch (error) {
      if (!(error instanceof ModelOutputError)) throw error
      issues.push(error.message)
      return undefined
    }
  }
  const result = run(check)
  if (issues.length) throw new ModelOutputError(issues.join('；'))
  return result
}

export function arrangeDirectorBatch(batch, lines, count, narrator) {
  const used = new Set()
  const lastByCharacter = new Map()
  let narrated = false
  return validateTogether(check => {
    const beats = batch.beats.map((row, index) => check(() => arrange(row, index)))
    if (beats.every(Boolean)) {
      if (lines.length && !used.size) check(() => { throw new ModelOutputError('导演没有引用角色的原台词') })
      if (count > 1 && !narrated) check(() => { throw new ModelOutputError('导演没有补写旁白') })
    }
    return { ...batch, beats }
  })

  function arrange({ line_id: lineId, text, ...directions }, index) {
    const beat = index + 1
    if (lineId !== undefined) {
      const line = lines[lineId - 1]
      if (!line) {
        throw new ModelOutputError(`导演第 ${beat} 拍的台词编号 ${lineId} 不在本批候选中，请选择有效的 line_id`)
      }
      if (used.has(lineId)) {
        throw new ModelOutputError(`导演第 ${beat} 拍重复使用台词编号 ${lineId}，同一编号只能使用一次`)
      }
      if (text !== undefined && text !== line.text) {
        throw new ModelOutputError(`导演第 ${beat} 拍改写了编号 ${lineId} 的角色台词，请保留 line_id 并省略 text`)
      }
      if (lineId < (lastByCharacter.get(line.character) ?? 0)) {
        const previous = lastByCharacter.get(line.character)
        const allowed = lines.flatMap((candidate, position) => candidate.character === line.character ? [position + 1] : [])
        throw new ModelOutputError(`导演第 ${beat} 拍打乱了同一角色的发言顺序：${line.character} 已引用 ${previous}，随后引用了 ${lineId}。该角色只能按 ${allowed.join('→')} 的顺序选用，允许跳过编号。请重新编排完整批次，保留候选原文及独立旁白`)
      }
      lastByCharacter.set(line.character, lineId)
      used.add(lineId)
      return { ...directions, ...line }
    }
    if (!text?.trim()) throw new ModelOutputError(`导演第 ${beat} 拍的旁白 text 为空，请补写旁白`)
    assertNarrationText(text, beat, true)
    narrated = true
    return { ...directions, character: narrator, text, is_speech: false, standing: null, viewpoint_changed: false }
  }
}

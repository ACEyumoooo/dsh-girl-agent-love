import { lineageRecords, onLineage, positionOf } from './timeline.js'
import { storyEventInstruction } from './story-event.js'

import { mdSection, NARRATOR, TIME_NAMES } from './project.js'

const NL = '\n'

const PLACE_ZH = { classroom: '教室', rooftop: '天台', gate: '校门', street: '街道', corridor: '走廊', library: '图书室', gym: '体育馆', park: '公园', cafe: '咖啡店', home: '家', room: '房间' }

function placeZh(place) {
  return PLACE_ZH[place] ?? place
}

export class Prompter {
  constructor(project, cfg) {
    this.project = project
    this.cfg = cfg
  }

  get heroine() { return this.project.heroine }
  get heroineName() { return this.heroine?.name ?? '她' }

  worldPrompt(full) {
    const seikai = this.project.seikai
    if (!seikai) return ''
    if (full) return '【世界观】以下是这个世界的设定，任何剧情都不能违反。' + NL + seikai
    const parts = []
    for (const title of ['一句话', '世界规则', '禁忌与尺度', '当前局势']) {
      const body = mdSection(seikai, title)
      if (body) parts.push(title + '：' + body)
    }
    if (!parts.length) return '【世界观】' + seikai
    return '【世界观摘要】' + NL + parts.join(NL + NL)
  }

  writingPrompt(count, director = false) {
    const raw = this.project.promptText
    if (!raw) return ''
    const cfg = this.cfg
    const n = Number(count || cfg.planAhead)
    const timePlace = this.project.timePlace()
    const bgmIds = this.project.bgm.map((b) => String(b.id))
    const repl = {
      '<N>': String(n),
      '<BATCH_LENGTH_RULE>': director ? '按本轮候选和剧情需要安排拍数。' : `本批目标为 ${n} 拍。`,
      '<BATCH_LENGTH_CHECK>': director ? '拍序应能自然串起已选台词和旁白。' : `确认本批拍数与目标 ${n} 拍相符。`,
      '<DIRECTOR_LINE_ID>': '',
      '<BEAT_MIN>': String(cfg.beatMin),
      '<BEAT_MAX>': String(cfg.beatMax),
      '<BEAT_SENTENCES>': String(cfg.beatSentences),
      '<BEAT_LINES>': String(cfg.beatLines),
      '<TIME_PLACE>': timePlace.map(([t, p]) => t + '+' + p).join('、'),
      '<BGM_IDS>': bgmIds.length ? bgmIds.join('、') : '无（bgm 一律写 null）',
      '<CHOICE_RULE>': `这一块最多 ${cfg.choiceMax} 次选择；距离上次选择不足 ${cfg.choiceGap} 拍时不要给 choices；整体保持每 ${cfg.choiceWindow} 拍 ${cfg.choiceMin}-${cfg.choiceMax} 次选择。`,
      '<HEROINE_NAME>': this.heroineName,
      '<ENDING_RULE>': cfg.endless
        ? '故事没有结局，不要写 ending。'
        : '要收束这一部时，输出 "ending":"结局标题"，并把最后几拍写成收束，不要再开新线。',
    }
    let text = raw
    for (const [key, value] of Object.entries(repl)) text = text.split(key).join(value)
    return text
  }

  personaPrompt(state) {
    const body = this.heroine?.body
    const details = state?.personaDetails?.[this.heroine?.id] ?? []
    if (body) return body + (details.length ? NL + NL + '【当前路线中她已经历的变化】' + NL + details.map(x => '- ' + x).join(NL) : '')
    return '你是这部日式恋爱视觉小说的导演。旁白写所有人的动作和「我」的所见所想，不替玩家做决定、不写玩家没做过的事。人物说话必须遵守人物卡，不要自行添加设定。'
  }

  playerPrompt() {
    const me = this.project.entries.find((e) => ['me', 'player'].includes(String(e.id).toLowerCase()) || e.name === '我')
    return me?.body ?? ''
  }

  playerRule() {
    const body = this.playerPrompt()
    if (!body) return ''
    return '【玩家角色「我」】以下是玩家角色的设定，写旁白和「我」的台词时遵守：' + NL + body + NL + NL
  }

  standingRule() {
    const cfg = this.cfg
    const lines = []
    for (const e of this.project.entries) {
      const ids = Object.keys(e.standings ?? {})
      if (!ids.length) continue
      lines.push(e.name + '：' + ids.join('、'))
    }
    let text =
      '旁白是所有人的动作、以及「我」的心理，不属于任何角色：character 写「旁白」，standing 写 null，is_speech 写 false，游戏不显示名字也不加引号。' + NL
      + '人物说话时 character 写人物卡里的 name，standing 是整数，只能是该角色立绘表里的 id。' + NL
      + '人物只做动作不说话时，character 写她的名字、is_speech 写 false，standing 照常给，这样能换她的立绘，但游戏不显示名字框。「我」只在玩家说出台词时当 character，玩家的动作和心理都写成旁白。' + NL
    if (lines.length) text += '可用立绘：' + lines.join('；') + '。' + NL
    text +=
      '多个角色同镜且同时说话时，character 写「A&B」，standings 写成 {"A":1,"B":2}；三个人就 A&B&C，最多三个。全员同时说同一句时 character 写「全员」，不写 standings。' + NL
      + '同一件事、同一个场景里服装必须固定，不要换衣服；换装只能由剧情明确交代（比如隔天、换了外套），而且要前后说得通。' + NL
    if (cfg.playerSprite) text += '玩家角色「我」也有立绘：说话或做动作时可以给 standing，值为「我」的立绘 id。' + NL
    return text
  }

  newCharacterRule() {
    const cfg = this.cfg
    if (!cfg.autoCharacter) return ''
    return (
      '【可以新增角色】剧情需要新人物时，在 JSON 里加 "new_characters" 数组，每项：'
      + '{"id":"英文小写","name":"名字","gender":"female","voice":"声音描述","aliases":["称呼"],"one_line":"一句话人设",'
      + '"appearance":["外貌一","外貌二"],"speech":["说话习惯"],"taboo":["雷区"],'
      + '"standings":[{"id":1,"clothes":"衣服","action":"动作","expression":"表情","when":"什么时候用"}]}。'
      + `正式角色一次最多 ${cfg.autoCharacterMax} 个，id 只能是英文小写字母、数字、下划线，不能和已有角色重复；`
      + '临时配角（同学、店员、路人）写成 {"temporary":true,"name":"名字","voice_prompt":"声音描述"}，'
      + `不建立绘、不写人物卡，最多 ${cfg.tempCastMax} 个；临时配角只要名字和台词，不要给 standings。`
      + 'gender 只写 female / male / other，voice 写声音描述，standings 里的 clothes 写这套衣服。' + NL
      + '临时配角必须给 voice_prompt，否则没有声音。' + NL
      + '新增的角色从下一批才能出场，不要在同一个 new_characters 里让其他 beat 说她的话。' + NL
    )
  }

  bgmPrompt() {
    const ids = this.project.bgm.map((b) => String(b.id))
    if (!ids.length) return ''
    const doc = this.project.bgmDoc ? NL + 'BGM 说明：' + NL + this.project.bgmDoc : ''
    return `【背景音乐】可用 id：${ids.join('、')}。在 beat 的 bgm 里写 id，0 表示停，null 表示沿用上一拍。${doc}`
  }

  formatBlock(director = false, count = this.cfg.planAhead) {
    const cfg = this.cfg
    const hero = this.heroineName
    const timePlace = this.project.timePlace()
    const def = timePlace[0] ?? ['day', 'classroom']
    const bgmIds = this.project.bgm.map((b) => String(b.id))
    const beatRule = `每个 beat 最多 ${cfg.beatSentences} 句话、最多 ${cfg.beatLines} 行，${cfg.beatMin}-${cfg.beatMax} 字。`
    const shotRule = cfg.shotVary
      ? 'shot 决定人物远近：wide 站得远（人小）、medium 常规、close 走得近（人大）。远近跟着剧情走，不要一整段都用同一个。'
      : ''
    const bgmExample = bgmIds.length ? bgmIds[0] : 'null'
    const examples = timePlace.slice(0, 8).map(([t, p]) => t + '+' + p).join('、')
    return (
      '只输出 JSON，不要 Markdown 代码块。格式：' + NL
      + '{"plan":"这一段想写什么，40字以内",' + NL
      + ' "chapter":"第一章",' + NL
      + ` "scene_plan":[{"at":0,"time":"${def[0]}","place":"${def[1]}"}],` + NL
      + (director
        ? ' "beats":[{"line_id":1},{"text":"这里写旁白或动作"}],' + NL
        : ` "beats":[{"character":"${hero}","standing":1,"bgm":${bgmExample},"is_speech":true,"text":"${cfg.beatMin}-${cfg.beatMax}字","time":"${def[0]}","place":"${def[1]}"},{"character":"旁白","standing":null,"bgm":null,"is_speech":false,"text":"动作或心理","time":"${def[0]}","place":"${def[1]}"}],` + NL)
      + ' "choices":[{"label":"不超过6字","hint":"不超过20字","add":整数,"target":"可攻略角色名字，可省略","flag":"可选英文标记"}],' + NL
      + '}' + NL
      + '背景由时间加地点决定，可用组合只有：' + timePlace.map(([t, p]) => t + '+' + p).join('、') + '。' + NL
      + 'time 只能是 day、dusk、night：day 是白天，dusk 是黄昏，night 是夜晚。镜头、说话人、表情和叙事视点变化必须沿用当前背景。只有正文明确时间或地点发生转场，才写scene_plan，at是该拍零基序号，time/place必须在可用组合内；一批最多一次，没有转场时scene_plan为空。beat的time/place须与已计划的场景一致，不得靠逐拍改time/place跳背景。仅人物台词真的改变叙事视点时写viewpoint_changed:true，旁白不得使用。' + NL
      + (director ? '候选台词的配乐和立绘由程序继承。只有旁白拍可以另选 bgm。' + NL : '')
      + (bgmIds.length
        ? 'BGM 写在 beat 的 bgm 里，只能选上面列出的 id；0 表示停，null 表示沿用上一拍。能沿用就沿用，一批最多换一次，不要每拍都换。'
        : '没有 BGM 文件时 bgm 一律写 null。') + NL
      + (director
        ? '导演的台词拍只填候选 line_id，可附镜头或视点。旁白拍只写 text，可附配乐或镜头。台词由程序按编号填入，不能自行替换、补写台词或改说话人。' + NL
        : 'is_speech 为 true 时 text 只写台词本身，不要自带引号，游戏会加「」；为 false 时不加引号，可以写动作或旁白。' + NL
          + '每一批至少给一句人物台词（is_speech 为 true），不要整批都是旁白；旁白和台词大致各占一半。' + NL
          + '人物卡里出现别名时，character 一律写人物卡的 name，不要写别名。' + NL)
      + `一次给 ${count} 个 beats，把这一段连续剧情写完。${beatRule}${shotRule}` + NL
      + `choices 的 add 默认加在女主角身上；要给别的可攻略角色加，写 "target":"她的名字"；不可攻略角色不要写 target。` + NL
      + `选择密度：这一块最多 ${cfg.choiceMax} 次选择；距离上次选择不足 ${cfg.choiceGap} 拍时不要给 choices；整体保持每 ${cfg.choiceWindow} 拍 ${cfg.choiceMin}-${cfg.choiceMax} 次选择。` + NL
      + (cfg.endless
        ? 'chapter 是当前章节名，写成「第N章 一个具体意象」。剧情推进到新阶段时更新。当前事件可以收笔，故事继续进行，不写全剧结局。'
        : 'chapter 是当前章节名，写成「第N章 一个具体意象」。故事可以收束：要结束这一部时，给 "ending":"结局标题"，并把最后几拍写成收束，不要再开新线。')
    )
  }

  affectionBrief(state) {
    const cfg = this.cfg
    const lines = []
    for (const e of this.project.romanceEntries()) {
      const value = state.affections?.[e.name] ?? e.affection ?? 0
      lines.push(`${e.name}：初始 ${e.affection ?? 0}，当前 ${value}，处于「${stage(value)}」阶段；这一阶段${stageHint(value)}`)
    }
    const non = this.project.entries
      .filter((e) => !this.project.isRomance(e) && !['me', 'player'].includes(String(e.id).toLowerCase()) && e.name !== '我')
      .map((e) => e.name)
    let text = ''
    if (lines.length) {
      text += '可攻略角色与好感度（初始值是起点，已过去；当前值才决定她现在怎么说话）：' + NL
      text += lines.map((x) => '- ' + x).join(NL) + NL
      text += '只按当前值写态度，不要把好感度数字写进正文或选项。' + NL
    }
    if (non.length) {
      text += '不可攻略角色：' + non.join('、') + '。她们没有好感度，不写恋爱向的心动、试探和暧昧，按人物卡的身份与关系写。' + NL
    }
    return text
  }

  sceneBrief(state) {
    const cfg = this.cfg
    const timePlace = this.project.timePlace()
    const current = state.scene ?? this.project.defaultScene()
    const [time, place] = current.includes('_') ? [current.split('_')[0], current.split('_').slice(1).join('_')] : ['day', placeZh('classroom')]
    const list = timePlace.map(([t, p]) => `${t}+${p}（${timeZh(t)} ${placeZh(p)}）`).join('、')
    return `当前场景：${current}（${timeZh(time)} ${placeZh(place)}）。可用场景组合：${list}。` + NL
  }

  historyText(state, limit) {
    const cfg = this.cfg
    const n = Number(limit || cfg.historyFeed)
    const recs = lineageRecords(state).slice(-n)
    if (!recs.length) return '（还没有发生任何事，这是开头。）'
    return recs
      .map((r) => (r.is_speech ? `${r.character}：「${r.text}」` : `${r.text}`))
      .join(NL)
  }

  chapterText(chapters) {
    if (!this.cfg.enableChapter) return ''
    const current = chapters?.current ?? 1
    const cur = chapterOf(chapters, current)
    const next = chapterOf(chapters, current + 1)
    let text = ''
    if (cur) {
      text += `当前章节：${cur.title ?? ''}` + NL
        + `本章开头：${cur.begin ?? ''}` + NL
        + `本章发展：${cur.develop ?? ''}` + NL
        + `本章结尾：${cur.end ?? ''}` + NL
    }
    if (next) text += `下一章开头：${next.begin ?? ''}` + NL
    return text
  }

  diaryText(state, diaries) {
    if (!diaries || !Object.keys(diaries).length) return ''
    const lines = []
    for (const [name, entries] of Object.entries(diaries)) {
      const last = entries.slice(-2)
      if (!last.length) continue
      lines.push(`${name}：` + last.map((d) => `${d.day ?? ''} ${d.text ?? ''}`).join('；'))
    }
    if (!lines.length) return ''
    return '【她们最近的日记（只作为你理解她们心态的背景，不要直接引用）】' + NL + lines.join(NL) + NL
  }

  systemPrompt(state, full, count, extra = {}) {
    let head = this.worldPrompt(full)
    if (full && head) head += NL + NL + '【重新注入】以上设定是当前唯一有效的版本，此前所有与它冲突的描写作废。'
    const write = this.writingPrompt(count, extra.director)
    const diary = this.diaryText(state, extra.diaries)
    return (
      (head ? head + NL + NL : '')
      + (write ? write + NL + NL : '')
      + this.personaPrompt(state) + NL + NL
      + this.playerRule()
      + (extra.director ? '' : this.standingRule())
      + this.newCharacterRule()
      + (this.bgmPrompt() ? this.bgmPrompt() + NL + NL : '')
      + diary
      + (extra.director ? (this.project.directorText ?? '') + NL + NL
        + '如作品规则的字段与下面不同，导演使用下面的编号格式，省略 character、is_speech 和 present_characters。' + NL : '')
      + '直接对白必须成为独立发言拍。旁白只描写动作、环境或间接转述，不得夹入带引号的直接对白。' + NL
      + this.formatBlock(extra.director, count)
    )
  }

  userPrompt(state, count, chapters) {
    const cfg = this.cfg
    const ctext = this.chapterText(chapters)
    const summary = state.summary ?? ''
    const head = ctext + (summary ? '长期摘要：' + NL + summary + NL + NL : '')
    let text = head + this.affectionBrief(state) + this.sceneBrief(state) + NL
    text += this.choiceContext(state)
    text += `标记 ${(state.flags ?? []).join(',') || '无'}，第 ${positionOf(state)} 回合，上次选择在第 ${positionOf(state, state.last_choice_turn ?? -99)} 回合。` + NL
    const limit = Math.max(1000, Number(cfg.contextLimit) || 1000000)
    const ratio = Math.max(0.1, Math.min(1, Number(cfg.contextRatio) || 0.75))
    const keep = Math.max(4, Number(cfg.summaryKeep) || 20)
    const budget = limit * ratio
    let feed = cfg.historyFeed
    let recent = this.historyText(state, feed)
    if (recent.length * 1.6 > budget) {
      feed = Math.min(feed, keep)
      recent = this.historyText(state, feed)
    }
    text += '最近发生：' + NL + recent + NL + NL
    text += `接着规划并写 ${cfg.planAhead} 拍。每拍 ${cfg.beatMin}-${cfg.beatMax} 字，最多 ${cfg.beatSentences} 句 ${cfg.beatLines} 行。`
    text += `距离上次选择不足 ${cfg.choiceGap} 拍时不要给 choices；整段保持每 ${cfg.choiceWindow} 拍 ${cfg.choiceMin}-${cfg.choiceMax} 次选择。`
    if (count && count !== cfg.planAhead) text += `这次只给 ${count} 个 beats。`
    if (positionOf(state) - positionOf(state, state.last_choice_turn ?? -99) >= cfg.choiceWindow) {
      text += '这一块必须给 choices，至少两个选项。'
    }
    return text
  }

  roleSystemPrompt(entry, state, diaries, structured = false) {
    const parts = [this.project.agentsText ?? ''].filter(Boolean)
    const world = this.worldPrompt(true)
    if (world) parts.push(world)
    if (entry.body) parts.push('【你的人设】你是「' + entry.name + '」：' + NL + entry.body)
    const details = state?.personaDetails?.[entry.id] ?? []
    if (details.length) parts.push('【当前路线中你已经历的变化】' + NL + details.map(x => '- ' + x).join(NL))
    const diary = this.diaryText(state, { [entry.name]: diaries?.[entry.name] ?? [] })
    if (diary) parts.push(diary)
    const ids = Object.keys(entry.standings ?? {})
    if (ids.length) parts.push('你的立绘 id：' + ids.join('、') + '。')
    parts.push(
      '你只写「' + entry.name + '」在这几拍里会说的话，不写旁白、不写动作、不写别人。' + NL
      + `${structured ? '提交的数据结构' : '输出 JSON'}：{"lines":[{"text":"台词","standing":立绘id,"bgm":null,"is_speech":true}]}，最多 ${this.cfg.subagentLines ?? 2} 句。无台词时提交 {"lines":[]}。` + NL
      + '台词要符合她的性格、称呼和当前好感度阶段，不要写引号。',
    )
    return parts.join(NL + NL)
  }

  choiceContext(state) {
    const route = state.path ?? []
    const decision = lineageRecords(state).findLast(record => record.path?.length < route.length && record.choices?.length)
    const choice = decision?.choices[route[decision.path.length]]
    return choice ? `玩家已选：${choice.label}${choice.react ? '。已选行动：' + choice.react : ''}` + NL : ''
  }

  roleUserPrompt(entry, state, cue, count) {
    const recent = Math.max(1, Number(this.cfg.recent ?? 8))
    const affection = state.affections?.[entry.name]
    return [
      storyEventInstruction(cue), this.sceneBrief(state),
      this.choiceContext(state),
      Number.isFinite(affection) ? `你对玩家的当前好感：${affection}。这只用于把握反应，不直接复述数值。` : '',
      '最近发生：' + NL + this.historyText(state, recent),
      `只提交本角色台词，最多 ${Math.min(count, this.cfg.subagentLines ?? 2)} 句。没有合理发言时可保持沉默。`,
    ].filter(Boolean).join(NL + NL)
  }
}

function timeZh(t) {
  return { day: '白天', dusk: '黄昏', night: '夜晚' }[t] ?? t
}

export function stage(value) {
  if (value >= 80) return '恋人'
  if (value >= 60) return '暧昧'
  if (value >= 40) return '心动'
  if (value >= 20) return '熟悉'
  return '陌生'
}

export function stageHint(value) {
  if (value >= 80) return '允许直接的亲密和依赖，但仍保留她自己的说话方式，不要突然变成另一个人。'
  if (value >= 60) return '允许靠近、试探和含糊的默许，但不主动说破。'
  if (value >= 40) return '开始在意对方，会记住细节，被点破会否认。'
  if (value >= 20) return '能主动搭话、借东西，偶尔说一句没头没尾的观察。'
  return '只回答必要的话，不主动，不接受明显的帮忙。'
}

export function chapterOf(chapters, no) {
  if (!chapters || !Array.isArray(chapters.chapters)) return null
  return chapters.chapters.find((c) => c.no === no) ?? null
}

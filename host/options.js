import { effectiveVoiceEndpoint, voiceProvider } from './voice-providers.js'

export function makeConfig(values) {
  const raw = (key, fallback = '') => {
    const v = values[key]
    return v === undefined || v === null ? fallback : String(v)
  }
  const num = (key, fallback) => {
    const n = Number.parseInt(raw(key, ''), 10)
    return Number.isFinite(n) ? n : fallback
  }
  const on = (key, fallback = false) => {
    const v = raw(key, '')
    if (v === '') return fallback
    return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase())
  }
  const cfg = {
    genre: raw('GALGAME_GENRE', '校园恋爱'),
    heroine: raw('GALGAME_HEROINE'),
    heroineAuto: on('GALGAME_HEROINE_AUTO', true),
    saveDir: raw('GALGAME_SAVE_DIR'),
    playerSprite: on('GALGAME_PLAYER_SPRITE', false),

    reinjectEvery: Math.max(5, num('GALGAME_REINJECT_EVERY', 40)),
    detailInterval: Math.max(10, num('GALGAME_DETAIL_INTERVAL', 50)),
    personaMax: Math.max(5, num('GALGAME_PERSONA_MAX', 20)),
    autoCharacter: on('GALGAME_AUTO_CHARACTER', false),
    autoCharacterMax: Math.max(1, num('GALGAME_AUTO_CHARACTER_MAX', 1)),
    tempCastMax: Math.max(1, num('GALGAME_TEMP_CAST_MAX', 2)),

    endpoint: raw('GALGAME_ENDPOINT'),
    key: raw('GALGAME_KEY'),
    model: raw('GALGAME_MODEL'),
    timeout: Math.max(5, num('GALGAME_TIMEOUT', 60)),
    thinking: num('GALGAME_THINKING', 1),

    fallbackModel: raw('GALGAME_FALLBACK_MODEL'),
    fallbackEndpoint: raw('GALGAME_FALLBACK_ENDPOINT'),
    fallbackKey: raw('GALGAME_FALLBACK_KEY'),
    doctor: on('GALGAME_DOCTOR', false),

    subagents: on('GALGAME_SUBAGENTS', false),
    subagentModel: raw('GALGAME_SUBAGENT_MODEL'),
    subagentLines: Math.max(1, num('GALGAME_SUBAGENT_LINES', 2)),
    subagentTimeout: Math.max(5, num('GALGAME_SUBAGENT_TIMEOUT', 30)),
    pacingDoctor: on('GALGAME_PACING_DOCTOR', true),
    diaryEvery: Math.max(10, num('GALGAME_DIARY_EVERY', 50)),

    usingHarness: on('GALGAME_USING_HARNESS', true),
    host: raw('GALGAME_HOST', 'harness'),
    harnessTimeout: Math.max(5, num('GALGAME_HARNESS_TIMEOUT', 45)),

    genScene: num('GALGAME_GEN_SCENE', 0),
    genStanding: num('GALGAME_GEN_STANDING', 0),
    genUiChoice: num('GALGAME_GEN_UI_CHOICE', 0),
    genUiDialogue: num('GALGAME_GEN_UI_DIALOGUE', 0),
    genUiTitle: num('GALGAME_GEN_UI_TITLE', 0),
    imageEndpoint: raw('GALGAME_IMAGE_ENDPOINT'),
    imageKey: raw('GALGAME_IMAGE_KEY') || raw('GALGAME_KEY'),
    imageModel: raw('GALGAME_IMAGE_MODEL'),
    imageProbeSize: raw('GALGAME_IMAGE_PROBE_SIZE'),
    imageTimeout: Math.max(10, num('GALGAME_IMAGE_TIMEOUT', 120)),
    imageSize: raw('GALGAME_IMAGE_SIZE', '1280*720'),
    imageSizePortrait: raw('GALGAME_IMAGE_SIZE_PORTRAIT', '960*1440'),
    artNote: raw('GALGAME_ART_NOTE'),

    voice: on('GALGAME_VOICE', false),
    voiceMode: (raw('GALGAME_VOICE_MODE', 'tts') || 'tts').toLowerCase(),
    voiceApi: (raw('GALGAME_VOICE_API', 'dashscope') || 'dashscope').toLowerCase(),
    voiceEndpoint: raw('GALGAME_VOICE_ENDPOINT'),
    voiceKey: raw('GALGAME_VOICE_KEY') || raw('GALGAME_KEY'),
    voiceModel: raw('GALGAME_VOICE_MODEL'),
    voiceName: raw('GALGAME_VOICE_NAME', 'Cherry'),
    voiceLang: raw('GALGAME_VOICE_LANG', 'Chinese'),
    voiceCloneWorkspace: raw('GALGAME_VOICE_CLONE_WORKSPACE'),
    voiceCloneModel: raw('GALGAME_VOICE_CLONE_MODEL', 'qwen-audio-3.1-tts-plus'),
    voiceClonePrefix: raw('GALGAME_VOICE_CLONE_PREFIX', 'galgame'),
    voiceFormat: (raw('GALGAME_VOICE_FORMAT', 'wav') || 'wav').toLowerCase(),
    voiceBackfill: on('GALGAME_VOICE_BACKFILL', false),
    voicePlayer: on('GALGAME_VOICE_PLAYER', false),
    voiceTimeout: Math.max(10, num('GALGAME_VOICE_TIMEOUT', 60)),

    contextLimit: Math.max(1000, num('GALGAME_CONTEXT_LIMIT', 1000000)),
    contextRatio: Math.min(1, Math.max(0.1, Number(raw('GALGAME_CONTEXT_RATIO', '0.75')) || 0.75)),
    summaryKeep: Math.max(4, num('GALGAME_SUMMARY_KEEP', 20)),
    historyKeep: Math.max(10, num('GALGAME_HISTORY_KEEP', 120)),
    historyFeed: Math.max(2, num('GALGAME_HISTORY_FEED', 8)),

    sceneMinStay: Math.max(1, num('GALGAME_SCENE_MIN_STAY', 5)),
    sceneLock: on('GALGAME_SCENE_LOCK', true),
    bgmMinStay: Math.max(1, num('GALGAME_BGM_MIN_STAY', 5)),
    shotVary: on('GALGAME_SHOT_VARY', true),

    planAhead: Math.max(1, num('GALGAME_PLAN_AHEAD', 30)),
    beatMin: Math.max(1, num('GALGAME_BEAT_MIN', 20)),
    beatMax: 0,
    beatSentences: Math.max(1, num('GALGAME_BEAT_SENTENCES', 2)),
    beatLines: Math.max(1, num('GALGAME_BEAT_LINES', 2)),

    choiceWindow: Math.max(1, num('GALGAME_CHOICE_WINDOW', 30)),
    choiceMin: Math.max(0, num('GALGAME_CHOICE_MIN', 1)),
    choiceMax: 0,
    choiceGap: Math.max(0, num('GALGAME_CHOICE_GAP', 12)),

    enableChapter: on('GALGAME_ENABLE_CHAPTER', true),
    endless: on('GALGAME_ENDLESS', true),
    chapterLength: Math.max(10, num('GALGAME_CHAPTER_LENGTH', 40)),

    textCps: Math.max(4, num('GALGAME_TEXT_CPS', 36)),
    font: raw('GALGAME_FONT', 'SourceHanSansLite.ttf'),
    titleBgm: raw('GALGAME_TITLE_BGM'),
    fontScale: Math.max(90,Math.min(115,num('GALGAME_FONT_SCALE',100))),
    logDoctor: on('GALGAME_LOG_DOCTOR',false),
    logDoctorInterval: Math.max(30,num('GALGAME_LOG_DOCTOR_INTERVAL',300)),
    dealphaEnabled: on('GALGAME_DEALPHA',true),
    dealphaNear: Math.max(0,num('GALGAME_DEALPHA_NEAR',24)),
    dealphaFar: Math.max(1,num('GALGAME_DEALPHA_FAR',46)),
    debug: on('GALGAME_DEBUG', true),
    autostart: on('GALGAME_AUTOSTART', false),
  }
  cfg.beatMax = Math.max(cfg.beatMin, num('GALGAME_BEAT_MAX', 50))
  cfg.choiceMax = Math.max(cfg.choiceMin, num('GALGAME_CHOICE_MAX', 2))
  const preset = voiceProvider(cfg.voiceApi)
  cfg.voiceEndpoint = effectiveVoiceEndpoint(cfg.voiceApi, cfg.voiceEndpoint)
  if (['mimo','openai_official'].includes(cfg.voiceApi)) { cfg.voiceKey = raw('GALGAME_VOICE_KEY'); cfg.voiceCloneModel = cfg.voiceModel || preset?.cloneModel || '' }
  cfg.voiceFormat = ['wav','mp3'].includes(cfg.voiceFormat) ? cfg.voiceFormat : 'wav'
  cfg.mock = !cfg.key
  return cfg
}

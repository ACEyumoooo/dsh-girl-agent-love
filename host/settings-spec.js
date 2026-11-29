export const SETTINGS_SPEC = [
  {
    "title": "游戏设置",
    "items": [
      {
        "key": "GALGAME_SKIP_READ",
        "label": "自动跳过已读文本",
        "hint": "",
        "default": "0",
        "type": "switch"
      },
      {
        "key": "GALGAME_SKIP_UNREAD",
        "label": "未读文本快进",
        "hint": "",
        "default": "0",
        "type": "switch"
      },
      {
        "key": "GALGAME_SKIP_CLEAR_ON_CHOICE",
        "label": "选择后的快进是否解除",
        "hint": "",
        "default": "clear",
        "type": "select",
        "options": [
          {
            "value": "clear",
            "label": "解除"
          },
          {
            "value": "keep",
            "label": "不解除"
          }
        ]
      },
      {
        "key": "GALGAME_CTRL_SCOPE",
        "label": "ctrl 键的快捷方式",
        "hint": "",
        "default": "read",
        "type": "select",
        "options": [
          {
            "value": "all",
            "label": "快进所有"
          },
          {
            "value": "read",
            "label": "仅快进已读"
          }
        ]
      },
      {
        "key": "GALGAME_AUTO_CLEAR_ON_CHOICE",
        "label": "选择后自动模式是否解除",
        "hint": "",
        "default": "clear",
        "type": "select",
        "options": [
          {
            "value": "clear",
            "label": "解除"
          },
          {
            "value": "keep",
            "label": "不解除"
          }
        ]
      },
      {
        "key": "GALGAME_HIDE_CURSOR",
        "label": "自动隐藏鼠标指针",
        "hint": "",
        "default": "0",
        "type": "select",
        "options": [
          {
            "value": "0",
            "label": "不隐藏"
          },
          {
            "value": "5",
            "label": "5 秒"
          },
          {
            "value": "10",
            "label": "10 秒"
          },
          {
            "value": "20",
            "label": "20 秒"
          }
        ]
      },
      {
        "key": "GALGAME_MOUSE_SAVE",
        "label": "存档、读档的鼠标操作",
        "hint": "",
        "default": "single",
        "type": "select",
        "options": [
          {
            "value": "single",
            "label": "单击"
          },
          {
            "value": "double",
            "label": "双击"
          }
        ]
      },
      {
        "key": "GALGAME_NOTIFY_ENABLED",
        "label": "允许提醒",
        "hint": "任务完成、需要审批或需要选择时提醒；关闭后提醒音效也一起关闭。",
        "default": "1",
        "type": "switch"
      },
      {
        "key": "GALGAME_KEEP_PANEL",
        "label": "被会话打断时自动回到游戏",
        "hint": "会话产生新内容时，DSH 会把主视图切回会话；打开后游戏会自动切回来。",
        "default": "1",
        "type": "switch"
      },
      {
        "key": "GALGAME_VOL_NOTIFY",
        "label": "提醒音效",
        "hint": "",
        "default": "50",
        "type": "slider",
        "min": 0,
        "max": 100,
        "step": 1
      },
      {
        "key": "GALGAME_WEB_PORT",
        "label": "网页端端口",
        "hint": "保存后，下次打开独立网页时使用。通过反向代理访问时，需同步修改代理目标端口。",
        "default": "3081",
        "type": "number",
        "min": 1,
        "max": 65535
      }
    ]
  },
  {
    "title": "游戏设置1",
    "sections": [
      {
        "title": "作品与角色",
        "items": [
          {
            "key": "GALGAME_GENRE",
            "label": "题材",
            "hint": "影响提示词措辞，例如校园恋爱、都市治愈、奇幻冒险。",
            "default": "校园恋爱"
          },
          {
            "key": "GALGAME_HEROINE",
            "label": "指定女主角",
            "hint": "人物卡的 name 或 id；留空时自动挑一个。",
            "default": ""
          },
          {
            "key": "GALGAME_HEROINE_AUTO",
            "label": "自动选女主角",
            "hint": "上面留空时，按初始好感度最高的人选。",
            "default": "1"
          },
          {
            "key": "GALGAME_SAVE_DIR",
            "label": "存档目录",
            "hint": "相对作品目录；留空使用 savedata/。",
            "default": ""
          },
          {
            "key": "GALGAME_PLAYER_SPRITE",
            "label": "玩家「我」的立绘",
            "hint": "开启后需要人物卡和立绘文件，默认关闭。",
            "default": "0"
          },
          {
            "key": "GALGAME_FLOATING_WIDGETS",
            "label": "允许悬浮窗",
            "hint": "",
            "default": "1",
            "type": "switch"
          }
        ]
      },
      {
        "title": "世界观与注入",
        "items": [
          {
            "key": "GALGAME_DETAIL_INTERVAL",
            "label": "长期设定回写间隔",
            "hint": "每多少拍把新剧情里值得记住的设定并回人物卡。",
            "default": "50"
          },
          {
            "key": "GALGAME_PERSONA_MAX",
            "label": "长期设定上限",
            "hint": "人物卡「剧情设定」最多保留多少条。",
            "default": "20"
          },
          {
            "key": "GALGAME_AUTO_CHARACTER",
            "label": "允许新增角色",
            "hint": "模型可以在剧情里加新人物，并自动写成人物卡。",
            "default": "0"
          },
          {
            "key": "GALGAME_AUTO_CHARACTER_MAX",
            "label": "每批新增角色上限",
            "hint": "一次最多新建几个正式角色。",
            "default": "1",
            "type": "number"
          },
          {
            "key": "GALGAME_TEMP_CAST_MAX",
            "label": "临时配角上限",
            "hint": "一次最多几个只出现一批的路人。",
            "default": "2"
          }
        ]
      },
      {
        "title": "场景与镜头",
        "items": [
          {
            "key": "GALGAME_SCENE_MIN_STAY",
            "label": "场景最短停留",
            "hint": "同一背景至少停留多少拍才允许切换。",
            "default": "5"
          },
          {
            "key": "GALGAME_SCENE_LOCK",
            "label": "场景锁定",
            "hint": "一批最多换一次场，且要满足最短停留。",
            "default": "1"
          },
          {
            "key": "GALGAME_SHOT_VARY",
            "label": "镜头变化",
            "hint": "让立绘远近有变化。",
            "default": "1"
          }
        ]
      },
      {
        "title": "上下文与记忆",
        "items": [
          {
            "key": "GALGAME_SUMMARY_KEEP",
            "label": "压缩保留拍数",
            "hint": "压缩时保留最近多少拍原文。",
            "default": "20"
          },
          {
            "key": "GALGAME_HISTORY_KEEP",
            "label": "剧情树保留",
            "hint": "最多保留多少拍记录。",
            "default": "120"
          }
        ]
      },
      {
        "title": "剧情节奏",
        "items": [
          {
            "key": "GALGAME_PLAN_AHEAD",
            "label": "每批拍数",
            "hint": "一次预生成多少拍；慢模型可调小。",
            "default": "20"
          },
          {
            "key": "GALGAME_BEAT_MIN",
            "label": "每拍最少字数",
            "hint": "",
            "default": "20"
          },
          {
            "key": "GALGAME_BEAT_MAX",
            "label": "每拍最多字数",
            "hint": "",
            "default": "50"
          },
          {
            "key": "GALGAME_BEAT_SENTENCES",
            "label": "每拍最多句数",
            "hint": "",
            "default": "2"
          },
          {
            "key": "GALGAME_BEAT_LINES",
            "label": "每拍最多行数",
            "hint": "",
            "default": "2"
          }
        ]
      },
      {
        "title": "选项框密度",
        "items": [
          {
            "key": "GALGAME_CHOICE_WINDOW",
            "label": "选择统计窗口",
            "hint": "每多少拍统计一次选择次数。",
            "default": "30"
          },
          {
            "key": "GALGAME_CHOICE_MIN",
            "label": "窗口内最少选择",
            "hint": "",
            "default": "1",
            "type": "number"
          },
          {
            "key": "GALGAME_CHOICE_MAX",
            "label": "窗口内最多选择",
            "hint": "",
            "default": "2"
          },
          {
            "key": "GALGAME_CHOICE_GAP",
            "label": "两次选择最短间隔",
            "hint": "拍数。",
            "default": "12"
          }
        ]
      },
      {
        "title": "章节",
        "items": [
          {
            "key": "GALGAME_ENABLE_CHAPTER",
            "label": "启用章节",
            "hint": "按章节推进并生成章节名。",
            "default": "1"
          },
          {
            "key": "GALGAME_ENDLESS",
            "label": "无限故事",
            "hint": "不写结局，章节一直往后接。",
            "default": "1"
          },
          {
            "key": "GALGAME_CHAPTER_LENGTH",
            "label": "每章拍数",
            "hint": "到 60% 时提前准备下一章大纲。",
            "default": "40"
          }
        ]
      }
    ]
  },
  {
    "title": "模型",
    "sections": [
      {
        "title": "接入方式",
        "items": [
          {
            "key": "GALGAME_USING_HARNESS",
            "label": "使用 Harness 模型",
            "hint": "默认开启；关闭后改用下面的接口与密钥。",
            "default": "1"
          },
          {
            "key": "GALGAME_HOST",
            "label": "启动来源标记",
            "hint": "内部使用，保持 harness。",
            "default": "harness",
            "type": "select",
            "options": [
              {
                "value": "harness",
                "label": "Harness"
              },
              {
                "value": "standalone",
                "label": "独立"
              }
            ]
          },
          {
            "key": "GALGAME_HARNESS_TIMEOUT",
            "label": "Harness 等待超时",
            "hint": "秒。",
            "default": "45"
          },
          {
            "key": "GALGAME_ENDPOINT",
            "label": "对话接口地址",
            "hint": "OpenAI 兼容的 chat/completions 地址；留空则用 Harness 模型。",
            "default": ""
          },
          {
            "key": "GALGAME_KEY",
            "label": "对话密钥",
            "hint": "留空则用 Harness 模型；也可以写在 key.txt。",
            "default": ""
          },
          {
            "key": "GALGAME_MODEL",
            "label": "对话模型名",
            "hint": "留空则用 Harness 模型。",
            "default": ""
          },
          {
            "key": "GALGAME_TIMEOUT",
            "label": "单次请求超时",
            "hint": "秒。超时后由自愈补安全过渡。",
            "default": "60"
          },
          {
            "key": "GALGAME_THINKING",
            "label": "思考强度",
            "hint": "数值越高越慢；默认最低。",
            "default": "1"
          }
        ]
      },
      {
        "title": "备用与自愈",
        "items": [
          {
            "key": "GALGAME_FALLBACK_MODEL",
            "label": "备用模型",
            "hint": "主模型报错时自动切换；留空不启用。",
            "default": ""
          },
          {
            "key": "GALGAME_FALLBACK_ENDPOINT",
            "label": "备用接口地址",
            "hint": "留空沿用主接口。",
            "default": ""
          },
          {
            "key": "GALGAME_FALLBACK_KEY",
            "label": "备用密钥",
            "hint": "留空沿用主密钥。",
            "default": ""
          },
          {
            "key": "GALGAME_DOCTOR",
            "label": "使用 DSH 自愈",
            "hint": "坏 JSON 自动修复、连续失败补安全过渡、新立绘自动校准取景。",
            "default": "1"
          }
        ]
      },
      {
        "title": "多智能体",
        "items": [
          {
            "key": "GALGAME_SUBAGENTS",
            "label": "子智能体模式",
            "hint": "每个角色单独生成台词，主模型补旁白并排序。",
            "default": "0"
          },
          {
            "key": "GALGAME_SUBAGENT_MODEL",
            "label": "子智能体模型",
            "hint": "留空沿用主模型。",
            "default": ""
          },
          {
            "key": "GALGAME_SUBAGENT_LINES",
            "label": "每个角色每轮台词数",
            "hint": "子调用时每人写几句。",
            "default": "2"
          },
          {
            "key": "GALGAME_DIARY_EVERY",
            "label": "日记间隔",
            "hint": "每多少拍让角色写一次日记。",
            "default": "50"
          },
          {
            "key": "GALGAME_PACING_DOCTOR",
            "label": "节奏自愈",
            "hint": "卡顿时自动收紧上下文、分批派发并放宽超时，只影响本次运行。",
            "default": "1",
            "type": "switch"
          }
        ]
      },
      {
        "title": "上下文",
        "items": [
          {
            "key": "GALGAME_REINJECT_EVERY",
            "label": "重注入间隔",
            "hint": "每多少拍完整重灌一次世界观与人物卡，防止写偏。",
            "default": "40"
          },
          {
            "key": "GALGAME_CONTEXT_LIMIT",
            "label": "上下文预算",
            "hint": "估算 token 上限，超出后压缩历史。",
            "default": "1000000"
          },
          {
            "key": "GALGAME_CONTEXT_RATIO",
            "label": "上下文压缩比例",
            "hint": "超过预算的这个比例就开始压缩。",
            "default": "0.75"
          },
          {
            "key": "GALGAME_HISTORY_FEED",
            "label": "喂给模型的近况",
            "hint": "每次请求带上最近多少拍原文。",
            "default": "8"
          }
        ]
      }
    ]
  },
  {
    "title": "生图",
    "items": [
      {
        "key": "GALGAME_GEN_SCENE",
        "label": "背景生图",
        "hint": "缺背景时用生图模型补，关闭则用渐变兜底。",
        "default": "0",
        "type": "select",
        "options": [
          {
            "value": "0",
            "label": "关"
          },
          {
            "value": "1",
            "label": "开"
          }
        ]
      },
      {
        "key": "GALGAME_GEN_STANDING",
        "label": "立绘生图",
        "hint": "缺立绘时用生图模型补，关闭则用剪影兜底。",
        "default": "0",
        "type": "select",
        "options": [
          {
            "value": "0",
            "label": "关"
          },
          {
            "value": "1",
            "label": "开"
          }
        ]
      },
      {
        "key": "GALGAME_GEN_UI_CHOICE",
        "label": "选项框装饰生图",
        "hint": "缺 picture/ui/choice 时补。",
        "default": "0"
      },
      {
        "key": "GALGAME_GEN_UI_DIALOGUE",
        "label": "对话栏装饰生图",
        "hint": "缺 picture/ui/dialogue 时补。",
        "default": "0"
      },
      {
        "key": "GALGAME_GEN_UI_TITLE",
        "label": "首页装饰生图",
        "hint": "缺 picture/ui/title 时补。",
        "default": "0"
      },
      {
        "key": "GALGAME_IMAGE_ENDPOINT",
        "label": "生图接口",
        "hint": "OpenAI 兼容的 images/generations 地址。",
        "default": ""
      },
      {
        "key": "GALGAME_IMAGE_KEY",
        "label": "生图密钥",
        "hint": "留空复用对话密钥。",
        "default": ""
      },
      {
        "key": "GALGAME_IMAGE_MODEL",
        "label": "生图模型",
        "hint": "例如 wanx2.1-t2i-turbo。",
        "default": ""
      },
      {
        "key": "GALGAME_IMAGE_SIZE",
        "label": "背景出图尺寸",
        "hint": "宽*高，例如 1280*720。",
        "default": "1280*720"
      },
      {
        "key": "GALGAME_IMAGE_SIZE_PORTRAIT",
        "label": "立绘出图尺寸",
        "hint": "宽*高，例如 960*1440。",
        "default": "960*1440"
      },
      {
        "key": "GALGAME_ART_NOTE",
        "label": "统一画风说明",
        "hint": "会追加到每条生图提示里。",
        "default": "日系校园恋爱视觉小说，干净线条，柔和自然光，低饱和蓝灰配暖橙点缀，人物比例写实偏二次元，背景轻微景深"
      },
      {
        "key": "GALGAME_IMAGE_PROBE_SIZE",
        "label": "最小试用尺寸",
        "hint": "未知模型按官方文档填写，如512*512；未确认不自动试用。",
        "default": ""
      },
      {
        "key": "GALGAME_DEALPHA",
        "label": "立绘自动去底",
        "default": "1"
      },
      {
        "key": "GALGAME_DEALPHA_NEAR",
        "label": "去底近阈值",
        "default": "24"
      },
      {
        "key": "GALGAME_DEALPHA_FAR",
        "label": "去底远阈值",
        "default": "46"
      }
    ]
  },
  {
    "title": "画面显示",
    "items": [
      {
        "key": "GALGAME_DISPLAY_MODE",
        "label": "显示模式",
        "hint": "",
        "default": "window",
        "type": "select",
        "options": [
          {
            "value": "window",
            "label": "窗口"
          },
          {
            "value": "fullscreen",
            "label": "全屏"
          }
        ]
      },
      {
        "key": "GALGAME_ASPECT",
        "label": "画面比例",
        "hint": "",
        "default": "16:9",
        "type": "select",
        "options": [
          {
            "value": "16:9",
            "label": "16:9"
          },
          {
            "value": "4:3",
            "label": "4:3"
          }
        ]
      }
    ]
  },
  {
    "title": "文本",
    "items": [
      {
        "key": "GALGAME_DIALOG_ALPHA",
        "label": "对话框不透明度",
        "hint": "",
        "default": "100",
        "type": "slider",
        "min": 0,
        "max": 100,
        "step": 1
      },
      {
        "key": "GALGAME_COLOR_DIALOGUE",
        "label": "普通对话框",
        "hint": "",
        "default": "#fffcf6",
        "type": "color"
      },
      {
        "key": "GALGAME_COLOR_UNREAD",
        "label": "未读文字",
        "hint": "",
        "default": "#242a32",
        "type": "color"
      },
      {
        "key": "GALGAME_COLOR_READ",
        "label": "已读文字",
        "hint": "",
        "default": "#525a64",
        "type": "color"
      },
      {
        "key": "GALGAME_FONT",
        "label": "字体",
        "hint": "",
        "default": "",
        "type": "font"
      },
      {
        "key": "GALGAME_TEXT_CPS",
        "label": "打字机速度",
        "hint": "",
        "default": "36",
        "afterPreview": true,
        "type": "slider",
        "min": 10,
        "max": 120,
        "step": 1
      },
      {
        "key": "GALGAME_COLOR_VIEWPOINT",
        "label": "视点变更时的对话框",
        "hint": "仅人物台词的viewpoint_changed生效；不含旁白。",
        "default": "#F5DFB6"
      },
      {
        "key": "GALGAME_FONT_SCALE",
        "label": "界面字号比例",
        "type": "slider",
        "min": 90,
        "max": 115,
        "step": 1,
        "default": "100"
      }
    ]
  },
  {
    "title": "音频",
    "items": [
      {
        "key": "GALGAME_VOICE",
        "label": "启用语音",
        "hint": "角色台词先合成语音再播放。",
        "default": "0"
      },
      {
        "key": "GALGAME_VOICE_MODE",
        "label": "生成模式",
        "hint": "文生声，或声生声克隆。",
        "default": "tts",
        "type": "select",
        "options": [
          {
            "value": "tts",
            "label": "TTS"
          },
          {
            "value": "clone",
            "label": "克隆"
          }
        ]
      },
      {
        "key": "GALGAME_VOICE_API",
        "label": "语音供应商",
        "hint": "",
        "default": "dashscope",
        "type": "select",
        "options": [
          {
            "value": "dashscope",
            "label": "阿里云"
          },
          {
            "value": "mimo",
            "label": "MiMo"
          },
          {
            "value": "openai_official",
            "label": "OpenAI"
          },
          {
            "value": "other",
            "label": "其他"
          },
          {
            "value": "openai",
            "label": "其他（旧OpenAI兼容配置）"
          }
        ]
      },
      {
        "key": "GALGAME_VOICE_ENDPOINT",
        "label": "语音接口",
        "hint": "阿里云、MiMo、OpenAI使用内置地址；其他服务填写自己的网址。",
        "default": ""
      },
      {
        "key": "GALGAME_VOICE_KEY",
        "label": "语音密钥",
        "hint": "",
        "default": ""
      },
      {
        "key": "GALGAME_VOICE_MODEL",
        "label": "语音模型",
        "hint": "",
        "default": ""
      },
      {
        "key": "GALGAME_VOICE_NAME",
        "label": "默认音色",
        "hint": "OpenAI克隆时填写已授权voice_ ID；MiMo克隆使用人物参考音频。",
        "default": "Cherry"
      },
      {
        "key": "GALGAME_VOICE_LANG",
        "label": "语音语种",
        "hint": "",
        "default": "Chinese",
        "type": "select",
        "options": [
          {
            "value": "Auto",
            "label": "自动"
          },
          {
            "value": "Chinese",
            "label": "中文"
          },
          {
            "value": "English",
            "label": "英文"
          },
          {
            "value": "Japanese",
            "label": "日文"
          },
          {
            "value": "Korean",
            "label": "韩文"
          },
          {
            "value": "German",
            "label": "德文"
          },
          {
            "value": "French",
            "label": "法文"
          },
          {
            "value": "Spanish",
            "label": "西班牙文"
          },
          {
            "value": "Italian",
            "label": "意大利文"
          },
          {
            "value": "Portuguese",
            "label": "葡萄牙文"
          },
          {
            "value": "Russian",
            "label": "俄文"
          }
        ]
      },
      {
        "key": "GALGAME_VOICE_CLONE_WORKSPACE",
        "label": "声音复刻空间",
        "hint": "百炼业务空间 WorkspaceId，克隆模式必填。",
        "default": ""
      },
      {
        "key": "GALGAME_VOICE_CLONE_MODEL",
        "label": "声音复刻模型",
        "hint": "必须与合成模型一致。",
        "default": "qwen-audio-3.1-tts-plus"
      },
      {
        "key": "GALGAME_VOICE_CLONE_PREFIX",
        "label": "声音复刻前缀",
        "hint": "只能数字和英文，最长 10 位。",
        "default": "galgame"
      },
      {
        "key": "GALGAME_VOICE_FORMAT",
        "label": "音频格式",
        "hint": "",
        "default": "wav",
        "type": "select",
        "options": [
          {
            "value": "wav",
            "label": "WAV"
          },
          {
            "value": "mp3",
            "label": "MP3"
          }
        ]
      },
      {
        "key": "GALGAME_VOICE_PLAYER",
        "label": "玩家的语音",
        "hint": "开启后「我」的台词也会合成。",
        "default": "0"
      },
      {
        "key": "GALGAME_VOICE_TIMEOUT",
        "label": "单条语音超时",
        "hint": "秒。",
        "default": "60"
      },
      {
        "key": "GALGAME_VOL_MASTER",
        "label": "主音量",
        "hint": "",
        "default": "80",
        "type": "slider",
        "min": 0,
        "max": 100,
        "step": 1
      },
      {
        "key": "GALGAME_VOL_BGM",
        "label": "BGM",
        "hint": "",
        "default": "80",
        "type": "slider",
        "min": 0,
        "max": 100,
        "step": 1
      },
      {
        "key": "GALGAME_VOL_BGM_TALK",
        "label": "BGM，角色说话时",
        "hint": "",
        "default": "60",
        "type": "slider",
        "min": 0,
        "max": 100,
        "step": 1
      },
      {
        "key": "GALGAME_VOL_SFX",
        "label": "游戏音效",
        "hint": "",
        "default": "80",
        "type": "slider",
        "min": 0,
        "max": 100,
        "step": 1
      },
      {
        "key": "GALGAME_VOL_VOICE",
        "label": "角色语音",
        "hint": "",
        "default": "90",
        "type": "slider",
        "min": 0,
        "max": 100,
        "step": 1
      },
      {
        "key": "GALGAME_BGM_MIN_STAY",
        "label": "BGM 最短停留",
        "hint": "防止音乐频繁切换。",
        "default": "5"
      },
      {
        "key": "GALGAME_TITLE_BGM",
        "label": "标题BGM",
        "hint": "独立选择已登记BGM编号，留空不播。",
        "default": ""
      }
    ]
  },
  {
    "title": "键盘",
    "hint": "请留意浏览器按键冲突",
    "items": [
      {
        "key": "GALGAME_KEY_SAVE",
        "label": "打开存档界面",
        "hint": "",
        "default": "F2+S",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_LOAD",
        "label": "打开读档界面",
        "hint": "",
        "default": "F3+L",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_QUICKSAVE",
        "label": "快速存档",
        "hint": "",
        "default": "F11",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_QUICKLOAD",
        "label": "快速读档",
        "hint": "",
        "default": "F12",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_SETTINGS",
        "label": "打开设置",
        "hint": "",
        "default": "F8",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_FULLSCREEN",
        "label": "窗口全屏切换",
        "hint": "",
        "default": "F4",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_ADVANCE",
        "label": "下一句 / 确定",
        "hint": "",
        "default": "Enter",
        "type": "keybind",
        "restrict": [
          "Enter",
          "Space"
        ]
      },
      {
        "key": "GALGAME_KEY_AUTO",
        "label": "自动模式",
        "hint": "",
        "default": "F6+A",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_SKIP",
        "label": "快进模式",
        "hint": "",
        "default": "F7+F",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_CTRL",
        "label": "ctrl 快进",
        "hint": "",
        "default": "Ctrl",
        "type": "keybind",
        "restrict": [
          "Control",
          "Ctrl"
        ]
      },
      {
        "key": "GALGAME_KEY_HISTORY",
        "label": "打开历史记录",
        "hint": "",
        "default": "F5+R",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_HISTORY_PREV",
        "label": "历史记录上一页",
        "hint": "",
        "default": "PageUp",
        "type": "keybind",
        "restrict": [
          "PageUp"
        ]
      },
      {
        "key": "GALGAME_KEY_HISTORY_NEXT",
        "label": "历史记录下一页",
        "hint": "",
        "default": "PageDown",
        "type": "keybind",
        "restrict": [
          "PageDown"
        ]
      },
      {
        "key": "GALGAME_KEY_BACK",
        "label": "上一句",
        "hint": "",
        "default": "Backspace",
        "type": "keybind",
        "restrict": [
          "Backspace"
        ]
      },
      {
        "key": "GALGAME_KEY_REWIND",
        "label": "快退",
        "hint": "",
        "default": "D",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_TITLE",
        "label": "返回标题",
        "hint": "",
        "default": "F10",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_HIDE",
        "label": "隐藏对话框",
        "hint": "",
        "default": "Delete",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_VOICE_REPLAY",
        "label": "语音重播",
        "hint": "",
        "default": "F9",
        "type": "keybind"
      },
      {
        "key": "GALGAME_KEY_VOICE_FAV",
        "label": "语音收藏",
        "hint": "",
        "default": "V",
        "type": "keybind"
      }
    ]
  },
  {
    "title": "调试",
    "items": [
      {
        "key": "GALGAME_DEBUG",
        "label": "调试日志",
        "hint": "在存档目录记录引擎调试、模型请求和最近 100 拍。请求日志含脱敏后的提示词和模型输出。",
        "default": "1"
      },
      {
        "key": "GALGAME_AUTOSTART",
        "label": "跳过主菜单",
        "hint": "仅给自动化流程用。",
        "default": "0"
      },
      {
        "key": "GALGAME_LOG_DOCTOR",
        "label": "定时日志诊断",
        "default": "0"
      },
      {
        "key": "GALGAME_LOG_DOCTOR_INTERVAL",
        "label": "诊断间隔秒",
        "default": "300",
        "min": 30
      }
    ]
  }
]

export const SETTINGS_DEFAULTS = Object.fromEntries(
  SETTINGS_SPEC.flatMap((group) => (group.sections || [group]).flatMap((block) => block.items.map((item) => [item.key, item.default]))),
)

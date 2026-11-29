# DSH Girl Agent Love

[简体中文](README.md)

DSH Girl Agent Love is a visual novel plugin for DeepSeek Harness. Create a galgame of your very own!

## Contents

- [Project structure](#project-structure)
- [Character cards and worldbuilding](#character-cards-and-worldbuilding)
- [Images](#images)
- [Audio](#audio)
- [Saves and records](#saves-and-records)
- [Subagent mode](#subagent-mode)
- [Self-healing](#self-healing)
- [Copyright and licensing](#copyright-and-licensing)
- [Start a new project](#start-a-new-project)
- [How to use it](#how-to-use-it)
- [FAQ](#faq)

## Project structure

The plugin's `template/` directory contains a starter project, and `skills/girl-agent-love-config/` contains the setup guide. Keep your game project in a separate directory so you can keep using it after updating the plugin.

```text
project-directory/
├── game/
│   ├── seikai.md
│   ├── prompt.md
│   ├── director.md
│   ├── agents.md
│   ├── opening.json                 Optional scripted opening
│   ├── persona/<character-id>.md
│   ├── picture/scene/<time>_<location>.<extension>
│   ├── picture/standing/<character-id>/<number>.<extension>
│   ├── voice_example/<character-id>.<extension>
│   └── bgm/<number>.<extension> and bgm.md
└── savedata/
    ├── settings.json
    └── Saves, story records, and logs
```

## Character cards and worldbuilding

Character cards go in `game/persona/<english id>.md`, one file per character. The file name must match the frontmatter `id`, and files starting with an underscore are not loaded. `me.md` is the player character.

Common frontmatter fields:

```yaml
---
id: aya
name: aya
gender: female
aliases: [murasame, murasame sama]
lead: true
romance: true
affection: 0
voice_name: Serena
---
```

1. `lead` marks the heroine, `romance` decides whether affection is tracked, and `affection` is the starting value.
2. If a character has a special way of addressing someone, put it in that speaker's own card. For example, *Tomotake Yoshino* calls *Murasame* 「Murasame sama」, so you write it in their `## 角色详细介绍` (Character details) section like this:

Tomotake Yoshino's character details:

```markdown
Calls Murasame 「Murasame sama」
```

Murasame's character details:

```markdown
Most people call me 「Murasame sama」 besides 「Goshujin」. I think it's too formal, but I never asked them to stop.
```

Otherwise the model and the engine can't connect and you'll get a bug.

3. Use `female` or `male` for `gender` in these examples. DSH also accepts `other`.
4. `voice_name` selects an ID supported by your speech provider, such as `Serena` for Alibaba Cloud Bailian TTS or an authorized `voice_` ID for an OpenAI cloned voice.
5. The body is written in four sections: an opening paragraph, character details, appearance and body language, and sprites. Character details is fed to the model whole, so the more specific it is the better. You can look at Bangumi, Moegirlpedia, and similar wikis for reference (please don't copy). In appearance and body language, the more detail you write, the more accurate sprite generation becomes and the more accurately the story and sprites are produced. **Sprites must use numeric ids.**

Example. Use the `## 立绘` heading so DSH can find the sprite entries.

```markdown
## 立绘

### 立绘 1

id: 1
clothes: kimono girl
action: standing, hands folded in front
expression: mouth open, eyes wide, looking surprised
when: everyday moments when she is surprised

id: 2
clothes: school uniform girl
action: standing, hands folded in front
expression: mouth open, eyes wide, looking surprised
when: surprised while wearing the school uniform
```

6. `game/seikai.md` is the worldview, written in seven sections: synopsis (`一句话`), era and place (`时代与地点`), world rules (`世界规则`), main locations (`主要场所`), character relationships (`人物关系`), taboos and boundaries (`禁忌与尺度`), and current situation (`当前局势`). Match the location IDs to the background filenames in `game/picture/scene/`.

## Images

### Character sprites

Put sprites in `game/picture/standing/<character-id>/<number>.<extension>`. For example, `game/picture/standing/aya/1.png` is Aya's sprite 1. PNG or WebP with a transparent background works well. To ensure a particular variant appears, provide its numbered file. When that file is missing, the game may use another sprite for the same character.

### Backgrounds

Put backgrounds in `game/picture/scene/`. Start the filename with `day_`, `dusk_`, or `night_`, as in `dusk_library.jpg`. PNG, JPEG, and WebP are recommended.

In **Settings → Image Generation**, enter the endpoint, model, and minimum test image size, then run a single image test. Background and sprite generation have separate switches. When enabled, the game generates missing images as needed. To prepare a full set before playing, import your own images or use an image generation tool available in your DSH session.

## Audio

### Character voices

Enable character voices in **Settings → Audio**. Choose Alibaba Cloud Model Studio, MiMo, OpenAI, or another compatible provider, then enter your key in the plugin settings. Use the one-shot voice test to check the setup.

For voice cloning, Alibaba Cloud reads `game/voice_example/<character-id>.wav`, and MiMo reads a matching WAV or MP3. With OpenAI, enter a custom voice ID authorized for your account in **Default Voice** or in the character card's `voice_name` field. Use voices and recordings you have permission to use.

### Background music

Put music in `game/bgm/` and use numeric filenames such as `1.ogg`. In `bgm.md` in the same directory, describe the scenes each track fits. Supported formats include MP3, OGG, WAV, M4A, and FLAC.

## Saves and records

Saves, story records, and settings live in the project's `savedata/` directory. **Continue** on the main menu loads the quick save. Manage regular saves in the save and load screen. When you return to a choice, previously generated branches are retained. Selecting the same option again can resume the story already written for it.

For troubleshooting, see `savedata/errors.log`. Turn on debug logging to inspect model requests and responses. Review logs before sharing them, as they may include story and character details.

## Subagent mode

1. Each non-player character card gets its own subagent call. The subagent reads its character card, the worldbuilding, `game/agents.md`, and recent story events. The parent model follows `game/director.md` to add narration, reorder story beats, and write choices. Character dialogue is inserted verbatim. This can make the characters feel more convincing.
2. Subagents can finish at different speeds or return invalid output. In those cases, the game may fall back to a simpler result to keep the story moving.
3. With subagent mode off, one model writes all the text, which tends to be more stable.
4. You can edit `game/director.md` and `game/agents.md` directly. The plugin uses its built-in rules if either file is missing or empty. The director periodically reloads the full setting based on the number of story beats and the `GALGAME_REINJECT_EVERY` setting.

## Self-healing

Pacing self-healing attempts to adjust context size, subagent dispatch, and timeouts when wait times increase. These adjustments apply to the current run. Scheduled log diagnostics can inspect the logs. When DSH self-healing is enabled and a host model is available, diagnostics can also offer suggestions based on redacted statistics.

## Copyright and licensing

The plugin is open source under the **Apache License 2.0 (Apache-2.0)**. When distributing the plugin or a modified version, follow the [LICENSE](LICENSE), retain the copyright and license notices, and include [NOTICE](NOTICE).

## Start a new project

1. In the Galgame panel, open **Settings → Game Settings → Project Directory**. Select a separate empty directory and let the plugin initialize the template.
2. Write the worldbuilding and character cards, then add backgrounds and sprites. You can provide `game/opening.json` to specify an opening scene.
3. In **Settings → Model**, confirm that **Use Harness Model** is enabled. Enable subagents, voices, or on-demand image generation as needed.
4. Return to the main menu and select **Start Game**.

## How to use it

### Method 1 · Use the setup guide

Tell DSH, “Use gal-guide to help me set up Girl Agent Love.” If it does not find the guide automatically, ask it to read the [setup guide](skills/girl-agent-love-config/SKILL.md) in the plugin directory.

- **Quick mode.** Describe your world, characters, and the sprites you want. The guide helps write the setting, organize assets, and fill in gaps.
- **Advanced mode.** Provide the worldbuilding and backgrounds first, followed by the character cards and sprites. The guide checks their formats and identifies missing items. It asks before changing your existing files.

Both modes use the DSH model. You can choose whether to enable character voices and subagents. When setup is complete, start the game from the Galgame main menu.

### Method 2 · Open an existing project

If someone shares a game with you, enter its directory in **Game Settings → Project Directory**. Restart DSH and you're ready to play.

## FAQ

**Can I make an otome game or a game aimed at women?**

Of course. Even though “Girl” is in the name, you can ask your AI to help create a game aimed at women. The default setup uses a male protagonist and female romance interests.

**Can I distribute my game with this framework or sell it commercially?**

Yes. The Apache License 2.0 permits use, modification, and redistribution, including commercial distribution with your work. You can publish or sell the characters, sprites, backgrounds, script, and music you own, subject to the Apache License 2.0 terms for the framework. Please credit the framework and respect the rights of other visual novel creators.

**Why are the UI and UX so rough?**

I'm no artist. The UI was made with 6.2 Sol, and I rolled back quite a few changes. If you care about the look and feel, the framework gives you room to design your own interface. Have fun with it!

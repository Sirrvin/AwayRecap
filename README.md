# AwayRecap

A [Vencord](https://github.com/Vendicated/Vencord) plugin that keeps a recap of everything that happens while you're away from your PC: who joined and left your voice channel, who talked and for how long, every message, edit and deleted message. It also records the call's audio. When you come back, you can replay all of it, synced second by second.

Made by **reo**.

## Features

- **Knows when you're away.** It starts after a few minutes without keyboard or mouse input (you choose how many), or the moment you lock your PC. You can also start it by hand with **Step away now**.
- **Starts from when you actually left.** It keeps a short rolling log, so the recap begins at your last input, not when the plugin noticed you were gone.
- **Records the call.** By default it records only Discord's own audio, taken straight from the Discord process. That works with any output device or mixer (Voicemeeter included), and nothing else playing on your PC gets in. It's about 26 MB per hour. You can also record video of the Discord window.
- **Replays the room.** Your voice channel is drawn just like Discord's channel list: who's there, mute and deafen state, streams and cameras, and a green ring plus sound bars on whoever is talking. People fade in and out as they join and leave.
- **Activity feed.** Messages look like Discord's own chat (markdown, emojis, attachments, embeds, stickers, replies), next to voice events like "joined", "unmuted" and "talked for 12s". Click anything to jump the replay to that moment.
- **Deleted and edited messages are kept.** That includes messages sent before you left and deleted while you were gone.
- **Only real mentions.** @everyone, @here and role pings don't count as mentions.
- **Profiles everywhere.** Click any name or avatar to open their Discord profile.
- **Timeline.** Green stretches mark talking, and coloured ticks mark joins, leaves, messages and mentions. Hover to see what happened there.
- **Native look.** It uses Discord's own theme colours, so it matches your theme.

## Requirements

- **Windows 10 (version 2004 or newer) or Windows 11**, with the Discord desktop app.
- **Vencord built from source**, because user plugins need it. See [Vencord's guide](https://docs.vencord.dev/installing/custom-plugins/).
- **[ffmpeg](https://ffmpeg.org/) on your PATH** to save audio, for example with `winget install Gyan.FFmpeg`. If ffmpeg is missing, everything except the recording still works.

## Install

### Easy install (one command)

Open **PowerShell** and paste this:

```powershell
irm https://raw.githubusercontent.com/Sirrvin/AwayRecap/main/install.ps1 | iex
```

Or download **AwayRecap-Installer.bat** from [Releases](https://github.com/Sirrvin/AwayRecap/releases) and double-click it.

The installer:

1. Installs anything missing (Git, Node.js, pnpm and ffmpeg) with winget.
2. Downloads Vencord's source into your user folder, or uses the copy you already have there.
3. Adds AwayRecap and builds Vencord.
4. Installs it into Discord. A small window opens so you can pick which Discord to use.

When it's done, quit Discord from the system tray and open it again. AwayRecap is on by default. Run the same command again any time to update.

### Manual install

1. Go to your Vencord source folder and clone this repo into `src/userplugins`. The folder name must end in `.discordDesktop`:

   ```powershell
   git clone https://github.com/Sirrvin/AwayRecap src/userplugins/awayRecap.discordDesktop
   ```

   Or download the latest zip from [Releases](https://github.com/Sirrvin/AwayRecap/releases) and extract it to `src/userplugins/awayRecap.discordDesktop`.

2. Build and inject Vencord:

   ```powershell
   pnpm build
   pnpm inject
   ```

3. Fully restart Discord (quit it from the system tray), then enable **AwayRecap** under Settings → Vencord → Plugins.

A clock-with-arrow button shows up in Discord's title bar. Click it to open your recaps. You can also use `/awayrecap`.

## Settings

| Setting | Default |
| --- | --- |
| Minutes idle before you count as away | 3 |
| Locking your PC counts as away | On |
| What to record | Voice audio only |
| Video quality (video mode only) | Data saver, 720p 8 fps |
| What happens when you come back | Show a notification |
| Log DMs, mentions and the channel you had open | On |
| How many recaps to keep | 25 |

Recordings are saved in `Videos\Discord Away Recaps`. Older recaps and their recordings are deleted automatically once you go over the limit.

## Privacy

Everything stays on your PC. Nothing is uploaded anywhere. Recording other people can require their consent depending on where you and they live, so make sure you're allowed to record before you use the audio or video features.

## License

GPL-3.0-or-later, like Vencord itself.

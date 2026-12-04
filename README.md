# VoiceOS for YouTube

Use VoiceOS Agent Mode to control YouTube in Chrome and save video moments to Apple Notes.

## Install on macOS

You need Chrome 120 or later, Node.js 22 or later, Xcode Command Line Tools, and a version of VoiceOS that supports local integrations.

1. Run these commands from the repository folder.

   ```sh
   npm ci
   npm run setup
   ```

2. Open `chrome://extensions`, enable **Developer mode**, and use **Load unpacked** to load `dist/extension`. Open **VoiceOS for YouTube** from Chrome's Extensions menu and grant access to `www.youtube.com`. Leave **Developer mode** on. Repeat for each Chrome profile you use with VoiceOS.
3. In VoiceOS, choose **Install from folder** and select `dist/integration`. If you use VoiceOS 0.1.45, follow the [custom app setup](#custom-app-setup).
4. Open a YouTube video and say “Pause YouTube” in Agent Mode.

### Custom app setup

1. Run `npm run bootstrap:voiceos` in the repository folder. Leave it running while you create the app.
2. In VoiceOS, open **Apps → Custom → Create** and paste the URL printed in the terminal.
3. Open the new app in **My Apps**, click **Edit**, and switch from **URL** to **Command**. Paste the launch command printed in the terminal, name the app, and save it.
4. Press `Ctrl+C` in the terminal to stop the temporary setup server.

## Hands-free Agent Mode on macOS

After a one-time setup, say **“Start VoiceOS”**, wait for the recording cue, say **“Pause YouTube”**, then say **“Send VoiceOS”**. macOS listens for the two control phrases and VoiceOS records and processes the request. This setup uses an Apple silicon Mac with macOS 15 or later. The keyboard helper was tested with VoiceOS 0.1.45. VoiceOS lists custom MCP servers on Free, with 25 Agent Mode sessions per week. [Apple Vocal Shortcuts](https://support.apple.com/en-my/guide/mac-help/mchlf4548bb6/mac) · [VoiceOS plans](https://www.voiceos.com/pricing)

1. In VoiceOS, open **Settings → General → Shortcuts**. Set **Agent Mode** to left **Control + Option** and enable **Double tap** under **Hands-Free Agent**. Keep VoiceOS running. To speak Russian to the agent, enable Russian in VoiceOS language settings.
2. Run `npm run build`. In the macOS **Shortcuts** app, enable **Allow Running Scripts** in **Settings → Advanced**. Create two shortcuts, each with a **Run Shell Script** action. Use the absolute path to the helper in your build folder.

   | Shortcut name | Shell script |
   | --- | --- |
   | Start VoiceOS | `"/absolute/path/to/VoiceOS/dist/native/voiceos-hands-free" start` |
   | Send VoiceOS | `"/absolute/path/to/VoiceOS/dist/native/voiceos-hands-free" send` |

3. To verify Accessibility access for Shortcuts, temporarily use `--check` in the first script and run it inside Shortcuts. If permission is missing, allow **Shortcuts** in **System Settings → Privacy & Security → Accessibility**, then rerun the check. Restore the `start` argument after the check passes.
4. Open **System Settings → Accessibility → Vocal Shortcuts**. Add an action for each shortcut and say each phrase as prompted to train it. Use phrases you can say consistently, such as **«Запусти VoiceOS»** and **«Отправь VoiceOS»**. Turn on **Vocal Shortcuts** after training both phrases.

To check the setup, play a YouTube video and try pause and resume as separate requests. If VoiceOS shows a confirmation card, start a new voice turn, say **“Confirm”**, and send the turn. For a dictated note, mark the end of the note before saying the send phrase, for example **“Save a note saying ‘Compare this approach with ours’, end of note.”** Verify the first result in a test note.

To remove these commands, delete their two entries in **Vocal Shortcuts**. To pause all your vocal shortcuts, turn off **Vocal Shortcuts**.

## Voice commands

Open a YouTube video page (`/watch`). If it's your only YouTube tab, it can stay in the background. Otherwise, bring the video you want to control to the front.

| Say in Agent Mode | Action |
| --- | --- |
| “Pause YouTube”, “Resume YouTube” | Pause or resume playback |
| “Rewind YouTube by 20 seconds”, “Jump to 3:15”, “Undo that jump” | Rewind, jump to a timestamp, or undo the last jump made by VoiceOS |
| “Play at 1.5x speed”, “Set the volume to 40 percent”, “Mute YouTube” | Change the speed, volume, or mute setting |
| “Turn on captions”, “Use English captions”, “Set the quality to 1080p” | Change captions or video quality |
| “Skip the sponsor segment”, “Skip the intro” | Skip the current segment if SponsorBlock has a match |
| “Save this moment to Apple Notes” | Save the video title, timestamp, and link |
| “Save what they just said, word for word, to Apple Notes” | Save an exact caption line and a link to the source |
| “Summarize the last 30 seconds and save it to Apple Notes” | Save a short caption-based summary with a timestamp |
| “Save a note in Apple Notes saying ‘Compare this approach with ours’” | Save your text and a link to the current moment |

Available caption languages and resolutions vary by video. During YouTube ads, VoiceOS reports that an ad is playing.

## Configure

### Apple Notes

Create an unshared note titled **YouTube** in **iCloud → Notes**. Use a note without attachments or password protection. To change the destination, enter the exact account, top-level folder, and note names in **Configure**. For a custom app, set `YOUTUBE_NOTES_ACCOUNT`, `YOUTUBE_NOTES_FOLDER`, and `YOUTUBE_NOTES_TITLE` with `/usr/bin/env` at the start of the launch command. Quote values that contain spaces.

Allow access to Notes if macOS asks. The timestamp comes from the first player check after VoiceOS recognizes the command. Quotes stay in a local draft until saved. For summaries, VoiceOS receives a short excerpt from the captions or transcript. Bookmarks and dictated notes work without captions.

### SponsorBlock

Enable **SponsorBlock** in **Configure**. For a custom app, put `/usr/bin/env YOUTUBE_SPONSORBLOCK=true` before the launch command. If the command already starts with `/usr/bin/env`, add `YOUTUBE_SPONSORBLOCK=true` alongside the other variables.

Skip requests send a four-character video ID hash prefix to SponsorBlock. [SponsorBlock](https://sponsor.ajay.app/) provides the segment data under [CC BY-NC-SA 4.0](https://github.com/ajayyy/SponsorBlock/wiki/Database-and-API-License).

### Confirmations

To run playback settings and note saves without a prompt, turn off **Asks first** for **Change YouTube playback settings** and **Save YouTube capture to Apple Notes**. For a custom app, **Confirm custom actions** applies to all commands in that app.

## Update or uninstall

After updating the source, run `npm run setup` again. On `chrome://extensions`, click **Reload** on the extension, then turn the integration off and back on in VoiceOS. Keep the repository at the same path while the integration is installed.

To uninstall, remove the app from VoiceOS and the extension from Chrome. Remove the Chrome bridge registration at `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.voiceos.youtube_bridge.json`.

## Development

Run these commands from the repository folder.

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

See [AGENTS.md](AGENTS.md) for the source layout and manual test instructions.

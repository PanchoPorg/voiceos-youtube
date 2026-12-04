# VoiceOS for YouTube

Control YouTube in Chrome on macOS with your voice. Requires VoiceOS with Agent Mode and support for local integrations.

## Install on macOS

You need Chrome, Node.js 22 or later, and Command Line Tools to build a small macOS helper.

```sh
npm ci
npm run setup
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `dist/extension`. Click the **VoiceOS for YouTube** icon in Chrome and grant access to `www.youtube.com`. Keep **Developer mode** enabled to run the unpacked extension. If you use multiple Chrome profiles, load the extension in each profile where you want to use it.
2. If VoiceOS offers **Install from folder**, select `dist/integration`. In VoiceOS 0.1.45, open **Apps → Custom → Create**. Run `npm run bootstrap:voiceos` and paste the URL printed in your terminal into the **Create** form. Open the new app in **My Apps**, click **Edit**, switch from **URL** to **Command**, and paste the launch command printed in your terminal. Give the app a name and save it. After saving, press `Ctrl+C` to stop the temporary registration server. The server listens only on the loopback interface and provides the tool descriptions for import.
3. Create a dedicated note in Apple Notes. By default, the integration looks for `iCloud / Notes / YouTube`. If your setup differs, enter the exact account, top-level folder, and note names in **Configure**. On the first save, macOS may ask you to allow automation of Notes. The adapter writes to a single existing, unshared note without password protection or attachments.
4. For an app installed from a folder, turn off **Asks first** for **Change YouTube playback settings** and **Save YouTube capture to Apple Notes**, then enable **SponsorBlock** in **Configure**. For a **Custom stdio** app, **Confirm custom actions** applies to all of its commands. To enable SponsorBlock in this mode, add `/usr/bin/env YOUTUBE_SPONSORBLOCK=true` to the beginning of the launch command. To change where captures are saved, you can also set `YOUTUBE_NOTES_ACCOUNT`, `YOUTUBE_NOTES_FOLDER`, and `YOUTUBE_NOTES_TITLE` there.

After updating the source, run `npm run setup` again, click **Reload** on the extension card in Chrome, and toggle the integration off and back on in VoiceOS. Keep the build folder at the same path while the integration is installed. Chrome launches the local bridge from `dist/native`.

## Voice commands

| Say in Agent Mode | Action |
| --- | --- |
| “Pause YouTube”, “Resume YouTube” | Pause or resume playback |
| “Go back 20 seconds in YouTube”, “Jump to 3:15”, “Undo the YouTube seek” | Seek by an offset, jump to a timestamp, or return to the position before the last VoiceOS seek |
| “Set playback speed to 1.5x”, “Set volume to 40 percent”, “Mute YouTube” | Change YouTube playback speed, volume, or mute state |
| “Turn on captions”, “Use English captions”, “Set video quality to 1080p” | Select an available player setting |
| “Skip the sponsor segment”, “Skip the intro” | Jump to the end of the current segment marked by SponsorBlock |
| “Save this moment to Notes” | Save the title, timestamp, and link to Apple Notes |
| “Save the last quote to Notes” | Save the exact text of an available caption line and a link to the source |
| “Save the idea from the last 30 seconds” | Save a brief summary based on the available captions, with a timestamp |
| “Save a note saying ‘Compare this approach with ours’” | Save your text and a link to the current moment |

The integration supports `/watch` pages with the standard player. It targets the video you are looking at. If only one YouTube tab is open, it can be in the background. If several YouTube tabs are in the background, VoiceOS asks you to choose one. Available caption languages, video quality options, and transcript text depend on the video and the YouTube player controls. During YouTube ads, commands for the video report that an ad break is in progress.

The integration captures the timestamp when it first accesses the player, after VoiceOS recognizes the command. It reads text on demand from the captions or the visible transcript panel. If needed, it briefly opens the panel and restores its previous state. For an idea note, VoiceOS receives a short caption excerpt in the tool call context. A verbatim quote stays in a local draft until it is saved to Notes. If no caption or transcript text is available, you can still save the timestamp or dictate a note.

When you ask to skip a segment, SponsorBlock receives only the first four characters of the hashed video ID. [SponsorBlock](https://sponsor.ajay.app/) provides the data under [CC BY-NC-SA 4.0](https://github.com/ajayyy/SponsorBlock/wiki/Database-and-API-License).

## Development

- `src/tools.mjs` defines the tools, input schemas, and VoiceOS manifest.
- `src/controller.mjs` selects the tab and coordinates commands. `extension/player.mjs` translates commands into player actions and verifies the result.
- `extension/transcript.mjs`, `src/sponsorblock.mjs`, and `src/notes.mjs` handle text sources, segment timings, and note storage. Implement new workflows in these modules or as new controller methods, then register them in `src/tools.mjs`.

```sh
npm test
npm run build
npx playwright install chromium
npm run test:browser
```

The browser test uses a separate test profile and Chrome's Native Messaging. It loads a YouTube page fixture with a real HTML media element, WebVTT, and MCP over stdio. The automated tests use isolated data to check Apple Notes writes. For a manual check, save to a dedicated test note and verify the text, link, and absence of duplicate entries.

To uninstall the integration, remove it from VoiceOS and Chrome. The bridge registration is stored at `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.voiceos.youtube_bridge.json`.

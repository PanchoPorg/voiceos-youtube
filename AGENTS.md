# Agent instructions

## Where to make changes

- Define VoiceOS tools, input schemas, voice intents, and manifest settings in `src/tools.mjs`.
- Put tab selection and command coordination in `src/controller.mjs`. Implement Chrome player actions and verify their results in `extension/player.mjs`.
- Use `extension/transcript.mjs` for captions and transcripts, `src/sponsorblock.mjs` for segment lookups, and `src/notes.mjs` for note drafts and storage.
- When adding a workflow, compose it in the existing modules or add a controller method, then register it in `src/tools.mjs`.

## Verification

- Use the commands in [README.md](README.md#development) to run tests, build, and run the browser smoke test.
- The browser smoke test uses a disposable Chromium profile and a YouTube page fixture to test Chrome Native Messaging, an HTML media element, WebVTT, and MCP over stdio.
- Automated Apple Notes tests use isolated data. For a manual check, save to a dedicated test note and verify the text, the source link, and that the save adds exactly one entry.

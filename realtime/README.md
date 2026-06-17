# Discord Voice Translator — Realtime API edition

A from-scratch rebuild of the bot that replaces the three-stage cascade
(transcribe → translate → speak) with a **single streaming speech-to-speech hop**
through the [OpenAI Realtime API](https://platform.openai.com/docs/guides/realtime).

This lives alongside the original implementation and does not touch it. Pick
whichever fits: the parent project is the reliable cascade with clean transcript
text; this one trades some of that control for lower latency and a simpler
runtime pipeline.

## Why this design

The cascade pays three sequential network round-trips per utterance (STT, then a
chat completion to translate, then TTS). The Realtime API collapses all three
into one model that takes speech in and emits translated speech out, so the
perceived latency is roughly `utterance length + one model response` instead of
`utterance length + STT + translate + TTS`.

Key decisions:

- **One Realtime WebSocket per speaker.** Each speaker gets isolated translation
  context, and people can talk at the same time without their audio buffers
  mixing into one another's session. Connections open lazily on first speech and
  are reused for the rest of the session.
- **Manual turn control, not server VAD.** Discord already tells us when a user
  starts and stops talking, so we disable the Realtime API's own voice-activity
  detection and instead `commit` a turn when Discord reports ~800 ms of silence.
  Audio is streamed to OpenAI as it arrives, so by the time silence hits, the
  upload is already done and the response can start immediately.
- **Sequential playback per guild.** Translated audio is queued so overlapping
  speakers don't talk over each other through the bot.

## Audio plumbing

Discord voice is 48 kHz stereo PCM16; the Realtime API speaks 24 kHz mono PCM16.
`src/audio.js` handles both conversions in pure JS (no ffmpeg subprocess):

- **Input:** Opus → 48 kHz stereo (prism-media) → 24 kHz mono (channel mix +
  2:1 decimation), streamed in chunks with a carry buffer so frame boundaries
  stay aligned.
- **Output:** 24 kHz mono response → 48 kHz stereo (linear-interpolation
  upsample, duplicated to both channels) → played as raw PCM.

## Requirements

- Node.js 20 or newer
- A Discord bot token (scopes `bot` + `applications.commands`; permissions
  `Connect`, `Speak`, `Use Voice Activity`)
- An OpenAI API key with Realtime API access

## Setup

```bash
cd realtime
npm install
cp .env.example .env   # then fill in .env
npm run register       # register slash commands in your test server
npm start
```

## Commands

- `/join target_language:Spanish` — join your voice channel and translate into Spanish.
- `/language target_language:French` — change the target language live.
- `/leave` — disconnect.
- `/status` — show connection state and current language.

Set `LOG_TRANSCRIPTS=true` to print the source-language transcript the model
heard (handy for debugging what it picked up).

## Verifying the API schema first

Before wiring up Discord, confirm the Realtime schema works against your account
with the standalone probe. It opens the same WebSocket the bot uses, sends
`session.update`, and prints every inbound event:

```bash
npm run probe                 # connect + session.update, watch events
npm run probe -- sample.wav   # also append audio + request a translated response
VERBOSE=true npm run probe    # print full JSON for every event
```

A `session.updated` event means your account/model accepts the config; an
`error` event tells you exactly what to adjust in `configureSession()`. The
optional audio file must be PCM16, 24 kHz, mono (a `.wav` header is stripped
automatically) — use it to confirm which audio-delta event name your account
emits.

## Known trade-offs

- **First-utterance warm-up.** A speaker's very first utterance may be clipped
  while their Realtime session connects (~300–500 ms). Subsequent utterances
  reuse the open connection and start instantly.
- **Less control over wording.** Speech-to-speech gives you the spoken
  translation directly; you don't get the same clean, separately-inspectable
  translated text the cascade produces. `LOG_TRANSCRIPTS` only logs the source.
- **Echo.** As with the original, use headphones when testing so the bot doesn't
  hear and re-translate its own output.
- **Same-language input.** When the speech is already in the target language, the
  model occasionally treats a greeting as directed at it and replies instead of
  repeating. Cross-language input translates reliably; this only shows up in the
  degenerate same-language case.

## API schema (GA)

This targets the **GA Realtime API**, verified against a live account:

- Endpoint `wss://api.openai.com/v1/realtime?model=gpt-realtime`, no
  `OpenAI-Beta` header.
- `session.update` uses `{ type: "realtime", output_modalities, audio: { input,
  output } }` with object-form formats (`{ type: "audio/pcm", rate: 24000 }`).
- Turns are committed manually (`input_audio_buffer.commit` + bare
  `response.create`); translated audio arrives as `response.output_audio.delta`
  and the source transcript as
  `conversation.item.input_audio_transcription.completed`.

If your account still requires the older beta shape, the probe's `error` event
will say so; in that case restore the `OpenAI-Beta: realtime=v1` header and the
flat `session.update` fields (`modalities`, `input_audio_format`, `voice`) in
`src/realtime-bridge.js`.

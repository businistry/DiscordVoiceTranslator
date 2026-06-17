# Discord Voice Translator Bot

This bot joins a Discord voice channel, listens for short speech segments, transcribes them, translates them into a target language, and speaks the translation back into the same voice channel.

## Requirements

- Node.js 20 or newer
- A Discord bot token
- An OpenAI API key
- The bot must be invited with `bot` and `applications.commands` scopes
- Bot permissions: `Connect`, `Speak`, `Use Voice Activity`, and slash command access

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy the environment template:

   ```bash
   cp .env.example .env
   ```

3. Fill in `.env`.

4. Register slash commands in your test server:

   ```bash
   npm run register
   ```

5. Start the bot:

   ```bash
   npm start
   ```

## Commands

- `/join target_language:Spanish` joins your current voice channel and translates speech into Spanish.
- `/language target_language:French` changes the target language while the bot is connected.
- `/leave` disconnects from the voice channel.
- `/status` shows whether the bot is connected and which language it is using.

## Notes

This is near-live translation: Discord voice is collected until a short silence is detected, then the segment is transcribed, translated, and spoken. That keeps the implementation reliable while still feeling conversational.

Use headphones when testing so the bot does not hear its own translated speech.

import "dotenv/config";
import fs from "node:fs";
import { once } from "node:events";
import ffmpegPath from "ffmpeg-static";
import OpenAI from "openai";
import {
  AudioPlayerStatus,
  EndBehaviorType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel
} from "@discordjs/voice";
import { Client, GatewayIntentBits } from "discord.js";
import { decodeOpusToPcm, pcmDurationMs, writeBufferToTempFile, writePcmAsWav } from "./audio.js";

if (ffmpegPath) {
  process.env.FFMPEG_PATH = ffmpegPath;
}

const {
  DISCORD_TOKEN,
  OPENAI_API_KEY,
  DEFAULT_TARGET_LANGUAGE = "English",
  TTS_VOICE = "coral",
  OPENAI_TRANSCRIBE_MODEL = "gpt-4o-transcribe",
  OPENAI_TRANSLATION_MODEL = "gpt-4o-mini",
  OPENAI_TTS_MODEL = "gpt-4o-mini-tts"
} = process.env;

if (!DISCORD_TOKEN) {
  throw new Error("DISCORD_TOKEN is required.");
}

if (!OPENAI_API_KEY) {
  throw new Error("OPENAI_API_KEY is required.");
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates]
});
const openai = new OpenAI({ apiKey: OPENAI_API_KEY });
const sessions = new Map();

client.once("ready", () => {
  console.log(`Logged in as ${client.user.tag}.`);
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand() || !interaction.guild) {
    return;
  }

  try {
    if (interaction.commandName === "join") {
      await handleJoin(interaction);
      return;
    }

    if (interaction.commandName === "language") {
      await handleLanguage(interaction);
      return;
    }

    if (interaction.commandName === "leave") {
      await handleLeave(interaction);
      return;
    }

    if (interaction.commandName === "status") {
      await handleStatus(interaction);
    }
  } catch (error) {
    console.error(error);
    const message = "Something went wrong while handling that command.";

    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(message);
    } else {
      await interaction.reply({ content: message, ephemeral: true });
    }
  }
});

async function handleJoin(interaction) {
  const voiceChannel = interaction.member?.voice?.channel;

  if (!voiceChannel) {
    await interaction.reply({
      content: "Join a voice channel first, then run `/join`.",
      ephemeral: true
    });
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  const targetLanguage =
    interaction.options.getString("target_language") || DEFAULT_TARGET_LANGUAGE;
  const existing = sessions.get(interaction.guildId);

  if (existing) {
    existing.targetLanguage = targetLanguage;
    await interaction.editReply(`Already connected. Translating into ${targetLanguage}.`);
    return;
  }

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: interaction.guildId,
    adapterCreator: interaction.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false
  });
  const player = createAudioPlayer();
  const session = {
    guildId: interaction.guildId,
    connection,
    player,
    targetLanguage,
    speakingUsers: new Set(),
    playbackQueue: Promise.resolve(),
    destroyed: false
  };

  connection.subscribe(player);
  sessions.set(interaction.guildId, session);
  wireReceiver(session);

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    cleanupSession(interaction.guildId);
  });

  await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
  await interaction.editReply(`Connected to ${voiceChannel.name}. Translating into ${targetLanguage}.`);
}

async function handleLanguage(interaction) {
  const session = sessions.get(interaction.guildId);
  const targetLanguage = interaction.options.getString("target_language", true);

  if (!session) {
    await interaction.reply({
      content: "I am not connected yet. Use `/join` first.",
      ephemeral: true
    });
    return;
  }

  session.targetLanguage = targetLanguage;
  await interaction.reply({
    content: `Translation target changed to ${targetLanguage}.`,
    ephemeral: true
  });
}

async function handleLeave(interaction) {
  const session = sessions.get(interaction.guildId);

  if (!session) {
    await interaction.reply({
      content: "I am not connected to voice.",
      ephemeral: true
    });
    return;
  }

  cleanupSession(interaction.guildId);
  await interaction.reply({ content: "Disconnected.", ephemeral: true });
}

async function handleStatus(interaction) {
  const connection = getVoiceConnection(interaction.guildId);
  const session = sessions.get(interaction.guildId);

  if (!connection || !session) {
    await interaction.reply({ content: "Not connected.", ephemeral: true });
    return;
  }

  await interaction.reply({
    content: `Connected and translating into ${session.targetLanguage}.`,
    ephemeral: true
  });
}

function wireReceiver(session) {
  session.connection.receiver.speaking.on("start", (userId) => {
    if (session.destroyed || userId === client.user.id || session.speakingUsers.has(userId)) {
      return;
    }

    session.speakingUsers.add(userId);
    void processUtterance(session, userId).finally(() => {
      session.speakingUsers.delete(userId);
    });
  });
}

async function processUtterance(session, userId) {
  const opusStream = session.connection.receiver.subscribe(userId, {
    end: {
      behavior: EndBehaviorType.AfterSilence,
      duration: 900
    }
  });

  let wavPath;
  let speechPath;

  try {
    const pcm = await decodeOpusToPcm(opusStream);

    if (session.destroyed || pcmDurationMs(pcm) < 650) {
      return;
    }

    wavPath = await writePcmAsWav(pcm);
    const transcript = await transcribe(wavPath);

    if (!transcript) {
      return;
    }

    const translated = await translate(transcript, session.targetLanguage);

    if (!translated) {
      return;
    }

    speechPath = await synthesizeSpeech(translated, session.targetLanguage);
    queuePlayback(session, speechPath);
    speechPath = undefined;
  } catch (error) {
    console.error(`Failed to translate utterance from ${userId}:`, error);
  } finally {
    await removeIfExists(wavPath);
    await removeIfExists(speechPath);
  }
}

async function transcribe(wavPath) {
  const response = await openai.audio.transcriptions.create({
    file: fs.createReadStream(wavPath),
    model: OPENAI_TRANSCRIBE_MODEL,
    response_format: "text"
  });

  return normalizeText(response);
}

async function translate(text, targetLanguage) {
  const response = await openai.chat.completions.create({
    model: OPENAI_TRANSLATION_MODEL,
    temperature: 0.2,
    messages: [
      {
        role: "system",
        content:
          "Translate the user's message into the target language. Return only the translation. Preserve names, numbers, tone, and Discord-friendly phrasing."
      },
      {
        role: "user",
        content: `Target language: ${targetLanguage}\n\nText:\n${text}`
      }
    ]
  });

  return normalizeText(response.choices[0]?.message?.content);
}

async function synthesizeSpeech(text, targetLanguage) {
  const response = await openai.audio.speech.create({
    model: OPENAI_TTS_MODEL,
    voice: TTS_VOICE,
    input: text,
    instructions: `Speak clearly and naturally in ${targetLanguage}.`,
    response_format: "mp3"
  });
  const buffer = Buffer.from(await response.arrayBuffer());

  return writeBufferToTempFile(buffer, "mp3");
}

function queuePlayback(session, audioPath) {
  session.playbackQueue = session.playbackQueue
    .catch(() => undefined)
    .then(async () => {
      if (session.destroyed) {
        await removeIfExists(audioPath);
        return;
      }

      const resource = createAudioResource(audioPath);
      session.player.play(resource);
      await once(session.player, AudioPlayerStatus.Idle);
      await removeIfExists(audioPath);
    });
}

function cleanupSession(guildId) {
  const session = sessions.get(guildId);

  if (!session) {
    return;
  }

  session.destroyed = true;
  session.connection.destroy();
  sessions.delete(guildId);
}

async function removeIfExists(filePath) {
  if (!filePath) {
    return;
  }

  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error(`Could not remove temporary file ${filePath}:`, error);
    }
  }
}

function normalizeText(value) {
  if (!value) {
    return "";
  }

  if (typeof value === "string") {
    return value.trim();
  }

  return String(value).trim();
}

await client.login(DISCORD_TOKEN);

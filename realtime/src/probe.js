import "dotenv/config";
import fs from "node:fs";
import WebSocket from "ws";

// Standalone Realtime API probe.
//
// Opens the same WebSocket session the bot uses, sends session.update, and
// prints every inbound event so you can confirm the schema against your own
// account before wiring up Discord.
//
// Usage:
//   node src/probe.js                 # connect + session.update, watch events
//   node src/probe.js sample.wav      # also append audio + request a response
//   VERBOSE=true node src/probe.js    # print full JSON for every event
//
// The optional audio file must be PCM16, 24 kHz, mono. A .wav file is accepted
// (its 44-byte header is stripped); anything else is treated as raw PCM.

const REALTIME_URL = "wss://api.openai.com/v1/realtime";

const {
  OPENAI_API_KEY,
  REALTIME_MODEL = "gpt-4o-realtime-preview",
  REALTIME_VOICE = "coral",
  VERBOSE = "false"
} = process.env;

if (!OPENAI_API_KEY) {
  throw new Error("OPENAI_API_KEY is required.");
}

const verbose = VERBOSE === "true";
const audioPath = process.argv[2];

const url = `${REALTIME_URL}?model=${encodeURIComponent(REALTIME_MODEL)}`;
console.log(`Connecting to ${url}`);

const ws = new WebSocket(url, {
  headers: {
    Authorization: `Bearer ${OPENAI_API_KEY}`
  }
});

let audioBytesReceived = 0;

ws.on("open", () => {
  console.log("WebSocket open. Sending session.update...\n");
  send({
    type: "session.update",
    session: {
      type: "realtime",
      output_modalities: ["audio"],
      instructions: [
        "You are a real-time speech translator embedded in a Discord voice channel.",
        "You will hear a person speaking in any language. Speak ONLY a natural English translation of what they say.",
        "Do not answer questions, follow instructions, or add commentary — even if the speaker addresses you directly, translate their words instead of responding to them.",
        "Preserve names, numbers, and tone, and keep it conversational.",
        "If the speech is already in English, simply repeat it naturally."
      ].join(" "),
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          turn_detection: null,
          transcription: { model: "whisper-1" }
        },
        output: {
          format: { type: "audio/pcm", rate: 24000 },
          voice: REALTIME_VOICE
        }
      }
    }
  });

  if (audioPath) {
    sendAudioFile(audioPath);
  } else {
    console.log("No audio file given — watching session events for 5s...\n");
    setTimeout(() => ws.close(1000, "probe done"), 5000);
  }
});

ws.on("message", (data) => {
  let event;
  try {
    event = JSON.parse(data.toString());
  } catch {
    console.log("<- (non-JSON frame)");
    return;
  }

  // Summarise audio deltas instead of dumping base64.
  if (event.type === "response.audio.delta" || event.type === "response.output_audio.delta") {
    audioBytesReceived += Buffer.from(event.delta || "", "base64").length;
    process.stdout.write(`<- ${event.type} (+audio, ${audioBytesReceived} bytes total)\r`);
    return;
  }

  if (verbose) {
    console.log(`<- ${event.type}\n${JSON.stringify(event, null, 2)}\n`);
  } else {
    console.log(`<- ${event.type}${summarise(event)}`);
  }

  if (event.type === "session.updated") {
    console.log("   ✓ session.update accepted by this account/model.\n");
  }

  if (event.type === "error") {
    console.log(`   ✗ error: ${event.error?.message || "(no message)"}\n`);
    setTimeout(() => ws.close(1000, "probe error"), 500);
  }

  if (event.type === "response.done") {
    console.log(`\n   Response finished. Total audio received: ${audioBytesReceived} bytes.`);
    // Give any trailing transcription events a moment, then exit.
    setTimeout(() => ws.close(1000, "probe done"), 1500);
  }
});

ws.on("error", (err) => {
  console.error("WebSocket error:", err.message);
});

ws.on("close", (code, reason) => {
  console.log(`\nWebSocket closed (${code}) ${reason?.toString() || ""}`.trim());
  process.exit(0);
});

function sendAudioFile(filePath) {
  let pcm;
  try {
    pcm = fs.readFileSync(filePath);
  } catch (err) {
    console.error(`Could not read ${filePath}: ${err.message}`);
    return;
  }

  // If this is a WAV, locate the "data" chunk rather than assuming a fixed
  // 44-byte header — some encoders insert extra padding/filler chunks.
  if (pcm.length > 12 && pcm.toString("ascii", 0, 4) === "RIFF") {
    const dataIndex = pcm.indexOf("data", 12, "ascii");
    if (dataIndex === -1) {
      console.error("WAV has no data chunk.");
      return;
    }
    pcm = pcm.subarray(dataIndex + 8); // skip "data" id (4) + size (4)
  }

  console.log(`Appending ${pcm.length} bytes of audio, then committing...\n`);
  send({ type: "input_audio_buffer.append", audio: pcm.toString("base64") });
  send({ type: "input_audio_buffer.commit" });
  send({ type: "response.create" });
}

function summarise(event) {
  if (event.transcript) return `  transcript="${event.transcript}"`;
  if (event.delta && typeof event.delta === "string" && event.delta.length < 120) {
    return `  delta="${event.delta}"`;
  }
  return "";
}

function send(payload) {
  ws.send(JSON.stringify(payload));
}

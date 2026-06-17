import { EventEmitter } from "node:events";
import WebSocket from "ws";

const REALTIME_URL = "wss://api.openai.com/v1/realtime";

// One bridge owns a single WebSocket session with the OpenAI Realtime API.
// We disable server-side turn detection and drive turns manually from
// Discord's speaking/silence signals, which maps cleanly onto how the voice
// receiver hands us per-utterance Opus streams.
//
// Lifecycle per utterance:
//   appendAudio() * N  ->  commitAndRespond()  ->  "utterance" event (audio out)
export class RealtimeBridge extends EventEmitter {
  constructor({ apiKey, model, voice, instructions, logTranscripts = false }) {
    super();
    this.apiKey = apiKey;
    this.model = model;
    this.voice = voice;
    this.instructions = instructions;
    this.logTranscripts = logTranscripts;
    this.ws = null;
    this.ready = false;
    this.responseChunks = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const url = `${REALTIME_URL}?model=${encodeURIComponent(this.model)}`;
      this.ws = new WebSocket(url, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`
        }
      });

      this.ws.on("open", () => {
        this.configureSession();
        this.ready = true;
        resolve();
      });
      this.ws.on("message", (data) => this.handleMessage(data));
      this.ws.on("error", (err) => {
        this.emit("error", err);
        reject(err);
      });
      this.ws.on("close", () => {
        this.ready = false;
        this.emit("close");
      });
    });
  }

  configureSession() {
    this.send({
      type: "session.update",
      session: {
        type: "realtime",
        output_modalities: ["audio"],
        instructions: this.instructions,
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24000 },
            turn_detection: null, // turns are driven manually from Discord silence
            transcription: this.logTranscripts ? { model: "whisper-1" } : null
          },
          output: {
            format: { type: "audio/pcm", rate: 24000 },
            voice: this.voice
          }
        }
      }
    });
  }

  updateInstructions(instructions) {
    this.instructions = instructions;
    if (this.ready) {
      this.send({ type: "session.update", session: { type: "realtime", instructions } });
    }
  }

  appendAudio(pcm24Mono) {
    if (!this.ready || !pcm24Mono || pcm24Mono.length === 0) {
      return;
    }
    this.send({
      type: "input_audio_buffer.append",
      audio: pcm24Mono.toString("base64")
    });
  }

  commitAndRespond() {
    if (!this.ready) {
      return;
    }
    this.send({ type: "input_audio_buffer.commit" });
    this.send({ type: "response.create" }); // inherits output_modalities/voice from the session
  }

  handleMessage(data) {
    let event;
    try {
      event = JSON.parse(data.toString());
    } catch {
      return;
    }

    switch (event.type) {
      // Accept both the beta ("response.audio.delta") and GA
      // ("response.output_audio.delta") event names.
      case "response.audio.delta":
      case "response.output_audio.delta":
        if (event.delta) {
          this.responseChunks.push(Buffer.from(event.delta, "base64"));
        }
        break;
      case "response.done":
        this.flushResponse();
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (this.logTranscripts && event.transcript) {
          this.emit("transcript", event.transcript.trim());
        }
        break;
      case "error":
        this.emit("error", new Error(event.error?.message || "Realtime API error"));
        break;
      default:
        break;
    }
  }

  flushResponse() {
    if (this.responseChunks.length === 0) {
      return;
    }
    const audio = Buffer.concat(this.responseChunks);
    this.responseChunks = [];
    this.emit("utterance", audio); // 24 kHz mono PCM16
  }

  close() {
    this.ready = false;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }
}

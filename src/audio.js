import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import prism from "prism-media";

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const BIT_DEPTH = 16;

export function createPcmDecoder() {
  return new prism.opus.Decoder({
    frameSize: 960,
    channels: CHANNELS,
    rate: SAMPLE_RATE
  });
}

export async function collectStream(stream) {
  const chunks = [];

  for await (const chunk of stream) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

export function pcmDurationMs(pcmBuffer) {
  const bytesPerSample = BIT_DEPTH / 8;
  const bytesPerSecond = SAMPLE_RATE * CHANNELS * bytesPerSample;
  return Math.round((pcmBuffer.length / bytesPerSecond) * 1000);
}

export async function writePcmAsWav(pcmBuffer, prefix = "discord-translation") {
  const filePath = path.join(
    os.tmpdir(),
    `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}.wav`
  );
  const wavBuffer = Buffer.concat([createWavHeader(pcmBuffer.length), pcmBuffer]);
  await fs.promises.writeFile(filePath, wavBuffer);
  return filePath;
}

export async function writeBufferToTempFile(buffer, extension, prefix = "discord-translation") {
  const filePath = path.join(
    os.tmpdir(),
    `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}.${extension}`
  );
  await fs.promises.writeFile(filePath, buffer);
  return filePath;
}

export async function decodeOpusToPcm(opusStream) {
  const decoder = createPcmDecoder();
  const chunks = [];

  decoder.on("data", (chunk) => chunks.push(chunk));
  await pipeline(opusStream, decoder);

  return Buffer.concat(chunks);
}

function createWavHeader(dataLength) {
  const header = Buffer.alloc(44);
  const bytesPerSample = BIT_DEPTH / 8;
  const blockAlign = CHANNELS * bytesPerSample;
  const byteRate = SAMPLE_RATE * blockAlign;

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataLength, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(BIT_DEPTH, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataLength, 40);

  return header;
}

import prism from "prism-media";

// Discord voice audio is 48 kHz, stereo, signed 16-bit little-endian PCM.
// The OpenAI Realtime API consumes and produces PCM16 at 24 kHz, mono.
// These helpers bridge the two formats.

const DISCORD_RATE = 48000;
const DISCORD_CHANNELS = 2;
const OPUS_FRAME_SIZE = 960; // 20 ms at 48 kHz

export function createOpusDecoder() {
  return new prism.opus.Decoder({
    rate: DISCORD_RATE,
    channels: DISCORD_CHANNELS,
    frameSize: OPUS_FRAME_SIZE
  });
}

// Stateful converter: 48 kHz stereo -> 24 kHz mono.
// It mixes the two channels and decimates 2:1 in one pass, averaging each
// group of four input samples (L0,R0,L1,R1) as a crude anti-alias filter.
// Any bytes that don't complete an output sample are carried to the next
// chunk so streaming frame boundaries stay aligned.
export class InputDownsampler {
  constructor() {
    this.remainder = Buffer.alloc(0);
  }

  process(chunk) {
    const buf = this.remainder.length ? Buffer.concat([this.remainder, chunk]) : chunk;

    // One output sample consumes two stereo frames = 8 bytes.
    const bytesPerOutputSample = 8;
    const outSamples = Math.floor(buf.length / bytesPerOutputSample);
    const consumed = outSamples * bytesPerOutputSample;
    const out = Buffer.allocUnsafe(outSamples * 2);

    for (let i = 0; i < outSamples; i += 1) {
      const base = i * bytesPerOutputSample;
      const l0 = buf.readInt16LE(base);
      const r0 = buf.readInt16LE(base + 2);
      const l1 = buf.readInt16LE(base + 4);
      const r1 = buf.readInt16LE(base + 6);
      const mixed = clampInt16(Math.round((l0 + r0 + l1 + r1) / 4));
      out.writeInt16LE(mixed, i * 2);
    }

    this.remainder = buf.subarray(consumed);
    return out;
  }
}

// 24 kHz mono -> 48 kHz stereo for one complete response buffer.
// Linear-interpolation upsample 1:2, duplicated across both channels.
export function upsampleToDiscord(monoBuf) {
  const inSamples = Math.floor(monoBuf.length / 2);
  if (inSamples === 0) {
    return Buffer.alloc(0);
  }

  // Each input sample becomes two stereo output frames (2 * 4 bytes).
  const out = Buffer.allocUnsafe(inSamples * 8);
  let o = 0;

  for (let i = 0; i < inSamples; i += 1) {
    const a = monoBuf.readInt16LE(i * 2);
    const b = i + 1 < inSamples ? monoBuf.readInt16LE((i + 1) * 2) : a;
    const mid = Math.round((a + b) / 2);

    out.writeInt16LE(a, o);
    out.writeInt16LE(a, o + 2);
    out.writeInt16LE(mid, o + 4);
    out.writeInt16LE(mid, o + 6);
    o += 8;
  }

  return out;
}

function clampInt16(value) {
  if (value > 32767) return 32767;
  if (value < -32768) return -32768;
  return value;
}

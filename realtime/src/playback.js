import { once } from "node:events";
import { Readable } from "node:stream";
import {
  AudioPlayerStatus,
  StreamType,
  createAudioPlayer,
  createAudioResource
} from "@discordjs/voice";

// Serialises translated audio for a guild so that overlapping speakers don't
// talk over each other through the bot. Each enqueued buffer is raw 48 kHz
// stereo PCM, ready for Discord without any further transcoding.
export class PlaybackQueue {
  constructor() {
    this.player = createAudioPlayer();
    this.queue = Promise.resolve();
  }

  enqueue(pcm48Stereo) {
    if (!pcm48Stereo || pcm48Stereo.length === 0) {
      return;
    }

    this.queue = this.queue
      .catch(() => undefined)
      .then(async () => {
        const resource = createAudioResource(Readable.from(pcm48Stereo), {
          inputType: StreamType.Raw
        });
        this.player.play(resource);
        await once(this.player, AudioPlayerStatus.Idle);
      });
  }

  stop() {
    try {
      this.player.stop(true);
    } catch {
      /* ignore */
    }
  }
}

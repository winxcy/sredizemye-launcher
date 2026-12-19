export const TRANSFER_WINDOW_MS = 5_000;

// A five-second rolling window keeps the ETA responsive when a mirror slows
// down. Count only newly received bytes, never a pre-existing .resume file.
export class DownloadRate {
  private bytes = 0;
  private samples: { at: number; bytes: number }[];

  constructor(now = performance.now()) {
    this.samples = [{ at: now, bytes: 0 }];
  }

  record(received?: number, now = performance.now()): number | undefined {
    if (received === undefined) return;
    this.bytes += Math.max(0, received);
    while (this.samples.length && now - this.samples[0].at > TRANSFER_WINDOW_MS) this.samples.shift();
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!last || now - last.at >= 200) this.samples.push({ at: now, bytes: this.bytes });
    // A single network chunk isn't a speed estimate.
    if (!first || now - first.at < 600 || this.bytes === first.bytes) return;
    return Math.round(((this.bytes - first.bytes) * 1_000) / (now - first.at));
  }
}

import { checkpoints, routeAt } from './route';

// Positions along the bridge and jump height are in metres. x is in lanes.
export type Obstacle = 'fence' | 'arch' | 'crate';
// The order and 120 Hz clock are part of the v1 server replay format.
const actions = ['left', 'right', 'jump', 'slide', 'fly'] as const;
export type Action = typeof actions[number];
export interface Item {
  lane: number;
  at: number;
  kind: Obstacle | 'gem';
  height?: number;
  pickedAt?: number;
  resolved?: boolean;
}
export interface Ring { lane: number; at: number; pickedAt?: number }
export type Cue = 'jump' | 'slide' | 'gem' | 'ring' | 'ready' | 'flight' | 'shield' | 'save' | 'crash' | 'finish';

const jumpTime = 0.83;
const slideTime = 0.74;
const laneTime = 0.165;
const bufferTicks = 15; // 125 ms at the simulation rate
export const introTime = 1.18;
export const sight = 65;
export const capacity = 12;
export const flightLength = 84;
export const dailyLength = 400;
export const targetGems = 35;
export const targetRings = 5;

export function actionForKey(code: string): Action | undefined {
  switch (code) {
    case 'KeyA': case 'ArrowLeft': return 'left';
    case 'KeyD': case 'ArrowRight': return 'right';
    case 'KeyW': case 'ArrowUp': case 'Space': return 'jump';
    case 'KeyS': case 'ArrowDown': return 'slide';
    case 'KeyF': case 'ShiftLeft': case 'ShiftRight': return 'fly';
  }
}

// UTC date, no account data or network requests. Flight paths have their
// own pattern so taking off cannot change the daily ground layout.
export function dailyRun(date = new Date()) {
  const day = date.toISOString().slice(0, 10);
  return new Run(undefined, day, Number(day.replaceAll('-', '')));
}

export class Run {
  time = 0;
  distance = 0;
  lane = 0;
  x = 0;
  gems = 0;
  charge = 0;
  shield = false;
  rings: Ring[] = [];
  ringsHit = 0;
  flightHits = 0;
  streak = 0;
  bonus = 0;
  longestStreak = 0;
  readonly splits: number[] = [];
  savedAt = -Infinity;
  private queued?: { action: Action; expires: number };
  crash: Obstacle | null = null;
  items: Item[] = [];
  cue?: { kind: Cue; time: number };
  private jump = 0;
  private slide = 0;
  private next = 36;
  private row = 0;
  private trail = 0;
  private flightStart = -Infinity;
  private flightNumber = 0;
  private graceEnd = -Infinity;

  private readonly random: () => number;
  private readonly inputs: number[] = [];
  private ticks = 0;
  private remainder = 0;

  constructor(random?: () => number, readonly day?: string, private readonly seed = 1 + Math.floor(Math.random() * 2147483646)) {
    let state = seed;
    this.random = random ?? (() => (state = state * 16807 % 2147483647) / 2147483647);
    for (let at = 6; at <= 19; at += 2.5) this.items.push({ lane: 0, at, kind: 'gem' });
    this.extend();
  }

  replay() {
    if (!(this.day ? this.finished : this.crash) || this.ticks > 432000 || this.inputs.length > 12000) return;
    return ['v1', this.day ?? '-', this.seed, this.ticks, this.score, this.inputs.join(',')].join('|');
  }

  get finished() { return !!this.day && this.distance >= dailyLength; }
  get location() { return routeAt(this.distance, !!this.day); }
  get speed() { return Math.min(16, 8 + this.distance * 0.018) * (this.flying ? 1.35 : 1); }
  get flightLeft() { return Math.max(0, this.flightStart + flightLength - this.distance); }
  get flying() { return this.flightLeft > 0; }
  get lift() {
    const t = Math.min(1, this.flightLeft / 11, (flightLength - this.flightLeft) / 10);
    return t * t * (3 - 2 * t);
  }
  get protected() { return this.distance < this.graceEnd; }
  get graceLeft() { return Math.max(0, this.graceEnd - this.distance); }
  get multiplier() { return Math.min(5, 1 + Math.floor(this.streak / 6)); }
  get score() { return Math.floor(this.distance) + this.bonus; }
  get stars() { return this.finished ? 1 + Number(this.gems >= targetGems) + Number(this.ringsHit >= targetRings) : 0; }
  get height() {
    const t = this.jump / jumpTime;
    return this.lift * 3.6 + 1.66 * 4 * t * (1 - t) * (1 - this.lift);
  }
  get crouch() {
    return Math.min(1, this.slide / 0.09, (slideTime - this.slide) / 0.09) * (1 - this.lift);
  }

  private signal(kind: Cue) { this.cue = { kind, time: this.time }; }

  // Queue only physical input. Replays still contain the exact tick on which
  // an action took effect, and can be played back with input() unchanged.
  request(action: Action) {
    if (this.crash || this.finished) return;
    if (action === 'left' || action === 'right') return this.input(action);
    this.queued = undefined;
    if (this.canPerform(action)) this.input(action);
    else if (action !== 'fly' || this.charge === capacity - 1) {
      this.queued = { action, expires: this.ticks + bufferTicks };
    }
  }

  private canPerform(action: Action) {
    if (this.flying) return false;
    if (action === 'fly') return this.charge === capacity;
    return action === 'jump' ? !this.jump : !this.slide;
  }

  input(action: Action) {
    if (this.crash || this.finished) return;
    if (this.inputs.length <= 12000) this.inputs.push(this.ticks * 8 + actions.indexOf(action));
    if (action === 'left' || action === 'right') {
      this.lane = Math.max(-1, Math.min(1, this.lane + (action === 'left' ? -1 : 1)));
    } else if (this.flying) {
      return;
    } else if (action === 'fly' && this.charge === capacity) {
      this.charge = 0;
      this.flightHits = 0;
      this.flightStart = this.distance;
      this.graceEnd = this.distance + flightLength + 12;
      const direction = this.lane || (this.flightNumber % 2 ? -1 : 1);
      this.rings = [this.lane, this.lane ? 0 : direction, -direction, 0, direction].map((lane, i) =>
        ({ lane, at: this.distance + 17 + 13 * i }));
      this.flightNumber++;
      this.signal('flight');
    } else if (action === 'jump' && !this.jump) {
      this.slide = 0;
      this.jump = jumpTime;
      this.signal('jump');
    } else if (action === 'slide' && !this.slide) {
      this.jump = Math.min(this.jump, 0.11);
      this.slide = slideTime;
      this.signal('slide');
    }
  }

  private extend() {
    while (this.next < this.distance + sight + 12) {
      const at = this.next;
      if (this.day && at > dailyLength - 8) break;
      const row = this.row++;
      const lane = row < 3 ? 0 : this.trail;
      const kind: Obstacle = row === 0 ? 'fence' : row === 1 ? 'arch' : row === 2 ? 'crate'
        : (['fence', 'arch', 'crate'] as const)[Math.floor(this.random() * 3)];
      const safe = lane === 0 ? (this.random() < 0.5 ? -1 : 1) : 0;
      const slalom = row >= 5 && row % 7 < 3;
      // Each row has an open exit. Slalom rows alternate between the centre
      // and an edge, while the other patterns reward jumping or sliding.
      this.items.push({ at, lane, kind: slalom ? 'crate' : kind });
      if (slalom || (row > 2 && this.random() < 0.75)) {
        this.items.push({ at, lane: -lane - safe, kind: slalom || this.random() < 0.55 ? 'crate' : 'fence' });
      }
      this.trail = slalom || kind === 'crate' || (row > 2 && this.random() < 0.28) ? safe : lane;
      for (let i = -3; i <= 2; i++) {
        const height = this.trail === lane && kind === 'fence' ? 0.68 + 1.42 * Math.max(0, 1 - i * i / 4)
          : this.trail === lane && kind === 'arch' ? 0.43 : 0.75;
        this.items.push({ at: at + i * 2, lane: this.trail, kind: 'gem', height });
      }
      this.next += slalom ? 15 : row < 3 ? 22 : 18 + this.random() * 5;
    }
  }

  private collect(item: Item, dz: number, dx: number) {
    if (item.resolved) return;
    if (dz > 0.74) {
      if (!this.flying) this.streak = 0;
      item.resolved = true;
      return;
    }
    const h = item.height ?? 0.75;
    if (this.flying || dx >= 0.46 || h < this.height - 0.25 || h >= this.height + 1.95) return;
    item.pickedAt = this.time;
    item.resolved = true;
    this.gems++;
    this.streak++;
    this.longestStreak = Math.max(this.longestStreak, this.streak);
    this.bonus += 10 * this.multiplier;
    const ready = this.charge === capacity - 1;
    if (this.charge < capacity) this.charge++;
    this.signal(ready ? 'ready' : 'gem');
  }

  private interact() {
    if (this.flying) {
      for (const ring of this.rings) {
        if (ring.pickedAt !== undefined || Math.abs(this.distance - ring.at) > 1.2 || Math.abs(this.x - ring.lane) > 0.53) continue;
        ring.pickedAt = this.time;
        this.ringsHit++;
        this.flightHits++;
        this.bonus += 100 * this.flightHits;
        if (this.flightHits === 3) this.shield = true;
        this.signal(this.flightHits === 3 ? 'shield' : 'ring');
      }
    }
    for (const item of this.items) {
      if (item.resolved) continue;
      const dz = this.distance - item.at;
      if (dz < -0.74) continue;
      const dx = Math.abs(this.x - item.lane);
      if (item.kind === 'gem') {
        this.collect(item, dz, dx);
      } else if (Math.abs(dz) < (item.kind === 'crate' ? 0.72 : 0.38) && dx < 0.52) {
        if (this.protected) { item.resolved = true; continue; }
        if (item.kind === 'fence' && this.height > 0.76) continue;
        if (item.kind === 'arch' && this.crouch > 0.65 && this.height < 0.2) continue;
        if (this.shield || this.charge === capacity) {
          if (this.shield) this.shield = false;
          else this.charge = 0;
          this.graceEnd = this.distance + 10;
          this.savedAt = this.time;
          this.streak = 0;
          item.resolved = true;
          this.signal('save');
        } else {
          this.crash = item.kind;
          this.signal('crash');
          return;
        }
      }
    }
  }

  step(dt: number) {
    // Retain fractional ticks across frames, so the server can replay a run
    // from movement commands alone regardless of the display refresh rate.
    const delta = 1 / 120;
    this.remainder += dt * 120;
    while (this.remainder >= 1 && !this.crash && !this.finished) {
      if (this.queued) {
        if (this.ticks > this.queued.expires) this.queued = undefined;
        else if (this.canPerform(this.queued.action)) {
          this.input(this.queued.action);
          this.queued = undefined;
        }
      }
      this.remainder--;
      this.ticks++;
      this.time += delta;
      this.distance += this.speed * delta;
      this.x += Math.sign(this.lane - this.x) * Math.min(delta / laneTime, Math.abs(this.lane - this.x));
      this.jump = Math.max(0, this.jump - delta);
      this.slide = Math.max(0, this.slide - delta);
      this.interact();
      if (this.finished) {
        this.distance = dailyLength;
        this.signal('finish');
      }
      if (this.day && this.distance >= (checkpoints[this.splits.length] ?? dailyLength)) {
        this.splits.push(this.score);
      }
    }
    if (this.items.some(item => item.at < this.distance - 7)) {
      this.items = this.items.filter(item => item.at >= this.distance - 7);
    }
    this.extend();
  }
}

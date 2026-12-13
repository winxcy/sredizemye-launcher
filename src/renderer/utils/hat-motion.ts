import { Spring } from './spring';

// Time is measured in falls. The two rebounds retain 27% and 9% of
// impact speed, so their round trips last 0.54 and 0.18 falls.
const firstBounce = 0.54;
const secondBounce = 0.18;
const settledAt = 1 + firstBounce + secondBounce;

// Coordinates are in the wordmark's SVG units. On the letter the hat rocks
// about the brim (9, 0). In flight it turns around its centre (12, -6).
export class HatMotion {
  private tilt = new Spring();
  private pom = new Spring();
  private time = 0;
  private onShelf = false;
  private floor = { x: 0, y: 0 };

  setFloor(left: number, bottom: number) {
    // Leave the upside-down crown a fraction above the shelf.
    this.floor = { x: Math.max(left + 22, -13), y: bottom - 9.5 };
  }

  get dropped() { return this.onShelf; }
  get moving() { return this.time !== (this.onShelf ? settledAt : 0); }
  get active() {
    return this.moving || [this.tilt, this.pom].some(s => Math.abs(s.value) > 0.05 || Math.abs(s.speed) > 1);
  }

  nudge(impulse: number) {
    if (this.onShelf || this.moving) return;
    this.tilt.speed = Math.max(-260, Math.min(260, this.tilt.speed + impulse));
    this.pom.speed = Math.max(-540, Math.min(540, this.pom.speed - impulse * 2.1));
  }

  toggle(reduced: boolean) {
    this.onShelf = !this.onShelf;
    if (reduced) this.finish();
    else if (!this.onShelf && this.time === settledAt) this.time = 1;
  }

  finish() {
    this.time = this.onShelf ? settledAt : 0;
    this.tilt.value = this.tilt.speed = this.pom.value = this.pom.speed = 0;
  }

  step(dt: number) {
    const duration = Math.sqrt(2 * Math.max(1, this.floor.y + 7) / 920);
    while (dt > 0) {
      const h = Math.min(dt, 1 / 120);
      dt -= h;
      if (this.moving) {
        const before = this.time;
        this.time = this.onShelf ? Math.min(settledAt, before + h / duration) : Math.max(0, before - h / 0.44);
        if (before < 1 && this.time >= 1) this.pom.speed += 410;
        if (!this.time) this.nudge(145);
      }
      this.tilt.step(0, 2.6, 0.23, h);
      this.pom.step(-this.tilt.value, 3.5, 0.17, h);
    }
    if (!this.active) this.finish();
  }

  pose() {
    if (this.time === settledAt) return { ...this.floor, angle: -180, pom: this.pom.value };
    const t = Math.min(this.time, 1);
    const tilt = -11 + this.tilt.value;
    const a = tilt * Math.PI / 180;
    const startX = 12 + 3 * Math.cos(a) + 6 * Math.sin(a);
    const startY = -0.7 + 3 * Math.sin(a) - 6 * Math.cos(a);
    const u = Math.max(0, this.time - 1);
    const bounce = u < firstBounce ? u * (firstBounce - u) : (u - firstBounce) * (settledAt - this.time);
    const x = startX + (this.floor.x - startX) * t * (2 - t);
    const y = startY + (this.floor.y - startY) * (t * t - bounce) - 24 * t * (1 - t);
    const angle = tilt - (180 + tilt) * t - 180 * bounce;
    return { x, y, angle, pom: this.pom.value };
  }
}

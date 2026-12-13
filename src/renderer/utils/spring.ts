export class Spring {
  value = 0;
  speed = 0;

  step(target: number, hz: number, damping: number, dt: number) {
    const w = 2 * Math.PI * hz;
    this.speed += ((target - this.value) * w * w - 2 * damping * w * this.speed) * dt;
    this.value += this.speed * dt;
  }
}

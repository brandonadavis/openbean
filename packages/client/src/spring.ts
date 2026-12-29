/**
 * A critically damped spring: it can be redirected at any moment and carries its speed over,
 * so a row let go of mid-flick moves on without a hitch.
 */
export class Spring {
  value = 0;
  target = 0;
  /** Per second. */
  velocity = 0;
  private readonly stiffness: number;

  constructor(stiffness = 22) {
    this.stiffness = stiffness;
  }

  /** Puts it somewhere, at rest. */
  set(value: number) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
  }

  /** Moves on by `seconds`. The exact solution, so the frame rate makes no difference. */
  step(seconds: number, precision: number) {
    const away = this.value - this.target;
    const pull = this.velocity + this.stiffness * away;
    const decay = Math.exp(-this.stiffness * seconds);
    this.value = this.target + (away + pull * seconds) * decay;
    this.velocity = (this.velocity - this.stiffness * pull * seconds) * decay;
    const close = Math.abs(this.value - this.target) < precision;
    if (close && Math.abs(this.velocity) < precision * 20) this.set(this.target);
  }

  get resting() {
    return this.value === this.target && this.velocity === 0;
  }
}

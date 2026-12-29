import assert from "node:assert/strict";
import { test } from "node:test";
import { Spring } from "./spring.ts";

test("settles on its target without passing it", () => {
  const spring = new Spring();
  spring.target = 88;
  let frames = 0;
  while (!spring.resting && frames < 120) {
    spring.step(1 / 60, 0.3);
    assert.ok(spring.value <= 88);
    frames += 1;
  }
  assert.equal(spring.value, 88);
  assert.ok(frames < 40);
});

test("goes the same way at any frame rate", () => {
  const [slow, fast] = [new Spring(), new Spring()];
  for (const spring of [slow, fast]) {
    spring.target = 88;
    spring.velocity = 900;
  }
  for (let i = 0; i < 6; i++) slow.step(1 / 60, 0);
  for (let i = 0; i < 12; i++) fast.step(1 / 120, 0);
  assert.ok(Math.abs(slow.value - fast.value) < 1e-6);
});

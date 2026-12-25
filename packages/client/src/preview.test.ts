import assert from "node:assert/strict";
import test from "node:test";
import { fit } from "./preview.ts";

test("scales down to the target width, never up, and never to nothing", () => {
  assert.deepEqual(fit(4000, 3000), { height: 900, width: 1200 });
  assert.deepEqual(fit(3000, 4000), { height: 1600, width: 1200 });
  assert.deepEqual(fit(800, 600), { height: 600, width: 800 });
  assert.deepEqual(fit(20000, 5), { height: 1, width: 1200 });
});

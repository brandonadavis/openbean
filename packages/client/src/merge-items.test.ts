import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeItems } from "./merge-items.ts";

test("a draft is what the server has plus what only this device does, in order", () => {
  const photos = [
    { id: 10, sort_order: 0 },
    { id: 12, sort_order: 2 },
    { id: 13, sort_order: 3 },
  ];
  const local = [
    { id: "known", mediaId: 10, sort_order: 0 },
    { id: "never-sent", sort_order: 1 },
    // Arrived, but the app was closed before it heard.
    { id: "unheard", sort_order: 2 },
    { id: "picked-later" },
  ];
  const { dropped, items } = mergeItems(photos, local, [13]);
  assert.deepEqual(
    items.map((item) => item.id),
    [10, "never-sent", 12, "picked-later"],
  );
  assert.deepEqual(
    items.map((item) => item.mediaId),
    [10, undefined, 12, undefined],
  );
  assert.deepEqual(
    dropped.map((item) => item.id),
    ["known", "unheard"],
  );
});

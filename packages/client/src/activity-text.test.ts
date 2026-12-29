import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityItem, Author, MediaType } from "@openbean/shared";
import { activityText } from "./activity-text.ts";

const author = (id: number, name: string): Author => ({ avatar_url: null, id, name });
const [me, sam, kim] = [author(1, "Me"), author(2, "Sam"), author(3, "Kim")];

const say = (
  kind: ActivityItem["kind"],
  actors: Author[],
  owner: Author,
  types: MediaType[] = [],
  commenter?: Author,
) => {
  const post = { author: owner, photos: types.map((type) => ({ type })) };
  const comment = commenter ? { author: commenter, body: "" } : null;
  const { what, who } = activityText({ actors, comment, kind }, post, me.id);
  return `${who} ${what}`;
};

test("posts say what is in them", () => {
  assert.equal(say("post", [sam], sam), "Sam posted an update");
  assert.equal(say("post", [me], me, ["image"]), "You posted a photo");
  assert.equal(say("post", [sam], sam, ["video", "video"]), "Sam posted 2 videos");
  assert.equal(say("post", [sam], sam, ["image", "video"]), "Sam posted 2 photos and videos");
});

test("likes name one or two people and count the rest", () => {
  assert.equal(say("post_like", [sam], me), "Sam liked your post");
  assert.equal(say("post_like", [sam, me], kim), "Sam and you liked Kim's post");
  assert.equal(say("post_like", [sam, kim, me], sam), "Sam and 2 others liked Sam's post");
});

test("a comment like is about whose comment it is, not whose post", () => {
  assert.equal(say("comment_like", [kim], me, [], sam), "Kim liked Sam's comment");
  assert.equal(say("comment", [kim], kim, [], kim), "Kim commented on their own post");
});

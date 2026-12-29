import type { ActivityItem, Author, PhotoView } from "@openbean/shared";

/** "3 photos", "a video", or "an update" for a post with neither. */
function media(photos: Pick<PhotoView, "type">[]) {
  const videos = photos.filter((photo) => photo.type === "video").length;
  const n = photos.length;
  if (n === 0) return "an update";
  if (videos === n) return n === 1 ? "a video" : `${n} videos`;
  if (videos === 0) return n === 1 ? "a photo" : `${n} photos`;
  return `${n} photos and videos`;
}

/** What an activity row says, in two parts: "Sam and 2 others" and "liked your post". */
export function activityText(
  item: Pick<ActivityItem, "kind" | "actors" | "comment">,
  post: { author: Author; photos: Pick<PhotoView, "type">[] },
  me: number | undefined,
) {
  const [first, second] = item.actors;
  const name = (who: Author, you: string) => (who.id === me ? you : who.name);
  let who = name(first, "You");
  if (item.actors.length === 2) who += ` and ${name(second, "you")}`;
  if (item.actors.length > 2) who += ` and ${item.actors.length - 1} others`;

  const whose = (owner: Author) => {
    if (owner.id === me) return "your";
    if (item.actors.length === 1 && owner.id === first.id) return "their own";
    return `${owner.name}'s`;
  };
  const what = {
    comment: () => `commented on ${whose(post.author)} post`,
    comment_like: () => `liked ${whose(item.comment?.author ?? post.author)} comment`,
    post: () => `posted ${media(post.photos)}`,
    post_like: () => `liked ${whose(post.author)} post`,
  }[item.kind]();
  return { what, who };
}

# Google Photos backend

Photos and videos are stored in a Google account you choose, and Google signs people in.
You need two values from Google. See [DEPLOY.md](../DEPLOY.md) for what every install needs.

## 1. Google Cloud

In a [Google Cloud](https://console.cloud.google.com) project:

1. **APIs & Services → Library:** enable **Photos Library API**.
2. **Google Auth Platform → Audience:** choose *External*, then **Publish app**. Left in
   *Testing*, Google disconnects the photo account every 7 days.
3. **Google Auth Platform → Clients:** create a *Web application* client with one redirect URI:

   ```
   https://beans.example.com/api/auth/google/callback
   ```

## 2. openbean

Start from [`deploy/openbean-google.yml`](../deploy/openbean-google.yml) and set:

```
APP_ORIGIN=https://beans.example.com
BOOTSTRAP_ADMIN_EMAIL=you@gmail.com
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```

```bash
docker compose up -d openbean
```

## 3. Connect the photo account

Sign in, open **Settings** (your picture on the Activity page, on a phone), and choose **Connect Google Photos**. Pick the account that should
hold the photos; it can be yours, or one made for the family.

- Google warns that it hasn't verified the app. It's your own: choose **Advanced**, then
  continue.
- **Tick all the Google Photos boxes.** openbean refuses the connection otherwise.

Once posts exist, you can reconnect the same account but not switch to another.

## The albums

Uploads go into an album for the year they were **taken**, whatever date the post has:
**openbean 2025**, **openbean 2026** and so on, each made when first needed. The year comes from the date
Google Photos has for the photo, in UTC, so one taken late on New Year's Eve can land in the
next year. Files with no date of their own count as taken when they were uploaded.

Set `ALBUM_NAME` to use something other than "openbean". A new name only applies to new
uploads, and renames the deleted album below to match. The photos are also in the account's main library, as
Google Photos has no hidden place to put them; use an account of its own to keep them out of
yours.

Photos posted before there was an album a year stay in the single **openbean** album.

## Copies on your own disk

In the background, openbean downloads a copy of every photo and video in a post or draft, in
case Google Photos ever goes away. That includes everything posted before this existed. It
takes one file every 20 seconds, newest first, to leave most of Google's daily limit for the
app: about 4,000 a day. **Settings** shows how far it has got.

- They go in `media`, next to the database. Set `MEDIA_DIR` to put them elsewhere, ideally on
  another disk. To move them later, move the files too.
- Files are named by the day they were taken: `original/2026/2026-05-01_1f0c….jpg`.
- They are the best Google's API gives, which isn't quite what was uploaded: photos lose their
  **location**, and videos are Google's **high-quality transcode**. For the exact originals,
  use [Google Takeout](https://takeout.google.com).
- Nothing deletes a copy. When a post or photo is deleted, its copy stays and is marked as
  trashed in the database (`media_copies.trashed_at`). Something deleted before its turn came
  has no copy.
- It pauses when less than 2 GB is free, or if the disk looks unmounted.
- `media_copies` in the database says which file belongs to which photo, so back up the
  database along with the files. openbean doesn't show photos from the copies yet.

## Clearing out deleted photos

Google's API can't delete anything. When a post or photo is deleted in openbean, it moves
from its album to one called **openbean – deleted**. Now and then, open that album in Google Photos,
select everything, and choose **Move to trash** (removing from the album is not enough).
Posting the same file again takes it back out of the album.

## Check these after setting up

openbean is tested against a stand-in for Google, not Google itself. With your own account,
try:

1. Post a video, then play and seek it on an iPhone. If openbean logs `Google ignored a Range
   request`, videos won't play properly there.
2. Delete a post with a photo, and look for it in **openbean – deleted**.
3. Post the same photo again, and check that it has left the album.
4. Post an old photo and an old video, and check that each is in the album for the year it was
   taken.

## Limits

- Browsers send files straight to Google, not through openbean. If that fails, the file goes
  through openbean instead, and the browser console says why.
- openbean only sees photos it uploaded, never the rest of the account.
- Photos count against the account's storage. Google takes photos up to 200 MB and videos
  up to 20 GB.
- Videos are played from Google's transcoded copy, and show no duration.
- Google allows 10,000 API requests a day.
- **Backups:** see [Copies on your own disk](#copies-on-your-own-disk).

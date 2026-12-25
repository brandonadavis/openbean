# Firefox: photos fail to load on hard reload

**Date:** 2026-09-08 (local) / 2026-09-09 UTC
**Status:** **Resolved to a Firefox bug** (see "Resolution" at the bottom). Not the network
path, not the app. The sections below are the original investigation, kept for the record.

---

## Resolution (2026-09-08, from an `about:logging` capture)

Firefox is the only browser that sends HTTP/2 requests as **TLS 1.3 0-RTT early data** over
TCP. Shift-reload is the only time it has to open a *new* connection to
`storage.googleapis.com` (it closes every pooled connection on shift-reload:
`nsHttpConnectionMgr::OnMsgDoShiftReloadConnectionCleanup`). Sequence in the log:

1. `TlsHandshaker::Check0RttEnabled - Starting 0RTT for h2!` — Firefox starts an H2 session
   before the handshake completes and queues all 60 image requests into early data.
2. After exactly **14,336 bytes** of early data (BoringSSL's `kMaxEarlyDataAccepted`, i.e.
   Google's limit), `PR_Write returned [n=0]` → `FlushOutputQueue rv=80470002`
   (`NS_BASE_STREAM_WOULD_BLOCK`).
3. Firefox treats that as fatal: `nsHttpConnection::CloseTransaction reason=80470002` →
   `Http2Session::Close` → every stream `CloseStream ... 80004004` (`NS_ERROR_ABORT`).
   `ShouldRestartOnResumptionError` declines to retry for `NS_ERROR_ABORT`, so the 60
   requests die with no status, no protocol, 0 bytes — exactly what DevTools showed.

Connections that carried only one request (the other Google hosts in the same load) hit
"early data ... has not been accepted", restarted cleanly, and succeeded. The bulk
connection died before it got that far.

- **Why VPN fixes it:** through a proxy `Check0RttEnabled` returns early
  (`if (mConnInfo->UsingProxy()) return;`) — no 0-RTT at all.
- **Why ETP-off didn't:** unrelated to content blocking.
- **Confirm:** `about:config` → `security.tls.enable_0rtt_data` → `false`, shift-reload.
- **App-side mitigation that actually works:** keep the cold-load burst under ~40
  requests to one host so the early-data window never fills. Gating the
  `PhotoCarousel.vue` thumbnail `background-image` on the same rule as the `<img src>`
  does that.

### Bugzilla: no existing report covers this — worth filing

Checked every early-data/0-RTT bug in `Core :: Networking: HTTP` (via the Bugzilla REST
API, not just search) for one matching this exact failure. None do:

| Bug | Actual mechanism | Status |
|---|---|---|
| [1344890](https://bugzilla.mozilla.org/show_bug.cgi?id=1344890) | Early data rejected mid-handshake, generic h2/TLS 1.3 bring-up bug | Fixed 2017 |
| [1345240](https://bugzilla.mozilla.org/show_bug.cgi?id=1345240) | After early data fails, Firefox forgets to `ResumeRecv()`, causing a **stall**, not an abort | Fixed 2017 |
| [1740856](https://bugzilla.mozilla.org/show_bug.cgi?id=1740856) | POST-specific stall when 0-RTT is enabled | Fixed 2022 |
| [1692569](https://bugzilla.mozilla.org/show_bug.cgi?id=1692569) | Parallel connections sporadically failing during early data | Fixed 2021 |
| [2014416](https://bugzilla.mozilla.org/show_bug.cgi?id=2014416) | **HTTP/3** (not H2) connection hangs forever stuck in the 0-RTT state | Fixed Feb 2026; related hangs still being reported afterward |

None of them describe a connection that **successfully** negotiates 0-RTT, fills the
server's early-data allowance exactly, gets a normal would-block signal, and has Firefox
treat that as fatal — aborting every multiplexed stream instead of pausing the write and
resuming once the handshake finishes. That's a distinct gap: `OnSocketWritable` in
`nsHttpConnection.cpp` only special-cases `WOULD_BLOCK` when
`!mTlsHandshaker->EarlyDataCanNotBeUsed()`; once the early-data buffer is actually full it
falls through to closing the transaction with the raw socket error instead of buffering
and resuming after `HandshakeDone`.

**Recommendation:** file it. Suggested target: `Core :: Networking: HTTP`. Suggested
title: "H2 0-RTT early-data write hitting server's early-data limit aborts all
multiplexed streams instead of pausing." Attach:
- The Firefox Profiler capture (`Firefox 2026-09-08 20.39 profile.json`) already collected.
- The four-line sequence above (`Check0RttEnabled` → `PR_Write returned [n=0]` →
  `CloseTransaction reason=80470002` → `CloseStream ... 80004004` ×60).
- Repro: a page firing 40+ same-origin requests on a fresh connection (0-RTT default-on),
  e.g. this app's feed after a shift-reload against `storage.googleapis.com`.

Not filed yet — pending the user's go-ahead / Mozilla account.

---

## Symptom

- Feed photos fail to load in **Firefox 155 (macOS)** after a **hard reload** (shift-reload).
- **Normal reload works.** Chrome and Safari are unaffected — Firefox only.
- Failing requests in the Network panel:
  - `Transferred 0 B (0 B size)`
  - **Protocol column empty** (working rows show `HTTP/2`)
  - No status line
  - Firefox reports: *"The connection used to fetch this resource was not secure."*

That Firefox string is its fallback text when a request has **no TLS security info to
report** — i.e. the connection never completed a handshake. It is a symptom of "the
connection never happened", not a mixed-content or certificate problem. Nothing in the app
can emit an `http://` URL: the presigner builds URLs from `S3_ENDPOINT`, which is
`https://storage.googleapis.com` in both `wrangler.jsonc` and `.env`.

**Why hard-reload-only:** photos are uploaded with `Cache-Control: public, max-age=31536000,
immutable` and their presigned URLs are signed to a stable 24h window (`READ_WINDOW` in
`packages/server/src/s3.ts`), so they are byte-identical between page loads. A normal reload
therefore serves every photo from disk cache without touching the network. A hard reload is
the only time the browser opens real connections for them. The failure was likely present
for a while and masked by the cache.

---

## Evidence gathered

### 1. The object is fine and the URL is valid

A complete signed URL was taken from the failing request in DevTools and replayed with curl
(signature redacted below; the original was valid and unexpired at the time):

```
GET https://storage.googleapis.com/photobucket.subdavis.com/posts/21/02755869-….thumb.webp
    ?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=…&X-Amz-Date=20260909T000000Z
    &X-Amz-Expires=90000&X-Amz-SignedHeaders=host&X-Amz-Signature=…
→ HTTP/2 200, content-type: image/png, content-length: 110324
```

Replayed again with Firefox's exact `Referer`, `Sec-Fetch-Dest/Mode/Site` and
`Cache-Control: no-cache` headers: still `200`. Response carries no redirect, no
`X-Content-Type-Options: nosniff`, no CORS oddity, correct `cache-control`, and
`alt-svc: h3=":443"`.

So: **signing, expiry, and GCS are all healthy.** The request never reached Google.

### 2. All three renditions exist for the sampled photo

Probed with the app's own presigner (`packages/server/src/s3.ts`) using the credentials in
`packages/server/.env`, which are the same key ID that appears in the production URLs:

| key | content-type | size |
|---|---|---|
| `posts/21/<uuid>.jpg` (original) | image/jpeg | 5,074,869 |
| `posts/21/<uuid>.thumb.webp` | **image/png** | 110,324 |
| `posts/21/<uuid>.display.webp` | image/webp | 453,332 |

The display rendition work is functioning (5.07 MB → 453 KB). See "Unrelated findings" for
the PNG thumbnail.

### 3. GCS does not rate-limit the burst

100 parallel GETs of the same object from this machine: **100 × `200`, all HTTP/2**. No
resets, no 429s.

### 4. Client-side eliminations, in order

| Tried | Result |
|---|---|
| Enhanced Tracking Protection **off** for the site, hard reload | **Still fails** |
| Firefox built-in VPN **on**, hard reload | **Fixes it** |

---

## Conclusion

Firefox's built-in VPN is an HTTPS proxy: it tunnels everything over TCP to the proxy and
changes the egress path entirely, which means **QUIC/UDP never leaves the machine**. That it
resolves the problem, combined with connections that never negotiate a protocol and transfer
zero bytes, points at the local network path rather than the browser profile or the app.

Leading candidates, both local:

1. **QUIC/UDP 443 being dropped or degraded** by a router, ISP middlebox, or security
   software. Google advertises `alt-svc: h3` and Firefox acts on it more eagerly than Chrome
   does, which would explain why only Firefox is affected.
2. **The path choking on a burst of new connections** (e.g. consumer-router NAT table
   exhaustion). The VPN also sidesteps this by funnelling everything through one tunnel.

### Next test (not yet run)

With the VPN **off**: `about:config` → `network.http.http3.enable` → `false` → hard reload.

- Images load → QUIC is the mechanism (candidate 1).
- Still broken → the path itself (candidate 2), or an extension. Test extensions with a
  hard reload in a Private Window; Firefox's Network panel names the extension in a
  "Blocked By" column when that is the cause.

Firefox logs a reason for genuinely blocked requests in the Web Console (e.g. *"The resource
at … was blocked because content blocking is enabled"*). No such message has been reported,
which is consistent with a connection failure rather than a policy block.

---

## Relevant context: recent image-delivery work

This bug surfaced immediately after a round of image-delivery changes. None of them are
implicated (the failure is a connection that never happened, and it reproduces against
objects that serve fine over curl), but the next investigator should know the code moved:

- **Three renditions per photo**: 180px thumb, **1600px WebP display copy (new)**, and the
  original kept for archive. `packages/client/src/thumbnail.ts`, migration
  `packages/server/migrations/0003_photo_display.sql`.
- Renditions are encoded **client-side in a Web Worker** at pick time
  (`thumbnail.worker.ts`), and the editor previews the display copy rather than the picked
  original.
- `useLoadNear` (`packages/client/src/composables/viewport.ts`) **no longer latches** — it
  now releases `loaded` when a card leaves the three-viewport window, so `<img src>` is
  dropped and the decode freed. This *does* cancel in-flight loads when a card leaves the
  window, which can look like a failed request. Ruled out here because the failure is
  Firefox-exclusive and this code path is browser-agnostic — but keep it in mind.
- **`content-visibility: auto` / `contain-intrinsic-size` were removed** from `PostCard.vue`.
  A skipped subtree may have been deferring background-image fetches; nothing does now.
- `hydrate()` in `packages/server/src/routes/posts.ts` returns `url: null` whenever
  `display_key` is set, to avoid signing a URL nothing renders.

### A change made and then reverted

`PhotoCarousel.vue`'s `slideStyle()` sets a `background-image` for **every slide of every
post in the feed**, gated by nothing — the `load` prop only gates the `<img src>`. A feed of
multi-photo posts therefore issues one thumbnail request per photo across all 20 posts the
moment it renders (invisible while they're all cache hits). Gating it on `props.load` was
tried as a burst-reduction mitigation and **reverted at the user's request** once the VPN
result showed the cause was the network path. The observation stands and may still be worth
acting on independently.

---

## Unrelated findings (real bugs, not yet fixed)

1. **Thumbnails are PNGs, not WebP.** `canvas.convertToBlob({type:"image/webp"})` falls back
   to PNG silently on browsers that can't encode WebP, and existing rows were uploaded before
   `encode()` grew a guard for that. Measured: **110 KB** for a 180×240 thumb that should be
   ~6 KB. A 20-post feed page pulls ~2.2 MB of pure placeholder. Fix: extend
   `packages/server/scripts/backfill-display.ts` to HEAD each `thumb_key`, regenerate
   anything that isn't `image/webp`, and write it **under a new key** — the old one is cached
   `immutable`, so an in-place overwrite would never reach a browser that already has it.

2. **`display_key` can be set for an object that was never uploaded.** The column is written
   when the photo row is created, but the display PUT that follows is best-effort and its
   failure is swallowed (`uploadPhotos` in `packages/client/src/stores/posts.ts`). Because
   `hydrate()` now returns `url: null` whenever `display_key` is set, such a photo has **no
   usable URL at all**. The backfill script can't repair it either — it selects
   `WHERE display_key IS NULL`. Same `--verify` pass as (1) would close this.

---

## Key files

| Path | Role |
|---|---|
| `packages/server/src/s3.ts` | SigV4 presigning, `READ_WINDOW` URL-stability window |
| `packages/server/src/routes/posts.ts` | `hydrate()` — mints the presigned read URLs |
| `packages/client/src/thumbnail.ts` | Rendition sizes, canvas encode, worker dispatch |
| `packages/client/src/components/PhotoCarousel.vue` | `src` gating, thumb backgrounds |
| `packages/client/src/composables/viewport.ts` | `useLoadNear`, `useInfiniteScroll` |
| `packages/server/scripts/backfill-display.ts` | One-time rendition backfill (ImageMagick) |

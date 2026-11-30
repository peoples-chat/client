# Spike #177: can a Bunny script render the profile page?

**Result: yes on paper, with one thing left to try on Bunny itself.** Researched 29 November 2026. This is task 22
of the invite-link plan ([docs/spikes/155-invite-links.md](155-invite-links.md#follow-up-tasks)).

**Recommendation: Bunny.** Make the page a standalone Bunny edge script in the website repository, beside the
sign-up script. Before task 2 builds on it, run [one test on Bunny](#the-test-on-bunny), which takes about ten
minutes and needs the Bunny account. If that test fails, fall back to Brian's second choice, the Hetzner VPS. The
same handler then runs under Deno or Node there almost unchanged ([The fallback](#the-fallback-the-vps)).

| Question | Answer | Where |
| --- | --- | --- |
| Can a script open relay WebSockets? | **Not documented either way.** Bunny documents only WebSockets *into* a script. A documented fallback is a raw TLS connection (`node:tls`), over which a small WebSocket client works | [1](#1-relay-websockets) |
| Fetch a kind-0 profile fast enough? | Yes, going by the proof run here: 0.4 to 0.5 s for a page that isn't cached, and the pull zone caches it after that. Bunny counts CPU time only (30 s), not waiting | [2](#2-time-limits-and-cost) |
| Render HTML with Open Graph tags? | Yes. The proof writes `og:title`, `og:description`, `og:url`, `og:image` and `noindex` | [The proof](#the-proof) |
| Limits, timeouts, cost | 30 s of CPU, 128 MB, 50 subrequests, 10 MB of code. No wall-clock limit is documented. $0.20 per million requests, at least $0.22 a month | [2](#2-time-limits-and-cost) |
| Place in the website repository, and deploying | `ops/edge/profile-page.ts`, with an `ops/bin/profile-page-deploy` like `signup-deploy`, or Bunny's GitHub Action | [3](#3-the-website-repository-and-deploying) |
| `assetlinks.json` and `apple-app-site-association` | The same script answers both, as JSON with no redirect, from environment variables | [4](#4-the-well-known-files) |

## Method and sources

- **Code read** at these commits:

  | Repository | Commit | Dated |
  | --- | --- | --- |
  | `peoples-chat/www` | `8e1ea4c7f71dbb28bbca31ca5c6f78c1917492ec` | 24 Nov 2026 |
  | This repository | `8d7fc5f18265ecf5b66d8f1904223fb37823b8e0` | 29 Nov 2026 |
  | `BunnyWay/edge-script-sdk`, branch `main` | Read on GitHub, commit not recorded | |

- **Web pages** were all read on 29 November 2026, through a tool that returns page text, sometimes summarised.
  Quotes are as the tool gave them, so check a quote against its page before reusing it.
- **Unverified** marks what no primary source confirmed.
- **The proof** ([below](#the-proof)) ran under Node 26.13 on a Mac in Denmark, against the public relays, on
  29 November 2026. It has **not** run on Bunny: this run had no Bunny account.

## 1. Relay WebSockets

A relay speaks Nostr over a WebSocket ([NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md)), so the
script must open a connection *out* to a relay.

- **The runtime.** Bunny's scripts run on "our own customized Deno runtime", with "a subset of what is available from
  Deno or Node" ([runtime](https://bunny.net/docs/scripting/runtime.md)). Deno itself has the browser's
  `WebSocket` client. Whether Bunny's subset keeps it is **unverified**.
- **What Bunny documents is the other direction.** `request.upgradeWebSocket()` "Upgrades an incoming HTTP request to
  a WebSocket connection" ([WebSockets](https://bunny.net/docs/scripting/websockets.md)). No page, changelog entry
  or SDK example read here uses `new WebSocket(url)`.
- **The documented fallback.** Edge Scripting "supports the client side of the Node.js `node:tls` module, so a script
  can open an outbound TLS connection and speak any protocol over it, not just HTTP"
  ([node:tls](https://bunny.net/docs/scripting/node-tls.md)). A WebSocket client over TLS is a handshake and a
  simple frame format ([RFC 6455](https://www.rfc-editor.org/rfc/rfc6455)): about 150 lines, or a small library.
  Not written for this spike.
- **`fetch` works out**, for the photo: "For HTTP and HTTPS endpoints, prefer `fetch()`" (same page), and Bunny's
  example proxies with `fetch` ([fetch-url](https://bunny.net/docs/scripting/standalone/examples/fetch-url.md)).
- **Subrequests.** A script may make 50 ([limits](https://bunny.net/docs/scripting/limits.md)). Whether a WebSocket
  counts as one is **unverified**. The proof opens 5 to 8 per page (5 relays and up to 3 hints from an nprofile).

The proof uses `new WebSocket(url)`. On a runtime without it, each relay fails with a `ReferenceError`, which the page
reports in a comment, so the [test on Bunny](#the-test-on-bunny) answers this question in one request.

## 2. Time, limits and cost

### How long a page takes

The proof's runs from here, cold (no cache), with five relays:

| Profile | Page | First relay with the profile | Slowest relay |
| --- | --- | --- | --- |
| `npub1sg6p…` | 500 ms, 451 ms | 179 ms, 132 ms (`nos.lol`) | `relay.us.whitenoise.chat` failed at 484 ms, 436 ms |
| `npub180cv…` | 400 ms, 406 ms, 458 ms | 132 ms, 126 ms, 140 ms | 398 ms, 405 ms; failed at 444 ms once |

- `relay.peoples.chat` and `relay.eu.whitenoise.chat` answered within 126 to 223 ms every time.
- **Most of the page's time is the proof's own wait.** Once one relay has given the profile, the others get 300 ms to
  give a newer one (`GRACE_MS`). Waiting less makes pages faster, at the cost of now and then an older name.
- **The hard ceiling is 2.5 s** (`RELAY_TIMEOUT_MS`). njump, which does the same on a server, waits up to 5 s
  ([`render_profile.go`](https://raw.githubusercontent.com/fiatjaf/njump/master/render_profile.go), read 27 November
  2026 for #155).
- **Photos** took 79 to 152 ms, fetched from their own servers and passed through.
- **A warm page took 1 ms,** from the script's memory. In practice the pull zone answers repeat visits itself
  ([Caching](#caching)).
- Bunny's points of presence will be nearer some relays and further from others. These numbers are from Denmark; the
  [test on Bunny](#the-test-on-bunny) prints the same timings from Bunny's network.

**Fast enough for previews?** Apple's previews need the tags in the page itself, with no script run
([TN3156](https://developer.apple.com/documentation/technotes/tn3156-create-rich-previews-for-messages), read for
#155). No source read states how long a crawler waits; under a second is safe going by njump's 5 s working in practice.
**Unverified.**

### Bunny's limits

From [limits](https://bunny.net/docs/scripting/limits.md):

| Limit | Value | For this page |
| --- | --- | --- |
| CPU time per request | 30 s, "measured while the script is actually using the CPU" | Parsing a few kilobytes of JSON: milliseconds. Waiting on relays doesn't count |
| Active memory | 128 MB | A page and a photo of at most 2 MB |
| Subrequests | 50 | 5 to 8 relays and one photo |
| Script size | 10 MB | The proof is 13 kB |
| Startup time | 500 ms | No dependencies to load |
| Environment variables | 128 per script, 2 KB each | Two, for the well-known files |

- "A script that consistently hits or exceeds one will be throttled or terminated" (same page).
- **No wall-clock limit is documented**, so the 2.5 s relay timeout is the script's own. **Unverified** whether Bunny
  cuts a request off sooner.

### Where it runs

"Edge Scripts run on a subset of the bunny.net global network", 72 points of presence; "Requests that reach a PoP
without Edge Scripting are forwarded to the nearest supported location before your code runs"
([regions](https://bunny.net/docs/scripting/regions.md)).

### Caching

- **A standalone script is the origin of its pull zone**: such scripts "act as the origin for their Pull Zone, so by
  default they only execute when the cache is missed"
  ([standalone](https://bunny.net/docs/scripting/standalone/overview.md)). So a page is rendered once per point of
  presence and cache period, not once per visitor.
- The proof sends `Cache-Control: public, max-age=300` for a found profile and 30 s for none. That the pull zone
  follows the script's `Cache-Control` is **unverified**; the zone also has a cache time of its own to set
  (`CacheControlMaxAgeOverride` in the [pull zone API](https://bunny.net/docs/api-reference/core/pull-zone/update-pull-zone.md)).
- Bunny has a Cache API too (`caches.default`), but "cache contents do not replicate outside the originating region"
  ([cache](https://bunny.net/docs/scripting/cache/index.md)). Not needed with the pull zone's cache.

### Photos

- The script fetches the photo and serves it from `on.peoples.chat/<npub>/photo`, so visitors never contact the
  photo's host, as the plan asks (#155, section 3).
- **Resizing.** Bunny Optimizer resizes images through the pull zone with parameters such as `?width=500`
  ([dynamic images](https://bunny.net/docs/optimizer/dynamic-images/overview.md)). Whether it resizes what a script
  returns is **unverified**, and its price was not checked. Without it, the proof passes photos up to 2 MB through
  unchanged; WhatsApp wants a preview image under 600 KB
  ([WhatsApp link previews](https://developers.facebook.com/docs/whatsapp/link-previews/), read for #155).

### Cost

"$0.02 per 1000 s" of CPU and "$0.20 per million" requests, with a minimum of $0.22 a month
([pricing](https://bunny.net/docs/scripting/pricing.md)). Bandwidth is billed as for any pull zone. With pages cached
for minutes, the page costs the minimum until it is very popular. No free tier is stated.

### Logs

- The pull zone's access log can be switched off (`EnableLogging` in the
  [pull zone API](https://bunny.net/docs/api-reference/core/pull-zone/update-pull-zone.md)), which task 2 asks for
  ("with no access log"). When on, logs are "retained for 3 days", with addresses shortened by default
  ([logging](https://bunny.net/docs/cdn/logging/index.md)).
- The script's own log holds what it writes with `console` ([logs](https://bunny.net/docs/scripting/logs.md)). The
  proof writes nothing. Whether that log can be switched off is **unverified**.

## 3. The website repository, and deploying

The website already has one script: `ops/edge/signup.ts`, a standalone script that "stores nothing"
(`peoples-chat/www` `ops/edge/signup.ts:1-3`), deployed by hand with `ops/bin/signup-deploy`
(`README.md:57-60`). The page fits the same pattern:

| | Sign-up (today) | Profile page (proposed) |
| --- | --- | --- |
| Code | `ops/edge/signup.ts` | `ops/edge/profile-page.ts` |
| Deploy | `ops/bin/signup-deploy` | `ops/bin/profile-page-deploy`, a copy with another name and the variables below |
| Kind | Standalone, with a pull zone of its own (`ops/bin/signup-deploy:23-24`) | The same |
| Address | The pull zone's `*.b-cdn.net` name | `on.peoples.chat`, as a hostname on its pull zone |
| Settings | Secret `RESEND_API_KEY` | Variables `ANDROID_CERT_SHA256` and `APPLE_TEAM_ID` |

- **The hostname.** The script's zone is an ordinary pull zone: in the API it has `OriginType` 4, "Edge Script"
  ([pull zone API](https://bunny.net/docs/api-reference/core/pull-zone/update-pull-zone.md)). Pull zones take custom
  hostnames, with free certificates ([custom hostname](https://docs.bunny.net/cdn/custom-hostname)). That this works
  for a script's zone is **unverified** but expected. DNS: a `CNAME` from `on.peoples.chat` to the zone's
  `b-cdn.net` name.
- **Upload.** `signup-deploy` sends the file's text as `Code` (`ops/bin/signup-deploy:28`), one file. The proof is one
  file with no imports for that reason. Bunny resolves `npm:` and `jsr:` imports at run time
  ([Bunny blog, 3 March 2025](https://bunny.net/blog/edge-scripting-just-evolved-faster-safer-and-even-more-powerful/)),
  so a library for checking signatures (below) doesn't need a bundler. Relative imports in an uploaded file are
  **unverified**.
- **Or GitHub.** `BunnyWay/actions/deploy-script@main` deploys a file on push, with `script_id`, `deploy_key` and
  `file` ([GitHub Actions](https://bunny.net/docs/scripting/github-actions.md)). The website pushes `main` to GitHub
  only after a deploy (`README.md:62-68`), so either works. Keeping it by hand matches the sign-up script.
- **Locally.** The SDK falls back to `Deno.serve` outside Bunny
  ([`serve.ts`](https://raw.githubusercontent.com/BunnyWay/edge-script-sdk/main/libs/bunny-sdk/src/net/serve.ts)).
  The proof runs under Node with `try.mjs`.
- **The look.** The page can't import the site's Astro components. It can copy the colours from the top of
  `src/styles/site.css` and load Albert Sans from `peoples.chat`, which the CDN already serves (`README.md:14-15`).
  Customisation (task 26) is later.
- **Publishing the site doesn't touch the script**, as for sign-up (`README.md:59-60`).

## 4. The well-known files

- **Android** wants `/.well-known/assetlinks.json` as `application/json`, without redirects, on each host
  ([Configure website associations](https://developer.android.com/training/app-links/configure-assetlinks), read for
  #155).
- **iOS** wants `/.well-known/apple-app-site-association`, over HTTPS "with no redirects", one per subdomain
  ([Supporting associated domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains),
  read for #155).
- **The script answers both** from the same host. The proof builds them from two variables: the Android
  certificate's SHA-256 (from the Play Console, with Play App Signing) and the Apple team ID (#61). Until a variable
  is set, the file answers 404 rather than something wrong, since Apple and Android cache what they fetch for days.
  Package `chat.peoples.client` is the app's identifier (`src-tauri/tauri.conf.json:6`).
- `Response.json` sends `application/json`, for both.
- They could also be static files in a storage zone, but `on.peoples.chat` has none: everything on it is the script.

## 5. What the real page adds (task 3)

The proof leaves out, on purpose:

- **Checking the event's signature.** A relay could otherwise serve a made-up profile for any key. WebCrypto has no
  secp256k1, so this needs a library: `@noble/curves`, by `jsr:` or `npm:`, is a reasonable choice. A dependency for
  the website repository, to argue in its pull request.
- The design, "Open in Nostr" and room for more apps, Copy for the npub, the QR code for computers, and the
  `intent://` link on Android (#155, section 3). `peopleschat://<npub>` in the proof is a placeholder until task 5
  fixes the scheme's form.
- Trimming the photo: a size limit, and resizing if Optimizer does it ([Photos](#photos)).
- Limits per address against flooding. Not looked at for Bunny.

## The proof

`docs/spikes/177-bunny-page/profile-page.ts` is the whole page, as one standalone script with no imports:

- `GET /npub1…` and `/nprofile1…`: decodes the key (NIP-19), asks five relays for kind 0 at once, takes the newest,
  and answers HTML with Open Graph tags, `noindex`, the profile's text escaped, and `Server-Timing`. A comment at the
  end lists each relay's outcome and time.
- `GET /npub1…/photo`: the photo, fetched by the script.
- `GET /.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`.
- On Bunny it calls `Bunny.v1.serve(handle)`, which is what `BunnySDK.net.http.serve` does there
  ([`serve.ts`](https://raw.githubusercontent.com/BunnyWay/edge-script-sdk/main/libs/bunny-sdk/src/net/serve.ts)).
  That global is not in Bunny's documentation; the real page imports the SDK as `signup.ts` does.

To run it here: `node docs/spikes/177-bunny-page/try.mjs npub1…`. It prints the timings, the tags, the photo's size
and the well-known files. Output from 29 November 2026:

```text
npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6
  hex 3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d, round trip true
  cold: 200 in 400 ms, 1714 bytes, public, max-age=300
    <meta property="og:type" content="profile">
    <meta property="og:title" content="fiatjaf on peoples.chat">
    <meta property="og:description" content="boa idéia, já que eu também tinha pensado">
    <meta property="og:url" content="https://on.peoples.chat/npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6">
    <meta property="og:image" content="https://on.peoples.chat/npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6/photo">
    399 ms, wss://relay.peoples.chat answered 132 ms; wss://relay.eu.whitenoise.chat answered 135 ms; wss://nos.lol answered 137 ms; wss://relay.primal.net answered 211 ms; wss://relay.us.whitenoise.chat answered 398 ms
  warm: 200 in 1 ms, 1714 bytes, public, max-age=300
  photo: 200 image/jpeg 30158 bytes in 134 ms

assetlinks.json without ANDROID_CERT_SHA256: 404
assetlinks.json with it: 200 application/json [{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"chat.peoples.client","sha256_cert_fingerprints":["AA:BB"]}}]
```

## The test on Bunny

What the run here could not do, because it had no Bunny account. About ten minutes in the dashboard:

1. Edge Scripting → Add script → Standalone, with a new pull zone.
2. Paste `docs/spikes/177-bunny-page/profile-page.ts` as the code. The dashboard's editor takes TypeScript, as
   `signup.ts` is uploaded. Publish.
3. Open `https://<the zone>.b-cdn.net/npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6` and view
   the page source.

What it tells:

| The page shows | Means |
| --- | --- |
| "fiatjaf", and relays marked `answered` in the last comment | **Bunny works.** Take the times from the comment, and from `Server-Timing` |
| "Someone", and every relay `could not open: ReferenceError…` | No `WebSocket` client on Bunny. Either a WebSocket client over `node:tls` ([1](#1-relay-websockets)), tried the same way, or the VPS |
| "Someone", and relays `error` or `timed out` | Connections are refused or cut off. Try `node:tls`, else the VPS |

Then reload twice: the second answer should come from the pull zone's cache, which Bunny reports in a response header
(`CDN-Cache` as remembered, **unverified**). That settles [Caching](#caching). `/<npub>/photo?width=200` with Optimizer on settles [Photos](#photos).
Delete the script and its zone afterwards.

## The fallback: the VPS

Brian's second choice is a repository of its own, TypeScript and React, on a Hetzner VPS (decision 9 in #155).

- The proof's `handle(req: Request): Promise<Response>` uses only web APIs, so `Deno.serve(handle)` or Node with a
  small adapter runs it. React would render the HTML on the server; nothing on the page needs it in the browser.
- **It runs on a server of ours.** That is no "persistent server" in the sense of decision 2 as long as it stores
  nothing, but someone updates and watches it. It could share the relay's machine and Caddy
  (`relay/README.md:7-17`), or take its own at about €5.49 a month (#155, Hosting).
- Caddy serves the well-known files from disk, and its log can be off as the relay's is.

## Recommendation

**Bunny, as a standalone script in the website repository, once [the test on Bunny](#the-test-on-bunny) passes.**

- It is Brian's first choice (decision 9), it adds no server, and it is the pattern the website already uses for
  sign-up.
- Every limit that matters is far from what the page needs, and the cost is the $0.22 minimum.
- The one open point, an outbound WebSocket, has a documented way around it (`node:tls`) before the VPS is needed.
- **If the test fails both ways, take the VPS**, with the same handler.

**Changes to the plan's tasks** (#155, Follow-up tasks):

- Task 2 starts with the test on Bunny, then a pull zone with `on.peoples.chat`, its access log off, and a
  `profile-page-deploy` script in the website repository.
- Task 3 adds signature checks (a dependency, `@noble/curves` suggested) and decides the photo's resizing.
- Task 14 sets `APPLE_TEAM_ID`; task 3 sets `ANDROID_CERT_SHA256`.

## Known limitations of this spike

- **Not run on Bunny.** Everything about Bunny's runtime comes from its documentation and SDK source, not a run.
- Timings are from one machine in Denmark, five runs, two well-known profiles.
- The proof doesn't verify signatures, and was not reviewed for production use.
- Quotes from bunny.net came through a summarising tool; check the wording before reusing them.

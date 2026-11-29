// Proof for spike #177: the profile page on on.peoples.chat as one standalone Bunny edge script.
// Not production code, and not yet deployed: the spike had no Bunny account (see
// docs/spikes/177-bunny-page.md, "The test on Bunny"). It belongs in the website repository (ops/edge/) once
// task 3 of docs/spikes/155-invite-links.md builds the real page.
//
// GET /npub1…, /nprofile1…   asks relays for the kind-0 profile and answers HTML with Open Graph tags
// GET /npub1…/photo          the profile photo, fetched by the script so visitors never contact its host
// GET /.well-known/…         the files that let the apps claim on.peoples.chat links
//
// It stores nothing. Profiles are kept in memory for some minutes, which lasts only as long as
// Bunny keeps the isolate; the pull zone's cache (Cache-Control below) does the real caching.
// It uses only web-standard APIs (fetch, WebSocket, Response), so `serve.mjs` beside it runs the
// same handler under Node for a local try.

/** Where profiles are looked for: the project's relay and White Noise's, as `core/src/messaging.rs`. */
const RELAYS = [
  "wss://relay.peoples.chat",
  "wss://relay.us.whitenoise.chat",
  "wss://relay.eu.whitenoise.chat",
  "wss://nos.lol",
  "wss://relay.primal.net",
];
/** The longest a page waits for relays. Crawlers give up after a few seconds. */
const RELAY_TIMEOUT_MS = 2500;
/** After the first relay has answered with a profile, how long the others get to send a newer one. */
const GRACE_MS = 300;
const PROFILE_TTL_MS = 5 * 60_000;
const PHOTO_MAX_BYTES = 2_000_000;
const HOST = "https://on.peoples.chat";

export type Profile = { name?: string; display_name?: string; about?: string; picture?: string };
type Kind0 = { id: string; pubkey: string; created_at: number; kind: number; content: string; sig: string };
export type Lookup = { event?: Kind0; relays: { url: string; ms: number; outcome: string }[]; ms: number };

const cache = new Map<string, { at: number; lookup: Lookup }>();

export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (req.method !== "GET" && req.method !== "HEAD") return text(405, "Only GET.");
  if (url.pathname === "/.well-known/assetlinks.json") return wellKnown(assetLinks());
  if (url.pathname === "/.well-known/apple-app-site-association") return wellKnown(appleAssociation());

  const match = url.pathname.match(/^\/((?:npub1|nprofile1)[02-9ac-hj-np-z]+)(\/photo)?$/);
  if (!match) return text(404, "Nothing here.");
  const decoded = decodeKey(match[1]);
  if (!decoded) return text(404, "That is not a valid key.");

  const lookup = await lookUp(decoded.pubkey, [...new Set([...RELAYS, ...decoded.relays.slice(0, 3)])]);
  const profile = parseProfile(lookup.event);
  if (match[2]) return photo(profile.picture);
  return page(match[1], profile, lookup);
}

/** The newest kind-0 event for `pubkey` from `relays`, with how long each relay took. */
export async function lookUp(pubkey: string, relays: string[]): Promise<Lookup> {
  const hit = cache.get(pubkey);
  if (hit && Date.now() - hit.at < PROFILE_TTL_MS) return hit.lookup;

  const started = Date.now();
  const result: Lookup = { relays: [], ms: 0 };
  await new Promise<void>((done) => {
    let open = relays.length;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const sockets: WebSocket[] = [];
    const finish = () => {
      clearTimeout(deadline);
      clearTimeout(grace);
      for (const socket of sockets) try { socket.close(); } catch { /* already closed */ }
      done();
    };
    const deadline = setTimeout(finish, RELAY_TIMEOUT_MS);
    const settle = (url: string, outcome: string) => {
      if (result.relays.some((r) => r.url === url)) return;
      result.relays.push({ url, ms: Date.now() - started, outcome });
      if (--open === 0) finish();
      else if (result.event && !grace) grace = setTimeout(finish, GRACE_MS);
    };
    for (const url of relays) {
      let socket: WebSocket;
      try { socket = new WebSocket(url); } catch (error) { settle(url, `could not open: ${error}`); continue; }
      sockets.push(socket);
      const sub = "p" + Math.random().toString(36).slice(2, 10);
      socket.onopen = () => socket.send(JSON.stringify(["REQ", sub, { kinds: [0], authors: [pubkey], limit: 1 }]));
      socket.onerror = () => settle(url, "error");
      socket.onclose = () => settle(url, "closed");
      socket.onmessage = (message) => {
        let frame: unknown;
        try { frame = JSON.parse(String(message.data)); } catch { return; }
        if (!Array.isArray(frame) || frame[1] !== sub) return;
        if (frame[0] === "EVENT") {
          const event = frame[2] as Kind0;
          // A real page also checks the event's id and Schnorr signature (task 3): a relay can
          // otherwise hand out a made-up profile for any key.
          if (event?.kind === 0 && event.pubkey === pubkey && (!result.event || event.created_at > result.event.created_at)) {
            result.event = event;
          }
        } else if (frame[0] === "EOSE" || frame[0] === "CLOSED") {
          settle(url, frame[0] === "EOSE" ? "answered" : "refused");
        }
      };
    }
    if (open === 0) finish();
  });
  for (const url of relays) if (!result.relays.some((r) => r.url === url)) result.relays.push({ url, ms: Date.now() - started, outcome: "timed out" });
  result.ms = Date.now() - started;
  cache.set(pubkey, { at: Date.now(), lookup: result });
  return result;
}

function parseProfile(event?: Kind0): Profile {
  if (!event) return {};
  try {
    const raw = JSON.parse(event.content);
    const field = (key: string, max: number) => (typeof raw?.[key] === "string" ? raw[key].slice(0, max) : undefined);
    return { name: field("name", 100), display_name: field("display_name", 100), about: field("about", 600), picture: field("picture", 2000) };
  } catch {
    return {};
  }
}

function page(key: string, profile: Profile, lookup: Lookup): Response {
  const npub = key.startsWith("npub1") ? key : encodeNpub(decodeKey(key)!.pubkey);
  const name = profile.display_name || profile.name || "Someone";
  const title = `${name} on peoples.chat`;
  const description = profile.about || "Message them on peoples.chat, the messenger that keeps working over radio.";
  const photoUrl = profile.picture ? `${HOST}/${npub}/photo` : undefined;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="robots" content="noindex">
<meta property="og:type" content="profile">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${HOST}/${npub}">
${photoUrl ? `<meta property="og:image" content="${photoUrl}">` : ""}
</head><body style="margin:0;padding:10vh 24px;font:18px/1.5 system-ui,sans-serif;text-align:center;background:#fdfdfb;color:#1e2a22">
${photoUrl ? `<img src="${photoUrl}" alt="" width="120" height="120" style="border-radius:50%;object-fit:cover">` : ""}
<h1>${esc(name)}</h1>
${profile.about ? `<p style="white-space:pre-line">${esc(profile.about)}</p>` : ""}
<p><code style="word-break:break-all">${npub}</code></p>
<p><a href="peopleschat://${npub}">Open in peoples.chat</a> · <a href="marmot://profile/${npub}">Open in White Noise</a> · <a href="https://peoples.chat/">Get peoples.chat</a></p>
<!-- relays: ${lookup.ms} ms, ${lookup.relays.map((r) => `${r.url} ${r.outcome} ${r.ms} ms`).join("; ")} -->
</body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Robots-Tag": "noindex",
      // A missing profile is cached briefly, so that a new account's page appears soon.
      "Cache-Control": lookup.event ? "public, max-age=300" : "public, max-age=30",
      "Server-Timing": `relays;dur=${lookup.ms}`,
    },
  });
}

/** The photo, fetched from wherever the profile points. Bunny Optimizer on the pull zone can resize it (`?width=`). */
async function photo(picture?: string): Promise<Response> {
  if (!picture?.startsWith("https://")) return text(404, "No photo.");
  try {
    const got = await fetch(picture, { signal: AbortSignal.timeout(3000), redirect: "follow" });
    const type = got.headers.get("content-type") ?? "";
    if (!got.ok || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type.split(";")[0].trim())) return text(404, "No photo.");
    const body = new Uint8Array(await got.arrayBuffer());
    if (body.byteLength > PHOTO_MAX_BYTES) return text(404, "No photo.");
    return new Response(body, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400" } });
  } catch {
    return text(404, "No photo.");
  }
}

/** Android App Links: the package and its signing certificate's SHA-256, set as an environment variable. */
function assetLinks(): unknown | undefined {
  const fingerprint = env("ANDROID_CERT_SHA256");
  if (!fingerprint) return undefined;
  return [{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: "chat.peoples.client", sha256_cert_fingerprints: [fingerprint] },
  }];
}

/** iOS universal links: the team ID comes with the developer account (#61). */
function appleAssociation(): unknown | undefined {
  const team = env("APPLE_TEAM_ID");
  if (!team) return undefined;
  return { applinks: { details: [{ appIDs: [`${team}.chat.peoples.client`], components: [{ "/": "/npub1*" }, { "/": "/nprofile1*" }] }] } };
}

function wellKnown(body: unknown | undefined): Response {
  if (body === undefined) return text(404, "Not set up yet.");
  // Both must be served without a redirect, as JSON.
  return Response.json(body, { headers: { "Cache-Control": "public, max-age=3600" } });
}

function text(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=60" } });
}

function env(name: string): string | undefined {
  // Bunny exposes variables and secrets through process.env (ops/edge/signup.ts in the website repository).
  const process = (globalThis as { process?: { env: Record<string, string | undefined> } }).process;
  return process?.env[name] || undefined;
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// On Bunny: serve. `BunnySDK.net.http.serve` does exactly this on Bunny
// (edge-script-sdk libs/bunny-sdk/src/net/serve.ts); calling the global directly keeps this one
// file runnable under Node. The real page imports the SDK, as ops/edge/signup.ts does.
const bunny = (globalThis as { Bunny?: { v1: { serve(handler: (req: Request) => Promise<Response>): void } } }).Bunny;
if (bunny) bunny.v1.serve(handle);

// --- NIP-19: npub and nprofile, in bech32 (BIP-173) ---

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

function polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= gen[i];
  }
  return chk;
}

const expand = (hrp: string) => [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];

function convert(data: number[], from: number, to: number, pad: boolean): number[] | undefined {
  let acc = 0, bits = 0;
  const out: number[] = [];
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & ((1 << to) - 1)); }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & ((1 << to) - 1));
  else if (!pad && (bits >= from || ((acc << (to - bits)) & ((1 << to) - 1)))) return undefined;
  return out;
}

const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, "0")).join("");

/** The public key (hex) and relay hints in an npub or nprofile, or nothing when it is not valid. */
export function decodeKey(value: string): { pubkey: string; relays: string[] } | undefined {
  const at = value.lastIndexOf("1");
  const hrp = value.slice(0, at);
  const data = [...value.slice(at + 1)].map((c) => CHARSET.indexOf(c));
  if (data.some((d) => d < 0) || data.length < 6 || polymod([...expand(hrp), ...data]) !== 1) return undefined;
  const bytes = convert(data.slice(0, -6), 5, 8, false);
  if (!bytes) return undefined;
  if (hrp === "npub") return bytes.length === 32 ? { pubkey: hex(bytes), relays: [] } : undefined;
  if (hrp !== "nprofile") return undefined;
  let pubkey: string | undefined;
  const relays: string[] = [];
  for (let i = 0; i + 2 <= bytes.length;) {
    const [type, length] = [bytes[i], bytes[i + 1]];
    const field = bytes.slice(i + 2, i + 2 + length);
    if (field.length !== length) return undefined;
    if (type === 0 && length === 32) pubkey = hex(field);
    if (type === 1) {
      const relay = new TextDecoder().decode(new Uint8Array(field));
      if (/^wss:\/\/[a-z0-9.-]+(:\d+)?\/?$/i.test(relay)) relays.push(relay);
    }
    i += 2 + length;
  }
  return pubkey ? { pubkey, relays } : undefined;
}

export function encodeNpub(pubkey: string): string {
  const bytes = pubkey.match(/../g)!.map((h) => parseInt(h, 16));
  const data = convert(bytes, 8, 5, true)!;
  const values = [...expand("npub"), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map((i) => (mod >> (5 * (5 - i))) & 31);
  return "npub1" + [...data, ...checksum].map((d) => CHARSET[d]).join("");
}

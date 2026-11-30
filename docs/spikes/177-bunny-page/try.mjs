// Runs the proof's handler under Node (22.18 or later strips the types), outside Bunny:
//   node docs/spikes/177-bunny-page/try.mjs npub1… [npub1…]
// For each key: a cold lookup (no cache), then a warm one, then the photo. Prints the timings and
// the Open Graph tags of the page. Each run asks the public relays in profile-page.ts.
import { handle, decodeKey, encodeNpub } from "./profile-page.ts";

for (const key of process.argv.slice(2)) {
  const decoded = decodeKey(key);
  console.log(`\n${key}\n  hex ${decoded?.pubkey}, round trip ${decoded && encodeNpub(decoded.pubkey) === key}`);
  for (const run of ["cold", "warm"]) {
    const started = performance.now();
    const res = await handle(new Request(`https://on.peoples.chat/${key}`));
    const html = await res.text();
    const ms = Math.round(performance.now() - started);
    console.log(`  ${run}: ${res.status} in ${ms} ms, ${html.length} bytes, ${res.headers.get("cache-control")}`);
    if (run === "cold") {
      for (const tag of html.match(/<meta property="og:[^>]+>/g) ?? []) console.log(`    ${tag}`);
      console.log(`    ${html.match(/<!-- relays: (.*) -->/)?.[1]}`);
    }
  }
  const started = performance.now();
  const photo = await handle(new Request(`https://on.peoples.chat/${key}/photo`));
  const bytes = (await photo.arrayBuffer()).byteLength;
  console.log(`  photo: ${photo.status} ${photo.headers.get("content-type")} ${bytes} bytes in ${Math.round(performance.now() - started)} ms`);
}
const wellKnown = await handle(new Request("https://on.peoples.chat/.well-known/assetlinks.json"));
console.log(`\nassetlinks.json without ANDROID_CERT_SHA256: ${wellKnown.status}`);
process.env.ANDROID_CERT_SHA256 = "AA:BB";
const set = await handle(new Request("https://on.peoples.chat/.well-known/assetlinks.json"));
console.log(`assetlinks.json with it: ${set.status} ${set.headers.get("content-type")} ${await set.text()}`);

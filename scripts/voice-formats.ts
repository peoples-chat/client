// SPDX-License-Identifier: AGPL-3.0-only
// Measures voice message formats in a browser engine (#420, docs/voice-formats.md).
//
//   node scripts/voice-formats.ts record <chrome|chromium|webkit> [out-dir]
//     Records two seconds as src/features/voice/microphone.ts does, once for each type the app asks for and once with
//     none, and says what each recording really holds. The recordings are kept in out-dir (default evidence/420/).
//   node scripts/voice-formats.ts play <chrome|chromium|webkit> <file>...
//     Says whether the engine decodes each file (`decodeAudioData`) and plays it in an <audio> element. WebKit on a Mac
//     decodes with Apple's frameworks, which is what White Noise's iOS and Mac apps play voice messages with.
//
// The sound is a tone from WebAudio, not a microphone: headless Chrome's fake microphone never answers on a Mac, and the
// encoder MediaRecorder uses does not depend on where the sound comes from.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, webkit } from "playwright";
import { audioFormatOf, describeAudioFormat, isAacInMp4, preferredTypes } from "../src/features/voice/format.ts";

const [mode = "record", engine = "chrome", ...rest] = process.argv.slice(2);

const browser =
  engine === "webkit"
    ? await webkit.launch()
    : await chromium.launch({ channel: engine === "chrome" ? "chrome" : undefined, args: ["--autoplay-policy=no-user-gesture-required"] });
const version = browser.version();
setTimeout(() => {
  console.error("gave up after three minutes");
  process.exit(2);
}, 180_000).unref();
const page = await (await browser.newContext()).newPage();
// A secure page of its own, as the app's is.
await page.route("https://voice.measure/", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>voice</title>" }));
await page.goto("https://voice.measure/");
page.on("console", (message) => console.error(`page: ${message.text()}`));

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

if (mode === "play") {
  console.log(`${engine} ${version}\n`);
  console.log("| File | Holds | Decodes | Plays in <audio> |");
  console.log("| --- | --- | --- | --- |");
  for (const path of rest) {
    const bytes = new Uint8Array(readFileSync(path));
    const type = { mp4: "audio/mp4", webm: "audio/webm", matroska: "audio/webm", ogg: "audio/ogg", unknown: "" }[audioFormatOf(bytes).container];
    const result = await page.evaluate(
      async ({ data, type }) => {
        const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
        const context = new AudioContext();
        let decodes: string;
        try {
          const buffer = await context.decodeAudioData(bytes.buffer.slice(0));
          decodes = `yes, ${buffer.duration.toFixed(2)} s`;
        } catch (error) {
          decodes = `no (${(error as Error).name})`;
        }
        await context.close();
        const element = new Audio(URL.createObjectURL(new Blob([bytes], { type })));
        const plays = await new Promise<string>((resolve) => {
          const timer = setTimeout(() => resolve("no answer in 10 s"), 10_000);
          element.addEventListener("canplaythrough", () => {
            clearTimeout(timer);
            resolve(`yes, ${element.duration.toFixed(2)} s`);
          });
          element.addEventListener("error", () => {
            clearTimeout(timer);
            resolve(`no (error ${element.error?.code})`);
          });
          element.load();
        });
        return { decodes, plays };
      },
      { data: base64(bytes), type },
    );
    console.log(`| ${basename(path)} | ${describeAudioFormat(audioFormatOf(bytes))} | ${result.decodes} | ${result.plays} |`);
  }
  await browser.close();
  process.exit(0);
}

const out = rest[0] ?? "evidence/420";
mkdirSync(out, { recursive: true });

interface Take {
  asked: string;
  supported: boolean;
  said?: string;
  base64?: string;
  error?: string;
}

/** One take in a page of its own: a take that hangs the engine's page (WebKit's `audio/webm`) is given up on alone. */
async function take(asked: string): Promise<Take> {
  const page = await (await browser.newContext()).newPage();
  await page.route("https://voice.measure/", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>voice</title>" }));
  await page.goto("https://voice.measure/");
  const recording = page.evaluate(record, asked);
  const hung = new Promise<Take>((resolve) => setTimeout(() => resolve({ asked, supported: true, error: "the page hung" }), 20_000));
  const result = await Promise.race([recording, hung]);
  void page.close().catch(() => {});
  return result;
}

async function record(asked: string): Promise<Take> {
  const supported = asked === "" || MediaRecorder.isTypeSupported(asked);
  if (!supported) return { asked, supported };
  const once = async (mimeType: string) => {
    const audio = new AudioContext();
    await audio.resume();
    const tone = audio.createOscillator();
    tone.frequency.value = 440;
    const destination = audio.createMediaStreamDestination();
    tone.connect(destination);
    tone.start();
    const stream = destination.stream;
    try {
      const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64_000 });
      const chunks: Blob[] = [];
      recorder.addEventListener("dataavailable", (event) => event.data.size > 0 && chunks.push(event.data));
      const stopped = new Promise((resolve) => recorder.addEventListener("stop", resolve, { once: true }));
      recorder.start(250);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      recorder.stop();
      const late = new Promise((_, reject) => setTimeout(() => reject(new Error("never stopped")), 10_000));
      await Promise.race([stopped, late]);
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return { said: recorder.mimeType, base64: btoa(binary) };
    } finally {
      stream.getTracks().forEach((track) => track.stop());
      await audio.close();
    }
  };
  try {
    return { asked, supported, ...(await once(asked)) };
  } catch (error) {
    return { asked, supported, error: String(error) };
  }
}

const takes: Take[] = [];
for (const asked of [...preferredTypes, ""]) {
  console.error(`recording ${asked || "(default)"}`);
  takes.push(await take(asked));
}
await browser.close();

const chosen = preferredTypes.find((type) => takes.find((take) => take.asked === type)?.supported);
console.log(`${engine} ${version}: the app records with ${chosen ?? "the engine's default"}\n`);
console.log("| Asked for | Supported | MediaRecorder says | Really holds | AAC in MP4 |");
console.log("| --- | --- | --- | --- | --- |");
for (const take of takes) {
  const asked = take.asked || "(nothing: the default)";
  if (!take.supported || !take.base64) {
    console.log(`| \`${asked}\` | ${take.supported ? `yes, but ${take.error}` : "no"} | | | |`);
    continue;
  }
  const bytes = Buffer.from(take.base64, "base64");
  const format = audioFormatOf(bytes);
  const name = `${engine}-${(take.asked || "default").replace(/[^a-z0-9.]+/gi, "_")}.${format.container}`;
  writeFileSync(join(out, name), bytes);
  console.log(`| \`${asked}\` | yes | \`${take.said}\` | ${describeAudioFormat(format)} (${bytes.length} bytes, ${name}) | ${isAacInMp4(format) ? "yes" : "**no**"} |`);
}

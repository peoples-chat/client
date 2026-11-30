// #187: links on on.peoples.chat and the scheme peopleschat open the app. The configuration the
// shell is built from, the files the deep-link plugin generates from it, and the path from the
// plugin to the interface. The same path in the real app: e2e/issue-187-open-links.spec.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import config from "../src-tauri/tauri.conf.json";
import defaultCapability from "../src-tauri/capabilities/default.json";
import cargoToml from "../src-tauri/Cargo.toml?raw";
import androidManifest from "../src-tauri/gen/android/app/src/main/AndroidManifest.xml?raw";
import iosInfoPlist from "../src-tauri/gen/apple/peoples-chat_iOS/Info.plist?raw";
import { followOpenedLinks } from "./platform";

const NPUB = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
const TOKEN = "3f9a0c2e7b5d1a8c4e6f";
const WEB_LINK = `https://on.peoples.chat/${NPUB}`;

/** The shell: the links the plugin holds for the app's start, and the event for a running app. */
const shell = vi.hoisted(() => ({
  inApp: true,
  started: null as string[] | null,
  startFails: false,
  listener: null as ((event: { payload: string[] }) => void) | null,
  whileAsking: null as (() => void) | null,
  calls: [] as string[],
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => shell.inApp,
  invoke: async (command: string) => {
    shell.calls.push(command);
    shell.whileAsking?.();
    if (shell.startFails) throw new Error("not allowed");
    return shell.started;
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: (event: { payload: string[] }) => void) => {
    shell.calls.push(`listen ${event}`);
    shell.listener = handler;
    return () => {
      shell.listener = null;
    };
  },
}));

beforeEach(() => {
  Object.assign(shell, {
    inApp: true,
    started: null,
    startFails: false,
    listener: null,
    whileAsking: null,
    calls: [],
  });
});

async function follow() {
  const opened: string[] = [];
  const stop = await followOpenedLinks((link) => opened.push(link));
  return { opened, stop };
}

describe("issue 187: the deep-link configuration", () => {
  const { mobile, desktop } = config.plugins["deep-link"];

  it("has the links on on.peoples.chat next to the older links", () => {
    expect(mobile).toContainEqual({
      scheme: ["https"],
      host: "on.peoples.chat",
      pathPrefix: ["/npub1", "/nprofile1"],
      appLink: true,
    });
    expect(mobile).toContainEqual({ scheme: ["https"], host: "peoples.chat", pathPrefix: ["/i"], appLink: true });
  });

  it("has the scheme peopleschat on phones and desktop", () => {
    expect(mobile).toContainEqual({ scheme: ["peopleschat"], appLink: false });
    expect(desktop.schemes).toEqual(["peopleschat"]);
  });

  it("lets the interface read opened links on every platform", () => {
    expect(defaultCapability.permissions).toContain("deep-link:default");
    expect(defaultCapability).not.toHaveProperty("platforms");
    const everyPlatform = cargoToml.split("[target.")[0];
    expect(everyPlatform).toContain("tauri-plugin-deep-link");
  });

  it("is in Android's manifest, one filter per entry", () => {
    const generated = androidManifest.split("<!-- DEEP LINK PLUGIN. AUTO-GENERATED. DO NOT REMOVE. -->")[1];
    const filters = generated.split("</intent-filter>").slice(0, -1);
    const read = filters.map((filter) => ({
      verified: filter.includes('android:autoVerify="true"'),
      data: [...filter.matchAll(/<data android:(\w+)="([^"]+)" \/>/g)].map(([, key, value]) => `${key} ${value}`),
    }));
    expect(read).toEqual([
      { verified: true, data: ["scheme https", "host peoples.chat", "pathPrefix /i"] },
      {
        verified: true,
        data: ["scheme https", "host on.peoples.chat", "pathPrefix /npub1", "pathPrefix /nprofile1"],
      },
      { verified: false, data: ["scheme peopleschat"] },
    ]);
  });

  it("has the scheme in the iOS app's Info.plist", () => {
    expect(iosInfoPlist).toMatch(
      /<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>peopleschat<\/string>\s*<\/array>/,
    );
  });
});

describe("issue 187: from the shell to the interface", () => {
  it("passes on the link that started the app", async () => {
    shell.started = [WEB_LINK];
    const { opened } = await follow();
    expect(opened).toEqual([WEB_LINK]);
  });

  it("passes on links opened while the app runs, until it stops following", async () => {
    const { opened, stop } = await follow();
    expect(opened).toEqual([]);

    shell.listener?.({ payload: [WEB_LINK] });
    shell.listener?.({ payload: [`peopleschat://${NPUB}`] });
    expect(opened).toEqual([WEB_LINK, WEB_LINK]);

    stop();
    expect(shell.listener).toBeNull();
  });

  it("listens before it asks, so a link that arrives in between opens once", async () => {
    shell.started = [WEB_LINK];
    shell.whileAsking = () => shell.listener?.({ payload: [WEB_LINK] });
    const { opened } = await follow();
    expect(shell.calls).toEqual(["listen deep-link://new-url", "plugin:deep-link|get_current"]);
    expect(opened).toEqual([WEB_LINK]);
  });

  it("follows links even if the starting link can't be read", async () => {
    shell.startFails = true;
    const { opened } = await follow();
    shell.listener?.({ payload: [WEB_LINK] });
    expect(opened).toEqual([WEB_LINK]);
  });

  it.each([
    [`https://on.peoples.chat/${NPUB}#${TOKEN}`, `https://on.peoples.chat/${NPUB}#${TOKEN}`],
    ["https://on.peoples.chat/nprofile1abc", "https://on.peoples.chat/nprofile1abc"],
    [`https://peoples.chat/i#nprofile1abc/${TOKEN}`, `https://peoples.chat/i#nprofile1abc/${TOKEN}`],
    [`peopleschat://${NPUB}`, WEB_LINK],
    [`peopleschat://${NPUB}#${TOKEN}`, `${WEB_LINK}#${TOKEN}`],
    [`PEOPLESCHAT://${NPUB}`, WEB_LINK],
    [`peopleschat:///${NPUB}`, WEB_LINK],
  ])("opens %s as %s, from a closed and a running app", async (url, link) => {
    shell.started = [url];
    const { opened } = await follow();
    shell.listener?.({ payload: [url] });
    expect(opened).toEqual([link, link]);
  });

  it("only opens the app for the scheme alone", async () => {
    shell.started = ["peopleschat://"];
    const { opened } = await follow();
    expect(opened).toEqual([]);
  });

  it("follows nothing in the browser preview", async () => {
    shell.inApp = false;
    await follow();
    expect(shell.calls).toEqual([]);
  });
});

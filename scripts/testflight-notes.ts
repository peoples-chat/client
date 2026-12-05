// SPDX-License-Identifier: AGPL-3.0-only
// Sets the TestFlight "What to Test" text of the build just uploaded, from RELEASE_NOTES.txt. The environment has
// APPLE_API_KEY_ID, APPLE_API_ISSUER and APPLE_API_KEY_PATH (the .p8 file). Follows the "Set TestFlight release notes"
// step of eddie.chat's build.yml (MIT, eddiechat/client); Node's crypto signs the token, so it installs nothing.
import { sign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { identifier as appIdentifier } from "./tauri-config.ts";
import { readVersion } from "./version.ts";

const api = "https://api.appstoreconnect.apple.com/v1";

/** The ES256 token App Store Connect asks for, valid for 20 minutes from `now` (seconds). */
export function token(privateKey: string, keyId: string, issuer: string, now: number): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${part({ alg: "ES256", kid: keyId, typ: "JWT" })}.${part({
    iss: issuer,
    iat: now,
    exp: now + 1200,
    aud: "appstoreconnect-v1",
  })}`;
  return `${body}.${sign("sha256", Buffer.from(body), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

export interface Options {
  identifier: string;
  version: string;
  notes: string;
  bearer: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  wait: () => Promise<void>;
}

/** False when the build has not appeared after 30 tries. */
export async function setNotes({ identifier, version, notes, bearer, fetch, wait }: Options): Promise<boolean> {
  async function call(method: string, path: string, body?: object) {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${method} ${path.split("?")[0]}: HTTP ${response.status}`);
    return ((await response.json()) as { data: { id: string; attributes?: { locale?: string } }[] }).data;
  }
  const query = (values: Record<string, string>) => `?${new URLSearchParams(values)}`;

  const [app] = await call("GET", `/apps${query({ "filter[bundleId]": identifier })}`);
  if (!app) throw new Error(`App Store Connect has no app ${identifier}`);
  for (let attempt = 1; attempt <= 30; attempt++) {
    const [build] = await call(
      "GET",
      `/builds${query({
        "filter[app]": app.id,
        "filter[preReleaseVersion.version]": version,
        "filter[preReleaseVersion.platform]": "IOS",
        sort: "-uploadedDate",
        limit: "1",
      })}`,
    );
    if (build) {
      const texts = await call("GET", `/builds/${build.id}/betaBuildLocalizations`);
      const text = texts.find(({ attributes }) => attributes?.locale === "en-US") ?? texts[0];
      const type = "betaBuildLocalizations";
      if (text) {
        await call("PATCH", `/betaBuildLocalizations/${text.id}`, {
          data: { type, id: text.id, attributes: { whatsNew: notes } },
        });
      } else {
        await call("POST", "/betaBuildLocalizations", {
          data: {
            type,
            attributes: { locale: "en-US", whatsNew: notes },
            relationships: { build: { data: { type: "builds", id: build.id } } },
          },
        });
      }
      return true;
    }
    if (attempt < 30) await wait();
  }
  return false;
}

if (process.argv[1]?.endsWith("testflight-notes.ts")) {
  const root = join(import.meta.dirname, "..");
  const notes = join(root, "RELEASE_NOTES.txt");
  if (!existsSync(notes)) {
    console.log("testflight-notes: no RELEASE_NOTES.txt, skipped");
    process.exit(0);
  }
  const { APPLE_API_KEY_ID, APPLE_API_ISSUER, APPLE_API_KEY_PATH } = process.env;
  if (!APPLE_API_KEY_ID || !APPLE_API_ISSUER || !APPLE_API_KEY_PATH) {
    console.error("testflight-notes: APPLE_API_KEY_ID, APPLE_API_ISSUER or APPLE_API_KEY_PATH is not set");
    process.exit(1);
  }
  const key = readFileSync(APPLE_API_KEY_PATH, "utf8");
  const set = await setNotes({
    identifier: appIdentifier(root, "ios"),
    version: readVersion(root),
    notes: readFileSync(notes, "utf8").trim(),
    bearer: token(key, APPLE_API_KEY_ID, APPLE_API_ISSUER, Math.floor(Date.now() / 1000)),
    fetch,
    wait: () => new Promise((resolve) => setTimeout(resolve, 10_000)),
  });
  console.log(set ? "testflight-notes: set" : "testflight-notes: the build has not appeared, skipped");
}

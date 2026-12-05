// SPDX-License-Identifier: AGPL-3.0-only
// One app's hub: serves the built front end to Chromium and the host page to the app's web view, and carries the calls
// between them. Plain HTTP and server-sent events on 127.0.0.1, a free port. See docs/e2e.md.
import { readFile } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { stripTypeScriptTypes } from "node:module";
import { extname, join, normalize, sep } from "node:path";
import type { FromClient, ToClient, ToHost } from "../bridge/protocol.ts";

const BRIDGE = join(import.meta.dirname, "../bridge");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};
/**
 * The host page names the hub: on iOS, Tauri's development proxy serves the page and would hold back the event stream
 * until it ends, so the page talks to the hub itself.
 */
const hostPage = (hub: string) => `<!doctype html><html><head><meta charset="utf-8"><title>e2e host</title>
<script>window.__e2eHub = ${JSON.stringify(hub.replace(/\/$/, ""))};</script>
<script type="module" src="/__e2e/host.ts"></script></head><body></body></html>`;
/** Before the front end's own module, which therefore runs after it. */
const CLIENT_SCRIPT = `<script type="module" src="/__e2e/client.ts"></script>`;
const KEEP_ALIVE_MS = 15_000;

export class Hub {
  readonly url: string;
  private host: ServerResponse | null = null;
  private readonly queue: ToHost[] = [];
  private readonly clients = new Set<ServerResponse>();
  private hostWaiters: (() => void)[] = [];
  private readonly timer: NodeJS.Timeout;

  private constructor(
    private readonly server: ReturnType<typeof createServer>,
    private readonly dist: string,
  ) {
    const { port } = server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${port}/`;
    this.timer = setInterval(() => {
      for (const stream of [this.host, ...this.clients]) stream?.write(": alive\n\n");
    }, KEEP_ALIVE_MS);
  }

  /** On a free port, serving the front end built into `dist`. */
  static async start(dist: string): Promise<Hub> {
    let hub: Hub | undefined;
    const server = createServer((request, response) => {
      hub?.serve(request, response).catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500);
        response.end(String(error));
      });
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    hub = new Hub(server, dist);
    return hub;
  }

  /** Resolves when the app's web view has opened the host page. */
  waitForHost(timeoutMs: number): Promise<void> {
    if (this.host) return Promise.resolve();
    return new Promise((ready, failed) => {
      const timer = setTimeout(() => failed(new Error(`the app's web view did not open ${this.url}`)), timeoutMs);
      this.hostWaiters.push(() => {
        clearTimeout(timer);
        ready();
      });
    });
  }

  async close() {
    clearInterval(this.timer);
    for (const stream of [this.host, ...this.clients]) stream?.end();
    this.server.closeAllConnections();
    await new Promise((closed) => this.server.close(closed));
  }

  private async serve(request: IncomingMessage, response: ServerResponse) {
    const path = decodeURIComponent(new URL(request.url ?? "/", this.url).pathname);
    if (request.method === "POST" && path === "/__e2e/from-client") {
      this.fromClient(JSON.parse(await body(request)) as FromClient);
      response.writeHead(204).end();
    } else if (request.method === "POST" && path === "/__e2e/from-host") {
      this.toClients(JSON.parse(await body(request)) as ToClient);
      response.writeHead(204).end();
    } else if (path === "/__e2e/to-host") {
      // The host page on iOS is not of the hub's origin (see hostPage).
      response.setHeader("access-control-allow-origin", "*");
      this.openHost(response);
    } else if (path === "/__e2e/to-client") {
      this.clients.add(stream(response));
      response.on("close", () => this.clients.delete(response));
    } else if (path === "/__e2e/host.html") {
      response.writeHead(200, { "content-type": TYPES[".html"] }).end(hostPage(this.url));
    } else if (path.startsWith("/__e2e/") && path.endsWith(".ts")) {
      const source = await readFile(join(BRIDGE, path.slice("/__e2e/".length).replace(/[^\w.-]/g, "")), "utf8");
      response.writeHead(200, { "content-type": TYPES[".js"] }).end(stripTypeScriptTypes(source));
    } else if (path.startsWith("/__e2e/")) {
      response.writeHead(404).end();
    } else {
      await this.file(path, response);
    }
  }

  private fromClient(message: FromClient) {
    if (message.t === "hello") {
      // A new front end: the host page starts again too, as the app's own page would, and Rust closes what the old
      // one had open. Calls wait for the new host page.
      this.queue.length = 0;
      this.host?.write(event({ t: "reload" }));
      this.host?.end();
      this.host = null;
      return;
    }
    if (this.host) this.host.write(event(message));
    else this.queue.push(message);
  }

  private openHost(response: ServerResponse) {
    this.host?.end();
    this.host = stream(response);
    response.on("close", () => {
      if (this.host === response) this.host = null;
    });
    for (const message of this.queue.splice(0)) response.write(event(message));
    for (const ready of this.hostWaiters.splice(0)) ready();
  }

  private toClients(message: ToClient) {
    for (const client of this.clients) client.write(event(message));
  }

  /** The built front end; any other path is the app (it has no routes in the address). */
  private async file(path: string, response: ServerResponse) {
    const file = normalize(join(this.dist, path));
    const inside = file.startsWith(this.dist + sep);
    const contents = inside ? await readFile(file).catch(() => null) : null;
    if (contents && extname(file) !== ".html") {
      response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(contents);
      return;
    }
    const index = await readFile(join(this.dist, "index.html"), "utf8");
    response
      .writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-store" })
      .end(index.replace("<head>", `<head>${CLIENT_SCRIPT}`));
  }
}

function stream(response: ServerResponse): ServerResponse {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  response.flushHeaders();
  return response;
}

function event(message: ToHost | ToClient): string {
  return `data: ${JSON.stringify(message)}\n\n`;
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

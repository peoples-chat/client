// SPDX-License-Identifier: AGPL-3.0-only
// The dev host as the back end, over a socket the test plays: what goes out and what the front end gets back. The dev
// host's own side is tested in Rust (core/crates/devhost/src/host/server/tests.rs).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostBackend, hostAddress } from "./host";

/** The dev host's end of the page's socket. */
class Socket extends EventTarget {
  static last: Socket | undefined;
  readonly sent: { id: number; command: string; args: Record<string, unknown> }[] = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    Socket.last = this;
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  open() {
    this.dispatchEvent(new Event("open"));
  }
  /** A frame from the dev host. */
  say(frame: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}

const address = { origin: "http://127.0.0.1:4100", world: "a-world-of-the-test", scenario: "new", options: { phone: "android" } };
let made: ReturnType<typeof vi.fn<typeof fetch>>;

/** The back end over a world that was made and a socket that is open. */
async function connected() {
  const backend = createHostBackend(address);
  await vi.waitFor(() => expect(Socket.last).toBeDefined());
  const socket = Socket.last as Socket;
  socket.open();
  return { backend, socket };
}

/** The call the back end sent last, once it has. */
async function sent(socket: Socket, count: number) {
  await vi.waitFor(() => expect(socket.sent).toHaveLength(count));
  return socket.sent[count - 1] as Socket["sent"][number];
}

beforeEach(() => {
  Socket.last = undefined;
  made = vi.fn<typeof fetch>(async () => new Response("{}", { status: 201 }));
  vi.stubGlobal("fetch", made);
  vi.stubGlobal("WebSocket", Socket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe("which dev host a page uses", () => {
  it("is none unless the address or the build names a port", () => {
    expect(hostAddress("", undefined)).toBeNull();
    expect(hostAddress("?phone", "")).toBeNull();
    expect(hostAddress("?host=example.com", undefined)).toBeNull();
  });

  it("is the address's, before the build's, with the world and the scenario the address names", () => {
    expect(hostAddress("?host=4100&world=made-by-a-fixture&scenario=default", "4200")).toEqual({
      host: { origin: "http://127.0.0.1:4100", world: "made-by-a-fixture", scenario: "default", options: {} },
      search: null,
    });
    expect(hostAddress("", "4200")?.host).toMatchObject({ origin: "http://127.0.0.1:4200", scenario: "new" });
  });

  it("chooses a world when the address names none, and says what the address is with it", () => {
    const first = hostAddress("?host=4100&phone", undefined);
    expect(first?.host.world).toMatch(/^[0-9a-f-]{36}$/);
    expect(first?.search).toBe(`?host=4100&phone=&world=${first?.host.world}`);
    // Loading that address again is the same world's page, and nothing more is to be put in the address.
    expect(hostAddress(first?.search ?? "", undefined)).toEqual({ host: first?.host, search: null });
    // Another tab is another world.
    expect(hostAddress("?host=4100&phone", undefined)?.host.world).not.toBe(first?.host.world);
    expect(hostAddress("", "4200", () => "chosen")).toEqual({
      host: { origin: "http://127.0.0.1:4200", world: "chosen", scenario: "new", options: {} },
      search: "?world=chosen",
    });
  });
});

describe("what a page's world is made with", () => {
  it("is every other parameter of its address, as it is: the dev host reads them", () => {
    const options = (search: string) => hostAddress(search, "4200", () => "chosen")?.host.options;
    expect(options("")).toEqual({});
    expect(options("?phone")).toEqual({ phone: "" });
    expect(options("?host=4100&world=a-world&scenario=new&phone=android&notifications=denied")).toEqual({
      phone: "android",
      notifications: "denied",
    });
    // Loaded again with the world the page chose in its address, it asks for the same.
    const first = hostAddress("?computer=linux", "4200", () => "chosen");
    expect(first?.search).toBe("?computer=linux&world=chosen");
    expect(hostAddress(first?.search ?? "", "4200")?.host.options).toEqual({ computer: "linux" });
  });

  it("is not what a test holds, refuses and fails in the page: the dev host is not sent those", () => {
    const found = hostAddress("?host=4100&world=a-world&phone&hold=appInfo&hold=runtimeState&refuse=appInfo&fail=signOut:StorageBusy", undefined);
    expect(found?.host.options).toEqual({ phone: "" });
    // The address keeps them: the page reads them itself (testing/intercept.ts).
    expect(hostAddress("?hold=appInfo", "4200", () => "chosen")?.search).toBe("?hold=appInfo&world=chosen");
  });
});

describe("the dev host as the back end", () => {
  it("makes its world, then opens the world's socket", async () => {
    const { socket } = await connected();
    expect(made).toHaveBeenCalledWith("http://127.0.0.1:4100/worlds/a-world-of-the-test", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "new", options: { phone: "android" } }),
    });
    expect(socket.url).toBe("ws://127.0.0.1:4100/worlds/a-world-of-the-test");
  });

  it("says who else is in the world, for whoever tries the app by hand", async () => {
    const said = vi.spyOn(console, "info").mockImplementation(() => {});
    const people = [
      { name: "Ana", npub: "npub1ana" },
      { name: "Ben", npub: null },
    ];
    made.mockResolvedValueOnce(new Response(JSON.stringify({ id: "a-world-of-the-test", people }), { status: 200 }));
    await connected();
    // Ben has no account yet: there is nothing to find him by.
    expect(said.mock.calls).toEqual([["In this world: Ana, npub1ana"]]);
    said.mockRestore();
  });

  it("sends a command by the name and arguments the app's bindings give it, and answers as they do", async () => {
    const { backend, socket } = await connected();
    const asked = backend.commands.activateAccountScope("mia");
    const call = await sent(socket, 1);
    expect(call).toMatchObject({ command: "activate_account_scope", args: { accountRef: "mia" } });
    socket.say({ id: call.id, ok: { scopeId: "7" } });
    expect(await asked).toEqual({ status: "ok", data: { scopeId: "7" } });

    // The command's own refusal is an answer; anything else is thrown, as in the app.
    const refused = backend.commands.activateAccountScope("nobody");
    socket.say({ id: (await sent(socket, 2)).id, error: { code: "accountNotFound" } });
    expect(await refused).toEqual({ status: "error", error: { code: "accountNotFound" } });
    const unknown = backend.commands.activateAccountScope("mia");
    socket.say({ id: (await sent(socket, 3)).id, error: "invalid args for command" });
    await expect(unknown).rejects.toThrow("The back end refused the call.");
  });

  it("waits for the socket with a call made before it is open", async () => {
    const backend = createHostBackend(address);
    const asked = backend.commands.listAccounts();
    await vi.waitFor(() => expect(Socket.last).toBeDefined());
    const socket = Socket.last as Socket;
    expect(socket.sent).toEqual([]);
    socket.open();
    socket.say({ id: (await sent(socket, 1)).id, ok: { accounts: [] } });
    expect(await asked).toEqual({ status: "ok", data: { accounts: [] } });
  });

  it("gives an event to who listens for its name, until they stop", async () => {
    const { backend, socket } = await connected();
    const heard: unknown[] = [];
    const stop = await backend.listen("appFocusChanged", (payload) => heard.push(payload));
    socket.say({ event: "appFocusChanged", payload: { focused: true } });
    socket.say({ event: "linkOpened", payload: { link: "x" } });
    expect(heard).toEqual([{ focused: true }]);
    stop();
    socket.say({ event: "appFocusChanged", payload: { focused: false } });
    expect(heard).toHaveLength(1);
  });

  it("names a subscription's channel in its call and gives the channel's messages to its handler", async () => {
    const { backend, socket } = await connected();
    const first: unknown[] = [];
    const second: unknown[] = [];
    const channel = backend.channel((message) => first.push(message));
    const other = backend.channel((message) => second.push(message));
    expect(other).not.toBe(channel);
    void backend.commands.openAccountAttention(channel);
    expect((await sent(socket, 1)).args).toEqual({ channel });
    socket.say({ channel, message: { type: "update", subId: "1" } });
    socket.say({ channel: "nobody's", message: {} });
    expect(first).toEqual([{ type: "update", subId: "1" }]);
    expect(second).toEqual([]);
  });

  it("finds a picture where the world serves the app's scheme of it, the path written as Tauri writes it", async () => {
    const { backend } = await connected();
    const world = "http://127.0.0.1:4100/worlds/a-world-of-the-test";
    expect(backend.avatarUrl("7/picture/a b")).toBe(`${world}/avatar/7%2Fpicture%2Fa%20b`);
    expect(backend.stickerUrl("7", "abc")).toBe(`${world}/sticker/7%2Fabc`);
    const target = { messageIdHex: "aa", sourceMessageIdHex: "bb", attachmentIndex: 0 };
    expect(backend.attachmentUrl("7", "cc", target, "ref", "image/png")).toBe(
      `${world}/attachment/7%2Fcc%2Faa%2Fbb%2F0%2Fref%2Fimage%2Fpng`,
    );
  });

  it("fails the calls that wait when the dev host goes, and every call when it made no world", async () => {
    const { backend, socket } = await connected();
    const waiting = backend.commands.listAccounts();
    await sent(socket, 1);
    socket.dispatchEvent(new Event("close"));
    await expect(waiting).rejects.toThrow("The dev host closed the connection");

    made.mockResolvedValueOnce(new Response('{"error":"there is no scenario \\"atlantis\\""}', { status: 422 }));
    const without = createHostBackend({ ...address, scenario: "atlantis" });
    await expect(without.commands.listAccounts()).rejects.toThrow("The dev host made no world");
  });
});

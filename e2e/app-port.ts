// The port of the WebDriver server inside the e2e app (#194).
//
// @wdio/tauri-service uses 4445 unless told otherwise, for every run on the Mac. An app that can't
// have its port only logs that and runs on without a server, and the service takes whichever server
// answers on the port: the app of another run, or one left over from a run that was killed. The
// specs then drive someone else's app, and lose it when its own run ends. So every run takes a free
// port, and checks that the app behind it is its own.
import { execFileSync } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";

/** A port that the system says is free. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

/** What a command prints, or nothing when it fails: lsof and ps fail when they find nothing. */
function output(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
    return "";
  }
}

/** The process that listens on a port, and the process that started it. */
export function listener(port: number): { pid: number; parent: number } | null {
  const pid = output("lsof", ["-nP", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]).split("\n")[0];
  if (!pid) return null;
  const parent = output("ps", ["-o", "ppid=", "-p", pid]);
  return parent ? { pid: Number(pid), parent: Number(parent) } : null;
}

/**
 * Why the server on `port` is not the app that `launcher` started, or `null` when it is. With no
 * server there is nothing to mistake for the app: the service reports that itself.
 */
export function notOurApp(port: number, launcher: number): string | null {
  const found = listener(port);
  if (!found || found.parent === launcher) return null;
  return `port ${port} belongs to process ${found.pid}, which this run (${launcher}) didn't start: its app is not the one to test`;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Between the screens and any back end, for a test: which commands were called, and a command that waits, is refused,
// fails or answers what the test gives, before the call leaves the page. It knows no area and has no rule of its own:
// a call it lets through is answered by the back end it is over. A browser test reaches it as `window.host`, over the
// dev host (create.ts). See docs/core-split/dev-host.md, "Controls".
import { type Backend, type CommandError, type CommandName, type Commands, errorCodes, type FallibleCommandName } from "../backend";
import { type Gate, openGate } from "./gate";

type Call = (...args: unknown[]) => Promise<unknown>;

/** What a command answers, or what to make of a call: the back end's own command first, then the call's arguments. */
export type Answer<Name extends CommandName> =
  | Awaited<ReturnType<Commands[Name]>>
  | ((command: Commands[Name], ...args: Parameters<Commands[Name]>) => ReturnType<Commands[Name]> | Awaited<ReturnType<Commands[Name]>>);

export interface Intercept {
  /** The arguments of every call of a command, in order, also of those that wait, fail or are refused. */
  calls<Name extends CommandName>(name: Name): Parameters<Commands[Name]>[];
  /** What the calls of a command that came back answered, in the order they came back; not those that threw. */
  answers<Name extends CommandName>(name: Name): Awaited<ReturnType<Commands[Name]>>[];
  /** Makes the calls of a command wait until `release()`. What they answer is decided after that. */
  hold(name: CommandName): Gate;
  /** The gate the calls of a command wait at, as `hold` or the page's address made it: a test can release it. */
  gate(name: CommandName): Gate | undefined;
  /** Makes the next calls of a command answer with this error. Several are answered in order. */
  fail(name: FallibleCommandName, error: CommandError, times?: number): void;
  /** Makes the next calls of a command throw, as when Tauri refuses a call. */
  refuse(name: CommandName, times?: number): void;
  /**
   * Makes the next calls of a command answer this, or what the function makes of the call: it gets the back end's own
   * command, to ask it something else, and the call's arguments.
   */
  answer<Name extends CommandName>(name: Name, answer: Answer<Name>, times?: number): void;
}

/** `backend` with its commands intercepted. Everything else of it is as it was. */
export function intercepted<Over extends Backend>(backend: Over): Over & Intercept {
  const calls = new Map<string, unknown[][]>();
  const answers = new Map<string, unknown[]>();
  const gates = new Map<string, Gate>();
  const waiting = new Map<string, { answer: (command: Call, args: unknown[]) => unknown; times: number }[]>();

  function known(name: string) {
    if (!Object.hasOwn(backend.commands, name)) throw new Error(`There is no command ${name}`);
  }
  function next(name: string, times: number, answer: (command: Call, args: unknown[]) => unknown) {
    known(name);
    waiting.set(name, [...(waiting.get(name) ?? []), { answer, times }]);
  }

  const commands = Object.fromEntries(
    Object.entries(backend.commands).map(([name, command]) => [
      name,
      async (...args: unknown[]) => {
        calls.set(name, [...(calls.get(name) ?? []), args]);
        await gates.get(name)?.pass();
        const queue = waiting.get(name) ?? [];
        const first = queue[0];
        const answered = async () => {
          if (!first) return (command as Call)(...args);
          first.times -= 1;
          if (first.times <= 0) queue.shift();
          return first.answer(command as Call, args);
        };
        const answer = await answered();
        answers.set(name, [...(answers.get(name) ?? []), answer]);
        return answer;
      },
    ]),
  ) as unknown as Commands;

  return {
    ...backend,
    commands,
    calls: <Name extends CommandName>(name: Name) => [...(calls.get(name) ?? [])] as Parameters<Commands[Name]>[],
    answers: <Name extends CommandName>(name: Name) => [...(answers.get(name) ?? [])] as Awaited<ReturnType<Commands[Name]>>[],
    hold(name) {
      known(name);
      const gate = openGate();
      gates.set(name, gate);
      return gate;
    },
    gate: (name) => gates.get(name),
    fail: (name, error, times = 1) => next(name, times, () => ({ status: "error", error })),
    refuse: (name, times = 1) =>
      next(name, times, () => {
        throw new Error("The back end refused the call.");
      }),
    answer: (name, answer, times = 1) =>
      next(name, times, (command, args) =>
        typeof answer === "function" ? (answer as (command: Call, ...args: unknown[]) => unknown)(command, ...args) : answer,
      ),
  };
}

/** The parameters of a page's address that are the test's and not the world's: the dev host is not sent them. */
export const interceptParameters = ["hold", "refuse", "fail"];

/**
 * What a page's address asks, in the words the fake's address has (src/backend/fake/fromUrl.ts):
 *   /?hold=appInfo                         the command never answers: the screen loads
 *   /?refuse=appInfo                       the call throws
 *   /?fail=normalizeMemberRef:RuntimeBusy  the command answers with that error
 * Each can be repeated, and lasts until the page is opened without it.
 */
export function interceptFromAddress<Over extends Intercept>(intercept: Over, search: string): Over {
  const asked = new URLSearchParams(search);
  for (const name of asked.getAll("hold")) intercept.hold(name as CommandName);
  for (const name of asked.getAll("refuse")) intercept.refuse(name as CommandName, Number.POSITIVE_INFINITY);
  for (const item of asked.getAll("fail")) {
    const [name = "", code = ""] = item.split(":");
    if (!(errorCodes as readonly string[]).includes(code)) throw new Error(`There is no error ${code}`);
    // The code alone: what else an error carries is not shown.
    intercept.fail(name as FallibleCommandName, { code } as CommandError, Number.POSITIVE_INFINITY);
  }
  return intercept;
}

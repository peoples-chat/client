// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewChatFlowViewModel.swift (chooseConversation,
// openConversation, startNewConversation, retryStart), whitenoise-ios/whitenoise-ios/Recipients/DirectChatStarter.swift
// and whitenoise-mac/whitenoise-mac/Features/NewChat/DirectChatChooserViewModel.swift
// Starting a chat with one person, or going back to one there is.
import { useCallback, useEffect, useRef, useState } from "react";
import { answeredError, type Commands, type GroupsWithPerson } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { userFacingError } from "../../i18n";
import { defaultTimerSeconds } from "../chats/preferences";
import { createdDespite, skippedFailure, type StartFailure, startFailure } from "./startChat";
import type { Person } from "./usePeople";

export type ConversationChoice = GroupsWithPerson["conversations"][number];

/** What to do again: look for chats with the person, or start the direct chat or a separate one without looking. */
type Route = "lookup" | "direct" | "separate";

export type StartPrompt = StartFailure & { person: Person; route: Route };

export interface Chooser {
  person: Person;
  choices: ConversationChoice[];
}

/** The scope is another account's now: the user left what they asked for. */
export const wasLeft = (error: unknown) => (answeredError(error) as { code?: unknown } | null)?.code === "scopeClosed";

/** Neither when the account was switched meanwhile. */
interface Started {
  groupIdHex?: string;
  failure?: StartFailure;
}

async function start(commands: Commands, scopeId: string, person: Person, separate: boolean): Promise<Started> {
  try {
    if (!separate) {
      // MDK looks and creates in one step: trying again after an answer that was lost finds the same chat. Without a
      // time, a new one starts with the device's default timer (m-privacy).
      return { groupIdHex: await unwrap(commands.startDirectConversation(scopeId, person.memberRef, null)) };
    }
    // A separate chat is a new group, which starts with the device's default timer too.
    const options = { description: null, initialImage: null, disappearingMessageSecs: defaultTimerSeconds() };
    const { created, memberOutcomes } = await unwrap(
      commands.createGroup(scopeId, "", [person.memberRef], options),
    );
    return created ? { groupIdHex: created.groupIdHex } : { failure: skippedFailure(memberOutcomes, person.name) };
  } catch (error) {
    const groupIdHex = createdDespite(error);
    if (groupIdHex !== null) return { groupIdHex };
    if (wasLeft(error)) return {};
    return { failure: startFailure(error, person.name) };
  }
}

export function useDirectChat(scopeId: string, onOpen: (groupIdHex: string) => void) {
  const { commands } = useBackend();
  const [busyWith, setBusyWith] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<StartPrompt | null>(null);
  const [chooser, setChooser] = useState<Chooser | null>(null);
  /** At once: a second tap, on the same person or another, must not create a second chat. */
  const running = useRef(false);
  const current = useRef(true);
  const open = useRef(onOpen);
  useEffect(() => {
    open.current = onOpen;
  }, [onOpen]);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);

  const run = useCallback(
    async (person: Person, asked: Route) => {
      if (running.current) return;
      running.current = true;
      setBusyWith(person.accountIdHex);
      setPrompt(null);
      setChooser(null);
      const settle = async (): Promise<() => void> => {
        let route = asked;
        if (route === "lookup") {
          const { conversations } = await unwrap(commands.groupsWithPerson(scopeId, person.memberRef));
          if (conversations.length > 0) return () => setChooser({ person, choices: conversations });
          if (!current.current) return () => {};
          route = "direct";
        }
        const { groupIdHex, failure } = await start(commands, scopeId, person, route === "separate");
        return () => {
          if (groupIdHex !== undefined) open.current(groupIdHex);
          else if (failure) setPrompt({ ...failure, person, route });
        };
      };
      const failed = (error: unknown) => () => {
        if (!wasLeft(error)) setPrompt({ kind: "error", message: userFacingError(error), person, route: "lookup" });
      };
      const show = await settle().catch(failed);
      running.current = false;
      // The account was switched, or the screen is gone: the chat is in its account's list.
      if (!current.current) return;
      setBusyWith(null);
      show();
    },
    [commands, scopeId],
  );

  return {
    /** Whose chat is being started. */
    busyWith,
    prompt,
    chooser,
    choose: (person: Person) => void run(person, "lookup"),
    openChoice({ groupIdHex }: ConversationChoice) {
      setChooser(null);
      open.current(groupIdHex);
    },
    startNew: () => void (chooser && run(chooser.person, "separate")),
    cancelChooser: () => setChooser(null),
    retry: () => void (prompt && run(prompt.person, prompt.route)),
    dismissPrompt: () => setPrompt(null),
  };
}

export type DirectChat = ReturnType<typeof useDirectChat>;

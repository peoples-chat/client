// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/NewChatFlowViewModel.swift (createGroup)
import { type Commands, commandErrorOf } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { presentError, t, type UserFacingError } from "../../../i18n";
import type { ProfilePhoto } from "../../onboarding/service";
import { createdDespite } from "../../people/startChat";
import { wasLeft } from "../../people/useDirectChat";
import type { Person } from "../../people/usePeople";
import { needsAppUpdateMessage } from "../memberResolution";
import { leftOutMessage, leftOutNotice, normalizedDescription, normalizedName, notOnAppMessage } from "./rules";

export interface NewGroupDraft {
  members: Person[];
  name: string;
  description: string;
  retentionSeconds: number;
  photo: ProfilePhoto | null;
}

export const emptyDraft: NewGroupDraft = { members: [], name: "", description: "", retentionSeconds: 0, photo: null };

export type Creation =
  /** `notice`: who was left out of it. */
  | { type: "created"; groupIdHex: string; notice: { title: string; message: string } | null }
  | { type: "failed"; error: UserFacingError }
  /** The account was switched meanwhile. */
  | { type: "left" };

export async function createGroup(commands: Commands, scopeId: string, draft: NewGroupDraft): Promise<Creation> {
  const { members, photo } = draft;
  const knownName = (account: string) => {
    const id = account.trim().toLowerCase();
    return members.find(({ accountIdHex, npub }) => accountIdHex.toLowerCase() === id || npub === id)?.name ?? null;
  };
  const title = t("newGroup.create-failed");
  try {
    const { created, memberOutcomes } = await unwrap(
      commands.createGroup(
        scopeId,
        normalizedName(draft.name),
        members.map(({ memberRef }) => memberRef),
        {
          description: normalizedDescription(draft.description),
          // Nothing but the encrypted picture is published: no address, not even where it came from.
          initialImage: photo && { data: photo.data, mediaType: photo.mediaType, sourceUrl: null, dim: photo.dim, thumbhash: null },
          disappearingMessageSecs: draft.retentionSeconds,
        },
      ),
    );
    if (!created) return { type: "failed", error: { title, message: leftOutMessage(memberOutcomes, knownName) } };
    return { type: "created", groupIdHex: created.groupIdHex, notice: leftOutNotice(memberOutcomes, knownName) };
  } catch (error) {
    // Made, by this attempt or by an earlier one: to open, and never to make again.
    const groupIdHex = createdDespite(error);
    if (groupIdHex !== null) return { type: "created", groupIdHex, notice: null };
    if (wasLeft(error)) return { type: "left" };
    const known = commandErrorOf(error);
    if (known?.code === "MissingKeyPackage") {
      const name = knownName(known.account);
      const message = known.reason === "obsoleteOnly" ? needsAppUpdateMessage(name) : notOnAppMessage(name);
      return { type: "failed", error: { title, message } };
    }
    return { type: "failed", error: presentError(title, error) };
  }
}

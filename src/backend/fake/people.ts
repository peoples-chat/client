// SPDX-License-Identifier: AGPL-3.0-only
// The people the fake knows: their profiles, and who is in which chat.
import type { UserProfile } from "../backend";
import { fakePreviewPictureHost } from "./areas/link_previews";
import { seedChats } from "./chats";
import { fakePeople } from "./fixtures";

const names = ["Ava Lind", "Bo Marsh", "Cleo Hart", "Dani Roe", "Eli Stone"];

/** Everybody but the last has published a profile, and an address at `example.com` by their first name. */
export function seedProfiles(): Map<string, UserProfile> {
  return new Map(
    fakePeople.slice(0, -1).map(({ accountIdHex }, index) => {
      const name = names[index] ?? null;
      const first = name?.split(" ")[0]?.toLowerCase();
      return [
        accountIdHex,
        {
          name,
          displayName: name,
          about: null,
          picture: `https://pictures.example/${first}.png`,
          banner: null,
          nip05: `${first}@example.com`,
          lud16: null,
        },
      ];
    }),
  );
}

export interface FakeChatMembers {
  groupIdHex: string;
  name: string | null;
  title: string;
  at: number;
  archived: boolean;
  member: boolean;
  invited: boolean;
  memberIds: string[];
}

/** The chats an account has at first, the latest first. The people of a group are its first three others. */
export function chatMembers(accountIdHex: string): FakeChatMembers[] {
  const others = fakePeople.map((person) => person.accountIdHex).filter((id) => id !== accountIdHex);
  return seedChats(accountIdHex)
    .map(({ row, presentation }) => ({
      groupIdHex: row.groupIdHex,
      name: row.groupName === "" ? null : row.groupName,
      title: row.title,
      at: row.lastMessage?.timelineAt ?? row.updatedAt,
      archived: row.archived,
      member: row.selfMembership === "member",
      invited: row.pendingConfirmation,
      memberIds: [accountIdHex, ...(presentation.peerId ? [presentation.peerId] : others.slice(0, 3))],
    }))
    .sort((a, b) => b.at - a.at);
}

const colours = ["#7a6ff0", "#2f9e8f", "#d9822b", "#c2528b", "#4f8f3a"];

/** A drawn portrait, always the same for a path: no initials, so that it is told from a missing picture. */
export function fakeAvatarUrl(path: string): string {
  const preview = fakePreviewPicture(path);
  if (preview !== null) return preview;
  const sum = [...path].reduce((total, letter) => total + (letter.codePointAt(0) ?? 0), 0);
  const colour = colours[sum % colours.length];
  const drawing =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="${colour}"/>` +
    `<g fill="#fff" fill-opacity="0.85"><circle cx="20" cy="16" r="7"/><ellipse cx="20" cy="38" rx="13" ry="11"/></g></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(drawing)}`;
}

/** The picture of a link preview in the fake (areas/link_previews.ts): a landscape, or one that does not load. */
function fakePreviewPicture(path: string): string | null {
  const at = path.indexOf(`/picture/https://${fakePreviewPictureHost}/`);
  if (at < 0) return null;
  if (path.endsWith("/fail.jpg")) return "data:image/png;base64,AAAA";
  // A browser test holds this address: the picture never comes.
  if (path.endsWith("/slow.jpg")) return "/fake-pictures/slow.png";
  const drawing =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 124"><rect width="256" height="124" fill="#5b8fd6"/>` +
    `<circle cx="200" cy="34" r="16" fill="#f7d774"/><path d="M0 124 L70 52 L120 96 L170 60 L256 124 Z" fill="#2f6b4f"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(drawing)}`;
}

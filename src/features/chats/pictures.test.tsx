// SPDX-License-Identifier: AGPL-3.0-only
// Pictures where the app draws an avatar: the chat list, the header of an open chat, the own avatar, the rows of the
// profiles and of a group's members. And the mark for what is unread in the other profiles.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import { avatarStore } from "../../backend/avatars";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakeAccount, type FakeBackend, fakePeople } from "../../backend/fake";
import type { FakeChat } from "../../backend/fake/chats";
import { avatarSrc, profilePictureSrc } from "../../backend/people";
import { PersonAvatar } from "../people/PersonAvatar";
import { chatId, designChats, fakeAvatarAsset, withPictures } from "./fixtures";

const [me, other] = fakePeople;
if (!me || !other) throw new Error("the fake knows too few people");
const ownPicture = "https://pictures.example/emil.jpg";
const self: Account = {
  accountRef: me.accountIdHex,
  accountIdHex: me.accountIdHex,
  displayName: "Emil Dahl",
  pictureUrl: ownPicture,
  signedOut: false,
};

let backend: FakeBackend;

function show(chats: FakeChat[], { before, account = self }: { before?: (backend: FakeBackend) => void; account?: Account } = {}) {
  backend = createFakeBackend({}, { seedChats: () => chats });
  before?.(backend);
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App accounts={{ load: async () => [account] }} />
      </BackendProvider>
    </StrictMode>,
  );
}

const scope = async () => (await unwrap(backend.commands.activateAccountScope(me.accountIdHex))).scopeId;
const row = (number: number) => screen.findByTestId(`chat-${chatId(number)}`);
const picture = (within_: HTMLElement) => within(within_).queryByTestId("avatar-picture")?.getAttribute("src") ?? null;
const initials = (within_: HTMLElement) => within_.querySelector(".ui-avatar")?.textContent;

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});
afterEach(cleanup);

describe("pictures in the chat list", () => {
  it("are those MDK keeps for a person and for a group, over the initials and the group's icon", async () => {
    show(withPictures(designChats()));
    const scopeId = await scope();
    expect(picture(await row(1))).toBe(avatarSrc(backend, scopeId, fakeAvatarAsset(chatId(1))));
    expect(picture(await row(2))).toBe(avatarSrc(backend, scopeId, fakeAvatarAsset(chatId(2))));
    // The initials stay under the picture, for one that is slow or broken.
    expect(initials(await row(1))).toBe("AH");
  });

  it("are the one the profile names while MDK keeps none, fetched by Rust", async () => {
    show(withPictures(designChats()));
    const scopeId = await scope();
    const src = picture(await row(4));
    expect(src).toBe(profilePictureSrc(backend, scopeId, `https://pictures.example/${chatId(4)}.jpg`));
    expect(src).not.toContain("pictures.example/");
  });

  it("are asked for when a row is on screen whose picture is not fetched, and appear when it is", async () => {
    const asked = vi.fn();
    show(withPictures(designChats()), {
      before({ commands }) {
        const request = commands.requestAvatarAssets;
        commands.requestAvatarAssets = (scopeId, targets) => {
          asked(targets);
          return request(scopeId, targets);
        };
      },
    });
    await waitFor(async () => expect(picture(await row(5))).toMatch(/^data:image/));
    // Only the one that is neither fetched nor under way.
    expect(asked.mock.calls).toEqual([[[chatId(5)]]]);
  });

  it("fall back to initials without a picture, and when the picture cannot be read", async () => {
    show(withPictures(designChats()));
    expect(picture(await row(3))).toBeNull();
    expect(initials(await row(3))).toBe("KW");
    const first = await row(1);
    fireEvent.error(within(first).getByTestId("avatar-picture"));
    expect(picture(first)).toBeNull();
    expect(initials(first)).toBe("AH");
  });

  it("stay initials for chats without pictures, and nothing is asked for", async () => {
    const asked = vi.fn();
    show(designChats(), {
      before({ commands }) {
        commands.requestAvatarAssets = async (_scope, targets) => {
          asked(targets);
          return { status: "ok", data: [] };
        };
      },
    });
    for (const number of [1, 2, 4, 5]) {
      const shown = await row(number);
      // A group has no picture of its own; it may show its members' faces (#505), which are theirs.
      expect(within(shown).queryByTestId("chat-avatar-group-picture")).toBeNull();
      const own = within(shown).queryAllByTestId("avatar-picture").filter((image) => !image.closest(".ui-avatar-pair"));
      expect(own).toEqual([]);
    }
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("the picture in the header of an open chat", () => {
  it("is the chat's, as in the list", async () => {
    show(withPictures(designChats()));
    const scopeId = await scope();
    fireEvent.click(await row(1));
    const header = (await screen.findByTestId("open-details")) as HTMLElement;
    expect(picture(header)).toBe(avatarSrc(backend, scopeId, fakeAvatarAsset(chatId(1))));
    fireEvent.click(await row(4));
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).toBe("Jonas Kjær"));
    expect(picture(screen.getByTestId("open-details"))).toBe(
      profilePictureSrc(backend, scopeId, `https://pictures.example/${chatId(4)}.jpg`),
    );
  });

  it("follows a newer picture that the conversation's window brings", async () => {
    show(withPictures(designChats()));
    const scopeId = await scope();
    fireEvent.click(await row(2));
    await screen.findByTestId("chat-title");
    const newer = fakeAvatarAsset(chatId(2), { reference: "newer", contentRevision: "7" });
    // As the header of the window carries it.
    avatarStore(backend, scopeId).load([newer]);
    const main = screen.getByTestId("main");
    await waitFor(() => expect(picture(main)).toBe(avatarSrc(backend, scopeId, newer)));
    expect(picture(await row(2))).toBe(avatarSrc(backend, scopeId, newer));
  });

  it("is initials for a chat without one", async () => {
    show(withPictures(designChats()));
    fireEvent.click(await row(6));
    const header = (await screen.findByTestId("open-details")) as HTMLElement;
    expect(picture(header)).toBeNull();
    expect(initials(header)).toBe("SL");
  });
});

describe("the own avatar", () => {
  it("is the profile's picture, and initials without one", async () => {
    show(designChats());
    const scopeId = await scope();
    await waitFor(() =>
      expect(picture(screen.getByTestId("rail-profile"))).toBe(profilePictureSrc(backend, scopeId, ownPicture)),
    );
    cleanup();
    show(designChats(), { account: { ...self, pictureUrl: null } });
    await row(1);
    expect(picture(screen.getByTestId("rail-profile"))).toBeNull();
    expect(initials(screen.getByTestId("rail-profile"))).toBe("ED");
  });

  it("says what is unread in the other profiles, and nothing of the active one", async () => {
    show(designChats(), {
      before(fake) {
        fake.setAccountUnread(me.accountIdHex, 9);
        fake.setAccountUnread(other.accountIdHex, 3);
      },
    });
    const mark = await screen.findByTestId("rail-profile-unread");
    expect(mark.textContent).toBe("3");
    expect(screen.getByTestId("rail-profile").getAttribute("aria-label")).toBe(
      "Settings and profile. 3 unread messages in your other profiles",
    );
  });

  it("has no mark while the other profiles have nothing unread", async () => {
    show(designChats(), { before: (fake) => fake.setAccountUnread(me.accountIdHex, 9) });
    await row(1);
    expect(screen.queryByTestId("rail-profile-unread")).toBeNull();
    expect(screen.getByTestId("rail-profile").getAttribute("aria-label")).toBe("Settings and profile");
  });
});

describe("a person in a list", () => {
  it("who is oneself has the own profile's picture, and anybody else none until one is seen", async () => {
    const screens: Screens = {
      sections: {
        ...appScreens.sections,
        chats: {
          ...appScreens.sections.chats,
          ListActions: () => (
            <>
              <span data-testid="own-row">
                <PersonAvatar accountIdHex={me.accountIdHex.toUpperCase()} name="Emil Dahl" />
              </span>
              <span data-testid="other-row">
                <PersonAvatar accountIdHex={other.accountIdHex} name="Astrid Holm" />
              </span>
            </>
          ),
        },
      },
    };
    backend = createFakeBackend({}, { seedChats: () => designChats() });
    render(
      <BackendProvider backend={backend}>
        <App screens={screens} accounts={{ load: async () => [self] }} />
      </BackendProvider>,
    );
    const scopeId = await scope();
    await waitFor(() => expect(picture(screen.getByTestId("own-row"))).toBe(profilePictureSrc(backend, scopeId, ownPicture)));
    expect(picture(screen.getByTestId("other-row"))).toBeNull();
    expect(initials(screen.getByTestId("other-row"))).toBe("AH");
  });

  it("shown on its own, without an account, has initials", () => {
    render(<PersonAvatar accountIdHex={me.accountIdHex} name="Emil Dahl" />);
    expect(screen.queryByTestId("avatar-picture")).toBeNull();
    expect(document.querySelector(".ui-avatar")?.textContent).toBe("ED");
  });
});

describe("the rows of the profiles", () => {
  it("have each profile's picture, and initials for one without", async () => {
    const withPicture = "https://pictures.example/astrid.jpg";
    show(designChats(), {
      before(fake) {
        fake.setAccounts([
          { ...fakeAccount(me.accountIdHex, me.npub, "Emil Dahl"), pictureUrl: ownPicture },
          { ...fakeAccount(other.accountIdHex, other.npub, "Astrid Holm"), pictureUrl: withPicture },
          fakeAccount(fakePeople[2]?.accountIdHex ?? "", fakePeople[2]?.npub ?? "", "Jonas Kjær"),
        ]);
      },
    });
    const scopeId = await scope();
    fireEvent.click(await screen.findByTestId("rail-profile"));
    await waitFor(() =>
      expect(picture(screen.getAllByTestId("account-summary")[0] as HTMLElement)).toBe(profilePictureSrc(backend, scopeId, ownPicture)),
    );
    // Other profiles, on Advanced behind Privacy (U13).
    fireEvent.click(await screen.findByTestId("settings-privacy"));
    fireEvent.click(await screen.findByTestId("settings-advanced"));
    fireEvent.click(await screen.findByTestId("other-profiles"));
    const rows = await screen.findByTestId("switcher");
    expect(picture(within(rows).getByTestId(`profile-${other.accountIdHex}`))).toBe(
      profilePictureSrc(backend, scopeId, withPicture),
    );
    const without = within(rows).getByTestId(`profile-${fakePeople[2]?.accountIdHex}`);
    expect(picture(without)).toBeNull();
    expect(initials(without)).toBe("JK");
  });
});

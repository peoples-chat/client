// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/ui/chats/ChatFolderPillsBehaviorTest.kt,
// ChatFolderChipModelTest.kt, ui/settings/ChatFoldersContentTest.kt, ChatFolderEditScreenTest.kt and
// ChatFolderEditContentTest.kt: the chips on the chat list, the Folders page and the editor, with the fake back end.
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import type { Account } from "../../../app/session";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import type { FakeChat } from "../../../backend/fake/chats";
import { chatId, designChats, fakeChat } from "../fixtures";
import { chipsOf } from "./FolderChips";
import { visibleCount } from "./counts";
import { folderEntries } from "./folders";
import { defaultRuleFor, emptyRule, seededState, systemFolderIds } from "./model";
import { folderStore } from "./store";

configure({ asyncUtilTimeout: 4000 });

const self: Account = {
  accountRef: fakePeople[0]?.accountIdHex ?? "",
  accountIdHex: fakePeople[0]?.accountIdHex ?? "",
  displayName: "Emil Dahl",
  signedOut: false,
};
const account = self.accountIdHex;
let backend: FakeBackend;

function show(chats: FakeChat[] = designChats(), before?: () => void) {
  backend = createFakeBackend({}, { seedChats: () => chats });
  before?.();
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App accounts={{ load: async () => [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
}

const press = (id: string) => fireEvent.click(screen.getByTestId(id));
const chip = (id: string) => screen.findByTestId(`folder-chip-${id}`);
const titles = () => within(screen.getByRole("list", { name: "Chats" })).getAllByRole("listitem").map((item) => item.dataset.id);
const numbers = (...list: number[]) => list.map(chatId);
const draft = { name: "Work", description: "", chatIds: [], rule: emptyRule, showWhenEmpty: false };

async function openFolders() {
  fireEvent.click(await screen.findByTestId("manage-folders"));
  return screen.findByTestId("folders");
}

beforeEach(() => {
  localStorage.clear();
  folderStore.clear(account);
  window.innerWidth = 1280;
});

afterEach(cleanup);

describe("the chips on the chat list", () => {
  it("are the folders in order; Chats stands for the whole list and is selected", async () => {
    show();
    const group = await screen.findByRole("group", { name: "Folders" });
    await waitFor(() =>
      expect(within(group).getAllByRole("button").map((button) => button.dataset.testid)).toEqual([
        "folder-chip-system:chats",
        "folder-chip-system:unread",
        "folder-chip-system:archived",
        "folder-chip-system:groups",
      ]),
    );
    expect((await chip("system:chats")).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("folder-chip-all")).toBeNull();
  });

  it("show how many chats in each are unread, and say it to a screen reader", async () => {
    show();
    const unread = await chip("system:unread");
    await waitFor(() => expect(unread.getAttribute("aria-label")).toBe("Unread, 3 chats"));
    expect(unread.textContent).toBe("Unread3");
    await waitFor(async () => expect((await chip("system:groups")).getAttribute("aria-label")).toBe("Groups, 2 chats"));
    expect((await chip("system:archived")).getAttribute("aria-label")).toBe("Archived");
  });

  it("show a folder's chats when it is chosen, and the whole list again from Chats", async () => {
    const direct = folderStore.commit(account, null, { ...draft, name: "Direct", rule: { ...emptyRule, directChatsOnly: true } });
    show();
    fireEvent.click(await chip(direct?.id ?? ""));
    await waitFor(() => expect(titles()).toEqual(numbers(1, 3, 5, 6, 7)));
    expect((await chip(direct?.id ?? "")).getAttribute("aria-pressed")).toBe("true");
    await waitFor(async () => expect((await chip(direct?.id ?? "")).getAttribute("aria-label")).toBe("Direct, 1 chat"));
    press("folder-chip-system:chats");
    // With the groups you left among them.
    await waitFor(() => expect(titles().length).toBe(10));
  });

  it("show the chats chosen by hand next to those the rule matches", async () => {
    folderStore.commit(account, null, {
      ...draft,
      chatIds: [chatId(3)],
      rule: { ...emptyRule, keyword: "familien", includeMuted: true },
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Work" }));
    await waitFor(() => expect(titles()).toEqual(numbers(2, 3)));
  });

  it("leave out an empty folder, unless it is kept while empty", async () => {
    folderStore.commit(account, null, { ...draft, name: "Nothing", rule: { ...emptyRule, keyword: "zzz" } });
    folderStore.commit(account, null, { ...draft, name: "Kept", rule: { ...emptyRule, keyword: "zzz" }, showWhenEmpty: true });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Kept" }));
    expect((await screen.findByTestId("folder-empty")).textContent).toBe(
      "No chats in this folderChats that match its rules, or that you add to it, will appear here.",
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: "Nothing" })).toBeNull());
  });

  it("show All chats first once Chats is no longer the whole list", async () => {
    folderStore.delete(account, systemFolderIds.chats);
    show();
    const all = await chip("all");
    expect(all.textContent).toBe("All chats");
    expect(all.getAttribute("aria-pressed")).toBe("true");
    press("folder-chip-system:groups");
    await waitFor(() => expect(titles()).toEqual(numbers(2, 8, 10, 11)));
    press("folder-chip-all");
    await waitFor(() => expect(titles().length).toBe(10));
  });

  it("show only archived chats in the Archived folder, not the groups you left that are not archived", async () => {
    show();
    fireEvent.click(await chip("system:archived"));
    await waitFor(() => expect(titles()).toEqual(numbers(9)));
  });

  it("always have one chip selected: no menu keeps Archived or Left beside them", async () => {
    show();
    await chip("system:chats");
    expect(screen.queryByTestId("more-filters")).toBeNull();
    const pressed = () =>
      within(screen.getByTestId("folder-chips"))
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed().map((button) => button.dataset.testid)).toEqual(["folder-chip-system:chats"]);
    press("folder-chip-system:unread");
    await waitFor(() => expect(titles()).toEqual(numbers(2, 7, 8)));
    expect(pressed().map((button) => button.dataset.testid)).toEqual(["folder-chip-system:unread"]);
  });

  it("open the Folders of the settings from Manage folders, and a folder's editor from its menu key", async () => {
    show();
    expect(await openFolders()).toBeTruthy();
    cleanup();
    show();
    fireEvent.contextMenu(await chip("system:unread"));
    expect(await screen.findByTestId("folder-editor")).toBeTruthy();
    expect((screen.getByTestId("folder-name") as HTMLInputElement).value).toBe("Unread");
  });
});

describe("the chip model", () => {
  const entries = folderEntries(seededState());
  const label = ({ folder }: { folder: { systemKind: string | null } }) => folder.systemKind ?? "";

  it("keeps a folder whose count is not known yet, and the selected one while it is empty", () => {
    const counts = new Map([[systemFolderIds.unread, { some: false, unread: 0 }]]);
    const ids = (selected: string | null) => chipsOf(entries, counts, selected, "All", label).chips.map((each) => each.id);
    expect(ids(null)).toEqual([systemFolderIds.chats, systemFolderIds.archived, systemFolderIds.groups]);
    expect(ids(systemFolderIds.unread)).toContain(systemFolderIds.unread);
  });

  it("writes 99+ past 99, and nothing for none", () => {
    expect([null, 0, 1, 99, 100].map(visibleCount)).toEqual([null, null, "1", "99", "99+"]);
  });

  it("has no home when Chats has another rule", () => {
    const state = seededState();
    state.rules[systemFolderIds.chats] = { ...defaultRuleFor("chats"), includeMuted: false };
    const { chips, home } = chipsOf(folderEntries(state), new Map(), null, "All", label);
    expect(home).toBeNull();
    expect(chips[0]).toEqual({ id: null, label: "All", unread: null });
  });
});

describe("the Folders page", () => {
  it("lists each folder with its chat count, and its actions", async () => {
    folderStore.commit(account, systemFolderIds.groups, { ...draft, name: null, description: "Family", rule: defaultRuleFor("groups") });
    show();
    const page = within(await openFolders());
    await waitFor(() => expect(page.getByTestId("folder-open-system:groups").textContent).toBe("Groups2 chats · Family"));
    expect(page.getByTestId("folder-open-system:chats").textContent).toBe("Chats8 chats");
    fireEvent.click(page.getByRole("button", { name: "Actions for Chats" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit Folder", "Move Down", "Delete"]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(page.getByRole("button", { name: "Actions for Unread" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Edit Folder",
      "Move Up",
      "Move Down",
      "Delete",
    ]);
  });

  it("moves a folder", async () => {
    show();
    const page = within(await openFolders());
    fireEvent.click(page.getByRole("button", { name: "Actions for Groups" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Move Up" }));
    await waitFor(() =>
      expect(folderStore.stateOf(account).folders.map((folder) => folder.systemKind)).toEqual([
        "chats",
        "unread",
        "groups",
        "archived",
      ]),
    );
    expect(page.getAllByRole("listitem").map((item) => item.dataset.testid)).toEqual([
      "folder-row-system:chats",
      "folder-row-system:unread",
      "folder-row-system:groups",
      "folder-row-system:archived",
    ]);
  });

  it("asks before deleting, and restores the defaults that are gone", async () => {
    show();
    const page = within(await openFolders());
    const restore = page.getByTestId("folder-restore") as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    fireEvent.click(page.getByRole("button", { name: "Actions for Unread" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = within(await screen.findByTestId("folder-delete-dialog"));
    expect(dialog.getByRole("heading").textContent).toBe("Delete “Unread”?");
    expect(dialog.getByText("Delete this folder? Chats stay where they are.")).toBeTruthy();
    fireEvent.click(dialog.getByTestId("cancel"));
    expect(folderStore.stateOf(account).folders.length).toBe(4);
    fireEvent.click(page.getByRole("button", { name: "Actions for Unread" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(within(await screen.findByTestId("folder-delete-dialog")).getByTestId("confirm"));
    await waitFor(() => expect(page.queryByTestId("folder-row-system:unread")).toBeNull());
    expect(restore.disabled).toBe(false);
    fireEvent.click(restore);
    await waitFor(() => expect(page.getAllByRole("listitem").at(-1)?.dataset.testid).toBe("folder-row-system:unread"));
    expect(restore.disabled).toBe(true);
    expect(page.getByText("Restores missing Chats, Unread, Archived and Groups folders. Your edits stay.")).toBeTruthy();
  });

  it("says when there are no folders", async () => {
    for (const folder of folderStore.stateOf(account).folders) folderStore.delete(account, folder.id);
    show();
    const page = within(await openFolders());
    expect(page.getByTestId("folders-empty").textContent).toBe("No foldersCreate a folder to organize your chats.");
  });
});

describe("the editor", () => {
  async function openNew() {
    show();
    fireEvent.click(within(await openFolders()).getByTestId("folder-new"));
    return within(await screen.findByTestId("folder-editor"));
  }

  it("creates a folder only on Save, with a name", async () => {
    const editor = await openNew();
    expect(editor.getByRole("heading", { level: 2 }).textContent).toBe("New Folder");
    const save = editor.getByTestId("folder-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(editor.getByLabelText("Folder name"), { target: { value: "Close ones" } });
    fireEvent.click(editor.getByRole("switch", { name: "Direct chats only" }));
    fireEvent.click(editor.getByRole("switch", { name: "Unread only" }));
    expect(folderStore.stateOf(account).folders.length).toBe(4);
    fireEvent.click(save);
    await screen.findByTestId("folders");
    const created = folderStore.stateOf(account).folders.at(-1);
    expect(created?.name).toBe("Close ones");
    expect(folderStore.stateOf(account).rules[created?.id ?? ""]).toEqual({
      ...emptyRule,
      directChatsOnly: true,
      unreadOnly: true,
    });
  });

  it("asks before throwing a changed new folder away", async () => {
    const editor = await openNew();
    press("subpage-back");
    expect(await screen.findByTestId("folders")).toBeTruthy();
    fireEvent.click(screen.getByTestId("folder-new"));
    fireEvent.change(within(await screen.findByTestId("folder-editor")).getByLabelText("Folder name"), {
      target: { value: "x" },
    });
    press("subpage-back");
    const dialog = within(await screen.findByTestId("folder-discard-dialog"));
    expect(dialog.getByRole("heading").textContent).toBe("Discard changes?");
    fireEvent.click(dialog.getByRole("button", { name: "Keep Editing" }));
    expect(screen.getByTestId("folder-editor")).toBeTruthy();
    press("subpage-back");
    fireEvent.click(within(await screen.findByTestId("folder-discard-dialog")).getByRole("button", { name: "Discard Changes" }));
    await screen.findByTestId("folders");
    expect(folderStore.stateOf(account).folders.length).toBe(4);
    expect(editor).toBeTruthy();
  });

  it("shows the description field when asked for, and keeps one that is there shown", async () => {
    const editor = await openNew();
    expect(editor.queryByLabelText("Description")).toBeNull();
    fireEvent.click(editor.getByTestId("folder-add-description"));
    const field = editor.getByLabelText("Description");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "Mostly family" } });
    fireEvent.change(editor.getByLabelText("Folder name"), { target: { value: "Home" } });
    press("folder-save");
    fireEvent.click((await screen.findAllByRole("button", { name: /^Home/ }))[0] as HTMLElement);
    expect((within(await screen.findByTestId("folder-editor")).getByLabelText("Description") as HTMLTextAreaElement).value).toBe(
      "Mostly family",
    );
  });

  it("lets Groups only and Direct chats only rule each other out", async () => {
    const editor = await openNew();
    const groups = editor.getByRole("switch", { name: "Groups only" });
    const direct = editor.getByRole("switch", { name: "Direct chats only" });
    fireEvent.click(groups);
    fireEvent.click(direct);
    expect([groups, direct].map((each) => each.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    fireEvent.click(groups);
    expect([groups, direct].map((each) => each.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  });

  it("previews what the folder would show before it is saved", async () => {
    const editor = await openNew();
    fireEvent.click(editor.getByRole("switch", { name: "Include all active chats" }));
    await waitFor(() => expect(editor.getByTestId("folder-preview").textContent).toBe("Preview7 chats"));
    fireEvent.click(editor.getByRole("switch", { name: "Include muted chats" }));
    await waitFor(() => expect(editor.getByTestId("folder-preview").textContent).toBe("Preview8 chats"));
    fireEvent.change(editor.getByLabelText("Keyword"), { target: { value: "lund" } });
    await waitFor(() => expect(editor.getByTestId("folder-preview").textContent).toBe("Preview1 chat"));
    fireEvent.click(editor.getByTestId("folder-preview"));
    const sheet = within(await screen.findByTestId("folder-preview-sheet"));
    expect((await sheet.findByTestId(`folder-preview-${chatId(6)}`)).textContent).toContain("Sofie Lund");
  });

  it("keeps chats chosen by hand, archived ones too", async () => {
    const editor = await openNew();
    fireEvent.change(editor.getByLabelText("Folder name"), { target: { value: "Picked" } });
    fireEvent.click(editor.getByTestId("folder-included-chats"));
    const picker = within(await screen.findByTestId("folder-chat-picker"));
    fireEvent.click(await picker.findByTestId(`folder-choice-${chatId(9)}`));
    fireEvent.click(picker.getByTestId(`folder-choice-${chatId(4)}`));
    fireEvent.click(picker.getByTestId(`folder-choice-${chatId(4)}`));
    fireEvent.click(picker.getByTestId(`folder-choice-${chatId(3)}`));
    expect(picker.getByTestId(`folder-choice-${chatId(3)}`).getAttribute("aria-checked")).toBe("true");
    press("folder-picker-done");
    expect(editor.getByTestId("folder-included-chats").textContent).toContain("2");
    press("folder-save");
    await screen.findByTestId("folders");
    const created = folderStore.stateOf(account).folders.at(-1);
    expect(folderStore.stateOf(account).membership[created?.id ?? ""]).toEqual([chatId(3), chatId(9)].sort());
  });

  it("saves an existing folder as it is edited; a blank name keeps the saved one", async () => {
    show();
    fireEvent.click(within(await openFolders()).getByTestId("folder-open-system:groups"));
    const editor = within(await screen.findByTestId("folder-editor"));
    expect(editor.getByRole("heading", { level: 2 }).textContent).toBe("Edit Folder");
    expect(editor.queryByTestId("folder-save")).toBeNull();
    const name = editor.getByLabelText("Folder name");
    fireEvent.change(name, { target: { value: "" } });
    expect(editor.getByText("Enter a folder name. The last saved name is kept.")).toBeTruthy();
    fireEvent.change(name, { target: { value: "Clubs" } });
    fireEvent.click(editor.getByRole("switch", { name: "Show when empty" }));
    await waitFor(() =>
      expect(folderStore.stateOf(account).folders[3]).toMatchObject({ name: "Clubs", showWhenEmpty: true }),
    );
    press("subpage-back");
    expect(within(await screen.findByTestId("folders")).getByTestId("folder-open-system:groups").textContent).toContain("Clubs");
  });

  it("does not rename an untouched default", async () => {
    show();
    fireEvent.click(within(await openFolders()).getByTestId("folder-open-system:unread"));
    const editor = within(await screen.findByTestId("folder-editor"));
    fireEvent.click(editor.getByRole("switch", { name: "Pinned chats only" }));
    await waitFor(() => expect(folderStore.stateOf(account).rules[systemFolderIds.unread]?.pinnedOnly).toBe(true));
    expect(folderStore.stateOf(account).folders[1]?.name).toBe("");
  });

  it("deletes the folder after asking, and says when it is gone", async () => {
    show();
    fireEvent.click(within(await openFolders()).getByTestId("folder-open-system:archived"));
    press("folder-delete");
    fireEvent.click(within(await screen.findByTestId("folder-delete-dialog")).getByTestId("confirm"));
    await screen.findByTestId("folders");
    expect(folderStore.stateOf(account).folders.some((folder) => folder.id === systemFolderIds.archived)).toBe(false);

    fireEvent.click(screen.getByTestId("folder-open-system:groups"));
    await screen.findByTestId("folder-editor");
    act(() => void folderStore.delete(account, systemFolderIds.groups));
    expect(await screen.findByText("This folder is no longer available.")).toBeTruthy();
    expect((screen.getByTestId("folder-delete") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says when the chats cannot be read, and reads them again", async () => {
    const editor = await openNew();
    backend.refuse("openChatListWindow", 2);
    fireEvent.click(editor.getByTestId("folder-preview"));
    const sheet = within(await screen.findByTestId("folder-preview-sheet"));
    fireEvent.click(await sheet.findByTestId("retry"));
    expect(await sheet.findByText("No chats")).toBeTruthy();
  });
});

describe("with no chats", () => {
  it("keeps Chats, and leaves out the other defaults", async () => {
    show([fakeChat({ title: "Old", message: "x", row: { archived: true } }, 1)]);
    await chip("system:chats");
    await waitFor(() => expect(screen.queryByTestId("folder-chip-system:unread")).toBeNull());
    expect(await chip("system:archived")).toBeTruthy();
  });
});

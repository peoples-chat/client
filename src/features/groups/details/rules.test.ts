// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/GroupMemberOrderingTests.swift, GroupRetentionPresentationTests.swift,
// GroupManagementPresentationTests.swift and GroupDetailsViewModelTests.swift
import { describe, expect, it } from "vitest";
import type {
  GroupConversationSnapshot,
  GroupManagementState,
  GroupMemberActionState,
  GroupRecord,
  SendSummary,
} from "../../../backend/backend";
import { BackendError } from "../../../backend/call";
import { createFakeBackend } from "../../../backend/fake";
import { followNicknames, setNicknameAccounts } from "../../profile/nicknames";
import { GroupChangeAdvisoryDeclined } from "../lifecycle/advisory";
import {
  actionMessage,
  actionStateOf,
  canEditGroup,
  canInvite,
  canInviteMembers,
  canSaveInfo,
  canSelfDemote,
  customDraft,
  customSeconds,
  descriptionForUpdate,
  excludedInviteAccountIds,
  excludedInviteMessage,
  MembersUnavailable,
  filteredMembers,
  memberActions,
  memberName,
  ownName,
  orderedMembers,
  presetSeconds,
  publishMessage,
  removing,
  requiresPruneConfirmation,
  showsSelfDemote,
  timerLabel,
  validatedGroupName,
  visibleMembers,
  withAdminStatus,
} from "./rules";

const member = (id: string, name: string | null, more: { isSelf?: boolean; isAdmin?: boolean; npub?: string } = {}) => ({
  memberIdHex: id.repeat(64).slice(0, 64),
  displayName: name,
  npub: more.npub ?? `npub1${id}`,
  isSelf: more.isSelf ?? false,
  isAdmin: more.isAdmin ?? false,
});
const nameOf = (m: { displayName: string | null }) => m.displayName ?? "";

describe("members", () => {
  it("puts you first, then admins, then everyone by name, ignoring case and accents", () => {
    const members = [
      member("a", "zoë"),
      member("b", "Émile", { isAdmin: true }),
      member("c", "Ana"),
      member("d", "Me", { isSelf: true }),
      member("e", "anders", { isAdmin: true }),
    ];
    expect(orderedMembers(members, nameOf).map(({ displayName }) => displayName)).toEqual([
      "Me",
      "anders",
      "Émile",
      "Ana",
      "zoë",
    ]);
  });

  it("keeps equal names in the order of their ids", () => {
    const members = [member("b", "Kim"), member("a", "kim")];
    expect(orderedMembers(members, nameOf).map(({ memberIdHex }) => memberIdHex[0])).toEqual(["a", "b"]);
  });

  it("finds by name without case and accents, or by the start of the npub", () => {
    const members = [member("a", "Émile", { npub: "npub1xyz" }), member("b", "Ana", { npub: "npub1abc" })];
    expect(filteredMembers(members, "  emi ", nameOf).map(nameOf)).toEqual(["Émile"]);
    expect(filteredMembers(members, "NPUB1AB", nameOf).map(nameOf)).toEqual(["Ana"]);
    expect(filteredMembers(members, "xyz", nameOf)).toEqual([]);
    expect(filteredMembers(members, " ", nameOf)).toHaveLength(2);
  });

  it("shows six until See all, and all while searching", () => {
    const seven = [1, 2, 3, 4, 5, 6, 7];
    expect(visibleMembers(seven, { searching: false, expanded: false })).toEqual([1, 2, 3, 4, 5, 6]);
    expect(visibleMembers(seven, { searching: false, expanded: true })).toHaveLength(7);
    expect(visibleMembers(seven, { searching: true, expanded: false })).toHaveLength(7);
    expect(visibleMembers(seven.slice(0, 6), { searching: false, expanded: false })).toHaveLength(6);
  });

  it("calls a member by the directory's name, else a short npub, never a hex key", () => {
    const npub = "npub1qyfnnuy0ycpl8c3q4jg2mqcgc7ce0kxxlvvwrjy5fs8vvxhj9snsun6hhm";
    expect(memberName({ memberIdHex: "a".repeat(64), displayName: " Bo ", npub })).toBe("Bo");
    expect(memberName({ memberIdHex: "a".repeat(64), displayName: "b".repeat(64), npub })).toBe("npub1qyf…un6hhm");
    expect(memberName({ memberIdHex: "a".repeat(64), displayName: null, npub })).toMatch(/^npub1qyf.*…/);
  });

  it("falls back to the name this device knows before the npub, after the directory's", () => {
    const npub = "npub1qyfnnuy0ycpl8c3q4jg2mqcgc7ce0kxxlvvwrjy5fs8vvxhj9snsun6hhm";
    const known = new Map([["a".repeat(64), "Alice"]]);
    const member = { memberIdHex: "A".repeat(64), npub };
    expect(memberName({ ...member, displayName: null }, known)).toBe("Alice");
    expect(memberName({ ...member, displayName: "Bo" }, known)).toBe("Bo");
    expect(memberName({ ...member, displayName: null }, new Map([["a".repeat(64), "c".repeat(64)]]))).toBe("npub1qyf…un6hhm");
  });

  it("calls a member what the account calls them first, as every name is shown", async () => {
    const npub = "npub1qyfnnuy0ycpl8c3q4jg2mqcgc7ce0kxxlvvwrjy5fs8vvxhj9snsun6hhm";
    const { commands } = createFakeBackend();
    await commands.setNickname("e".repeat(64), "a".repeat(64), "Mum");
    await followNicknames(commands);
    setNicknameAccounts("e".repeat(64), ["e".repeat(64)]);
    try {
      expect(memberName({ memberIdHex: "A".repeat(64), displayName: "Bo", npub })).toBe("Mum");
      expect(ownName({ memberIdHex: "a".repeat(64), displayName: null })).toBe("Mum");
    } finally {
      setNicknameAccounts(null, []);
    }
  });
});

const action = (more: Partial<GroupMemberActionState>): GroupMemberActionState => ({
  memberIdHex: "a",
  isSelf: false,
  isAdmin: false,
  canRemove: false,
  canPromote: false,
  canDemote: false,
  ...more,
});
const management = (more: Partial<GroupManagementState> = {}) =>
  ({ isSelfAdmin: true, isLastAdmin: false, canInvite: true, requiresSelfDemoteBeforeLeave: false, disbanding: false, lifecycleState: "stable", ...more }) as GroupManagementState;
const group = (more: Partial<GroupRecord> = {}) =>
  ({ name: "Trip", description: "", disbanding: false, disbanded: false, imageHashHex: null, avatarUrl: null, ...more }) as GroupRecord;

describe("what can be done", () => {
  it("offers promote, demote, step down and remove as MDK allows them", () => {
    expect(memberActions(action({ canPromote: true, canRemove: true }), management())).toEqual(["promote", "remove"]);
    expect(memberActions(action({ canDemote: true }), management())).toEqual(["demote"]);
    expect(memberActions(action({ isSelf: true }), management())).toEqual(["selfDemote"]);
    expect(memberActions(action({ isSelf: true }), management({ isLastAdmin: true }))).toEqual([]);
    expect(memberActions(undefined, management())).toEqual([]);
  });

  it("lets the last admin not step down", () => {
    expect(canSelfDemote(management())).toBe(true);
    expect(canSelfDemote(management({ isLastAdmin: true }))).toBe(false);
    expect(canSelfDemote(management({ isSelfAdmin: false }))).toBe(false);
    expect(canSelfDemote(null)).toBe(false);
  });

  it("lets an admin edit only while the group is not ending", () => {
    expect(canEditGroup(group(), management())).toBe(true);
    expect(canEditGroup(group(), management({ isSelfAdmin: false, canInvite: false }))).toBe(false);
    expect(canEditGroup(group({ disbanding: true }), management())).toBe(false);
    expect(canEditGroup(group(), management({ lifecycleState: "disbanded" }))).toBe(false);
    expect(canEditGroup(group(), null)).toBe(false);
  });

  // MDK's can_edit_group is can_invite (`manage`): an admin of an active group. The rows follow it, not the admin flag.
  it("offers Edit, the timer and Step Down only where MDK lets the account manage the group", () => {
    // An admin whose leave is pending, whose invitation is pending, or whose group cannot be recovered.
    const adminWhoMayNot = management({ isSelfAdmin: true, canInvite: false });
    expect(canEditGroup(group(), adminWhoMayNot)).toBe(false);
    expect(showsSelfDemote(group(), adminWhoMayNot)).toBe(false);
  });

  it("shows Step Down to who may manage the group and to who has to step down before leaving", () => {
    expect(showsSelfDemote(group(), management())).toBe(true);
    expect(showsSelfDemote(group(), management({ isSelfAdmin: false, canInvite: false }))).toBe(false);
    expect(
      showsSelfDemote(group(), management({ canInvite: false, requiresSelfDemoteBeforeLeave: true })),
    ).toBe(true);
  });
});

// After ConversationViewModel.swift's applyOptimisticAdminStatus
describe("an admin change before MDK answers", () => {
  const ids = ["aa", "bb", "cc"];
  const snapshot = (admins: string[]) =>
    ({
      details: {
        group: { ...group(), admins },
        members: ids.map((id) => ({ memberIdHex: id, isAdmin: admins.includes(id), isSelf: id === "aa" })),
      },
      managementState: {
        ...management({ myAccountIdHex: "AA", isLastAdmin: admins.length === 1, leaveRequestPending: false }),
        memberActions: ids.map((id) =>
          action({
            memberIdHex: id,
            isSelf: id === "aa",
            isAdmin: admins.includes(id),
            canPromote: id !== "aa" && !admins.includes(id),
            canDemote: id !== "aa" && admins.includes(id),
          }),
        ),
      },
    }) as unknown as GroupConversationSnapshot;

  it("shows a member made admin at once, with the actions that follow", () => {
    const next = withAdminStatus(snapshot(["aa"]), "BB", true);
    expect(next.details.group.admins).toEqual(["aa", "BB"]);
    expect(next.details.members.map((member) => member.isAdmin)).toEqual([true, true, false]);
    expect(actionStateOf(next.managementState, "bb")).toMatchObject({ isAdmin: true, canPromote: false, canDemote: true });
    expect(next.managementState).toMatchObject({ isSelfAdmin: true, isLastAdmin: false });
  });

  it("takes an admin away, and stepping down leaves the account no admin rights", () => {
    const demoted = withAdminStatus(snapshot(["aa", "bb"]), "bb", false);
    expect(demoted.details.group.admins).toEqual(["aa"]);
    expect(demoted.managementState.isLastAdmin).toBe(true);
    expect(actionStateOf(demoted.managementState, "bb")).toMatchObject({ isAdmin: false, canPromote: true, canDemote: false });

    const steppedDown = withAdminStatus(snapshot(["aa", "bb"]), "aa", false);
    expect(steppedDown.managementState).toMatchObject({
      isSelfAdmin: false,
      isLastAdmin: false,
      requiresSelfDemoteBeforeLeave: false,
      canLeave: true,
    });
    expect(actionStateOf(steppedDown.managementState, "aa")).toMatchObject({ isAdmin: false });
    // MDK's `manage` goes with the admin role: no Edit, timer or member actions are left.
    expect(canEditGroup(steppedDown.details.group, steppedDown.managementState)).toBe(false);
    expect(actionStateOf(steppedDown.managementState, "bb")).toMatchObject({ canDemote: false, canRemove: false });
    expect(actionStateOf(steppedDown.managementState, "cc")).toMatchObject({ canPromote: false, canRemove: false });
  });

  it("leaves what it was given as it was", () => {
    const before = snapshot(["aa"]);
    withAdminStatus(before, "bb", true);
    expect(before.details.group.admins).toEqual(["aa"]);
    expect(before.details.members[1]?.isAdmin).toBe(false);
  });
});

// After whitenoise-ios/whitenoise-iosTests/AddMembersSheetViewModelTests.swift and AddMembersPresentation.swift
describe("adding people", () => {
  const self = "AA".repeat(32);
  const bo = "bb".repeat(32);

  it("is offered to who may invite while the group is not ending", () => {
    expect(canInviteMembers(group(), management({ canInvite: true }))).toBe(true);
    expect(canInviteMembers(group(), management({ canInvite: false }))).toBe(false);
    expect(canInviteMembers(group({ disbanding: true }), management({ canInvite: true }))).toBe(false);
    expect(canInviteMembers(group(), management({ canInvite: true, lifecycleState: "disbanded" }))).toBe(false);
    expect(canInviteMembers(group(), null)).toBe(false);
  });

  it("never offers oneself or the members, in any case", () => {
    expect(excludedInviteAccountIds(self, [{ memberIdHex: self }, { memberIdHex: ` ${bo.toUpperCase()} ` }])).toEqual([
      self.toLowerCase(),
      bo,
    ]);
    expect(excludedInviteAccountIds(" ", [])).toEqual([]);
  });

  it("says why somebody named cannot be chosen, with White Noise's words", () => {
    expect(excludedInviteMessage(self, self.toLowerCase())).toBe("You can't add yourself to a chat.");
    expect(excludedInviteMessage(self, bo)).toBe("That profile is already in this group.");
  });

  it("invites once somebody is chosen, and once at a time", () => {
    expect(canInvite({ chosen: 0, inviting: false })).toBe(false);
    expect(canInvite({ chosen: 1, inviting: false })).toBe(true);
    expect(canInvite({ chosen: 2, inviting: true })).toBe(false);
  });

  it("names who could not be added when nobody could", () => {
    expect(actionMessage(new MembersUnavailable("Bo isn't on peoples.chat yet."))).toBe("Bo isn't on peoples.chat yet.");
  });
});

describe("name, description and picture", () => {
  it("never saves an empty name", () => {
    expect(validatedGroupName("  ")).toBeNull();
    expect(validatedGroupName(" Trip ")).toBe("Trip");
    expect(canSaveInfo({ name: "", description: "", image: { type: "unchanged" } }, group(), false)).toBe(false);
  });

  it("saves only a change, and nothing while busy", () => {
    const unchanged = { type: "unchanged" } as const;
    expect(canSaveInfo({ name: "Trip", description: "", image: unchanged }, group(), false)).toBe(false);
    expect(canSaveInfo({ name: " Trip ", description: " ", image: unchanged }, group(), false)).toBe(false);
    expect(canSaveInfo({ name: "Tour", description: "", image: unchanged }, group(), false)).toBe(true);
    expect(canSaveInfo({ name: "Trip", description: "Tents", image: unchanged }, group(), false)).toBe(true);
    expect(canSaveInfo({ name: "Trip", description: "", image: { type: "removed" } }, group(), false)).toBe(true);
    expect(canSaveInfo({ name: "Tour", description: "", image: unchanged }, group(), true)).toBe(false);
  });

  it("a picture change alone needs no name", () => {
    expect(canSaveInfo({ name: "", description: "", image: { type: "removed" } }, group({ name: "" }), false)).toBe(true);
  });

  it("removes an empty description, and only removes a picture the group has", () => {
    expect(descriptionForUpdate("  ")).toBe("");
    expect(removing(true)).toEqual({ type: "removed" });
    expect(removing(false)).toEqual({ type: "unchanged" });
  });
});

describe("disappearing messages", () => {
  it("offers off and White Noise's presets", () => {
    expect(presetSeconds).toEqual([0, 30, 300, 3600, 28_800, 86_400, 604_800, 2_592_000]);
    expect(presetSeconds.map(timerLabel)).toEqual([
      "Off",
      "30 seconds",
      "5 minutes",
      "1 hour",
      "8 hours",
      "1 day",
      "7 days",
      "30 days",
    ]);
  });

  it("asks before turning on or shortening, as older messages go at once", () => {
    expect(requiresPruneConfirmation(0, 3600)).toBe(true);
    expect(requiresPruneConfirmation(86_400, 3600)).toBe(true);
    expect(requiresPruneConfirmation(3600, 86_400)).toBe(false);
    expect(requiresPruneConfirmation(3600, 0)).toBe(false);
  });

  it("takes a custom time from 30 seconds to 365 days", () => {
    expect(customSeconds("30", "seconds")).toBe(30);
    expect(customSeconds("29", "seconds")).toBeNull();
    expect(customSeconds(" 2 ", "weeks")).toBe(1_209_600);
    expect(customSeconds("365", "days")).toBe(31_536_000);
    expect(customSeconds("366", "days")).toBeNull();
    expect(customSeconds("53", "weeks")).toBeNull();
    expect(customSeconds("0", "minutes")).toBeNull();
    expect(customSeconds("1.5", "hours")).toBeNull();
    expect(customSeconds("-1", "hours")).toBeNull();
    expect(customSeconds("", "hours")).toBeNull();
    expect(customSeconds("99999999999999999999", "weeks")).toBeNull();
  });

  it("fills the custom field with the largest unit that fits", () => {
    expect(customDraft(0)).toEqual({ value: "", unit: "minutes" });
    expect(customDraft(1_209_600)).toEqual({ value: "2", unit: "weeks" });
    expect(customDraft(172_800)).toEqual({ value: "2", unit: "days" });
    expect(customDraft(5400)).toEqual({ value: "90", unit: "minutes" });
    expect(customDraft(45)).toEqual({ value: "45", unit: "seconds" });
  });
});

describe("what came of a change", () => {
  const summary = (more: Partial<SendSummary>): SendSummary => ({
    published: 1,
    messageIds: [],
    acceptDisposition: "published",
    maintenanceDisposition: "ready",
    ...more,
  });

  it("says how it was sent", () => {
    expect(publishMessage(summary({}))).toBe("Published 1 update.");
    expect(publishMessage(summary({ published: 3 }))).toBe("Published 3 updates.");
    expect(publishMessage(summary({ published: 0 }))).toBe("Saved locally.");
    expect(publishMessage(summary({ acceptDisposition: "acceptedPending" }))).toBe("Saved and waiting to send.");
    expect(publishMessage(summary({ acceptDisposition: "completionUnknown" }))).toBe(
      "Saved; delivery confirmation is pending.",
    );
  });

  it("explains refusals in White Noise's words", () => {
    const refused = (code: string) => new BackendError({ code, groupIdHex: "ab" } as never);
    expect(actionMessage(refused("NotGroupAdmin"))).toBe("Only admins can manage group members.");
    expect(actionMessage(refused("WouldRemoveLastAdmin"))).toBe(
      "Make another member an admin before removing the last admin.",
    );
    expect(actionMessage(refused("AdminCannotSelfRemove"))).toBe("Step down as admin before leaving the group.");
    expect(actionMessage(refused("MemberNotInGroup"))).toBe("That member is no longer in this group.");
    expect(actionMessage(refused("AlreadyAdmin"))).toBe("That member is already an admin.");
    expect(actionMessage(refused("NotAdmin"))).toBe("That member is not an admin.");
    expect(actionMessage(refused("GroupDisbanding"))).toBe("This group is ending. New messages are disabled.");
    expect(actionMessage(refused("StorageBusy"))).toBeNull();
    expect(actionMessage(new GroupChangeAdvisoryDeclined("catchingUp"))).toBe(
      "Group not changed. Try again once this chat has synced.",
    );
  });
});

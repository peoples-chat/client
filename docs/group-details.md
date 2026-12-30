# Group details

`src/features/groups/details/` is a group's details: the Details of the chats section (`appScreens`), opened with the
info button in a group's header (`GroupDetailsButton`). A direct chat has no button. Beside the conversation on a wide
desktop, in its place otherwise. Translated from White Noise iOS `Group/GroupDetails*`, `GroupMember*`,
`GroupRetention*`, `GroupInfoEditSheet` and `GroupChangeAdvisory` (the alert).

| File | What it holds |
| --- | --- |
| `rules.ts` | Order, search and preview of members; what can be offered; names, descriptions, pictures; timer presets and custom times; the words of refusals and of how a change was sent |
| `useGroupDetails.ts` | Reads `groupConversationSnapshot`, and makes each change through `performGroupChange` (see [group-lifecycle.md](group-lifecycle.md)) |
| `GroupDetails.tsx` | The screen: who and what the group is, the timer, the members and their menus, Step Down, the group's id |
| `EditGroupSheet.tsx`, `TimerSheet.tsx` | Editing the name, description and picture; the disappearing-messages timer |
| `AddMembersSheet.tsx` | Add members: the people picker of a new group, without oneself and the members (White Noise's `AddMembersSheet`) |
| `AdvisoryPrompt.tsx` | Asks "continue anyway, or wait" when MDK refuses a change because the group may be behind |

## Rules

- What is offered comes from `managementState`; the commands check again (see [groups.md](groups.md#rules)).
- Members: you first, then admins, then by name (case and accents aside), the id breaking ties. More than six: a search
  (name, or the start of the npub) and See all.
- A member's menu offers Make Admin, Remove Admin and Remove. Removing and stepping down ask first. The only admin cannot
  step down.
- Add members (#924) is a row below the members, for who may invite (`managementState.canInvite`) while the group is not
  ending; others see "Only admins can add or manage members." The sheet offers the people of the new-group picker, never
  oneself or a member: named by a key or an address, they get "You can't add yourself to a chat." or "That profile is
  already in this group." Somebody named by a key is chosen at once. Invite (`inviteMembers`, no initial admins) needs one
  person chosen; while it is sent the sheet stays and cannot be closed. Those without a usable key package are left out
  and named in a warning ("Couldn't add this person", the words of `leftOutNotice`); when nobody could be added, nothing
  was published, and the sheet stays open and names them. A refusal is said in the sheet and a toast ("Invite failed").
  The advisory question uses its invite wording.
- A rename keeps a name; an empty description removes it. The picture is replaced or removed after the text; a picture at
  an address (`avatarUrl`) is cleared once the new one is up, as it would go before it. When only that clearing failed,
  Save tries it again without sending the picture a second time.
- The timer: Off and seven presets, or a custom time from 30 seconds to 365 days. Turning it on or shortening it asks
  first, as MDK deletes older messages at once.
- One change at a time. After each, a toast says how it was sent (`publishMessage`); a failure reads the group again and
  says why in the details and a toast. Choosing Wait at the advisory question is a note, not an error.
- The group is read again whenever its row in the chat list changes.

## Tests

`rules.test.ts`, `GroupDetails.test.tsx` (the app with the fake back end), and `tests/browser/group-details.spec.ts`
(screenshots in `evidence/232/`; `?members=many` gives the groups eight more members). Add members: the "adding members"
tests of `GroupDetails.test.tsx`, `members_are_added_to_an_existing_group` in `core/crates/domain/src/api/groups_tests.rs`,
and `tests/browser/add-members.spec.ts` (screenshots in `evidence/924/`).

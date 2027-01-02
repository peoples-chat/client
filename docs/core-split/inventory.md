# The business logic that is in the front end

Part of the [core library spec](README.md). Each item is something the front end decides today that the core should
decide. The slice of phase 4 that moves it is in [README.md](README.md#phase-4-the-logic-moves).

How it was found: three audits read every file of `src/` that is not a test, a translation, the generated bindings or
the fake, at `b714f4e3`. For each item they looked for a Rust counterpart with `grep` in `src-tauri/src/`, not in MDK.
"None found" means that and no more. The wall came in after the audits, with #559; it was looked at by hand at
`b31aea7e` and has its own section.

How to read it:

- A path is under `src/features/` unless it starts with `src/`. A Rust path is under `src-tauri/src/`.
- A name in code type is a function or constant in that file. Lines are left out: they move.
- "Becomes" is the shape after the move, by the rules of [README.md](README.md#46-what-the-front-end-sees) (C1 to C9).

Five things were checked again by hand, because the plan leans on them:

- `deliveryState` and `sendStatus` disagree (C-5): the first tests the invalidation before the confirmation, the second
  the confirmation first.
- Nothing in `src/` calls `runOnboarding` but the fake (O-2).
- Rust had no notion of the note to self but one test that creates a group of that name (O-10; done in P4.17a).
- The password of an exported key has a minimum only in TypeScript (S-19).
- The only value notifications get for a nickname outside tests is "none" (S-10).

## Conversation, media, voice, polls, emoji, search

| Id | Where | What it decides | Rust today | Becomes |
| --- | --- | --- | --- | --- |
| C-1 | `conversation/composer/model.ts`: `createComposer` (`store`, `save`, `load`, `mayBeAdmitted`, `submit`, `send`, `retry`, `resolveConflict`) | The draft and the send of a text: a save 250 ms after the last key with a revision check, conflicts, sending through the draft or directly, asking whether a send that timed out was taken, giving the text back when it is too long, texts in order after media, a retry with a new token | The single commands (`messages/draft.rs`, `send.rs`); `messages/order.rs` orders sends too | A composer per chat in Rust with `set_draft_text`, `send`, `retry`, `discard`, `resolve_conflict` and a state it publishes. TypeScript keeps the text in the field |
| C-2 | `conversation/composer/optimistic.ts`: `withPending`, `rowOf`, `outgoingRowOf`, `withDeliveries`, `unclaimed` | Makes up whole message records for what is not sent yet (with `kind: 9` and an attachment reference of its own making) and matches them to the real ones by token | None for text. `media/write/outbox.rs` for media, whose rows TypeScript still makes up | Rust puts them in the window, with `delivery: sending` or `failed`, under the id they keep (C3) |
| C-3 | `conversation/actions/model.ts`: `createActionModel` (`perform`, `observe`, `edit`, `toggleReaction`), `withActions` | An edit, deletion or reaction shown before it is confirmed; two reactions at once; taking it back on failure | The commands (`commands/mutations.rs`) | Rust applies it to its window and publishes; a failure sends the old state and an error event |
| C-4 | `conversation/actions/rules.ts`: `availableActions`, `canReply`, `canEdit`, `deleteCapability`, `canCopy`, `isUnsent`; `forward/rules.ts`: `canForward`; `threads/rules.ts`: `offersReply` | What can be done with a message: who may edit, delete for all, reply, forward | For a chat only: `ConversationCapabilities` in `conversation/window.rs` | `actions` on each message |
| C-5 | `conversation/messages/rules.ts`: `deliveryState`, `isMine`, `newestOwnMessage`; `conversation/composer/sendStatus.ts`: `sendStatus` | Sending, sent or failed, from the direction, the invalidation, the source id and the recipient's confirmation. The two disagree (question Q4) | None found | One `delivery` on each message |
| C-6 | `conversation/messages/rules.ts`: `messageKind` and its table; the same numbers in `composer/readMarker.ts`, `timeline/clusters.ts`, `timeline/downArrow.ts`, `search/text.ts` | What a Nostr kind means (9, 1111, 1068, 1201, 1202, 1210, 10; 5, 7, 1009 as control) | In part: `search/mod.rs`, `conversation/timeline.rs` | `content` as a tagged value; control rows are not sent |
| C-7 | `conversation/composer/readMarker.ts`: `createReadMarker`, `canBeMarked`; `conversation/timeline/downArrow.ts`: `orderKey` | Which message is the newest one seen. It rebuilds MDK's order key (rank, epoch, phase) | The command `markTimelineMessageRead`; no order key | TypeScript says which ids are on the screen; Rust keeps the mark. Each row has a key that can be compared and not read |
| C-8 | `conversation/messages/sanitize.ts`: `textRun`, `messageBody`, `reactionEmoji`, `addressLine`; `conversation/messages/markdown.ts`: `buildMarkdown` with its bounds | Strips direction and control characters from what others wrote; bounds the parsed tree | Three copies of the stripping: `notify/sanitize.rs`, `link_previews/text.rs`. `conversation/markdown.rs` leaves it to "the renderer" | Rust sends a tree that is sanitised and bounded |
| C-9 | `conversation/messages/links.ts`: `allowedLink`, `linkAction`, `appLink`, `hostText`; `messages/punycode.ts` | Which schemes open, links into the app, the warning for a host that imitates another | In part: `link_previews/text.rs` `display_host`, `desktop/links.rs` | Each link in the tree has its action: open a profile, open a chat, ask first with the host to show and a warning, or blocked |
| C-10 | `conversation/composer/mentions.ts`: `canonical`, `displayed`, `isNpub`; `conversation/messages/bech32.ts` | What text is sent for a mention (`@Name` becomes `@npub1…`). Bech32 by hand, twice in TypeScript | Bech32 through the `nostr` crate; nothing for mentions | TypeScript sends the text and where the mentions are; Rust writes what is sent. Every view has its `npub` |
| C-11 | `conversation/composer/failedSend.ts`: `retrySend`, `deliver`, `currentStatus`, `discardSend` | Six attempts 2.5 s apart; reads the last 50 messages to find one status; reads two error codes | The commands `retryGroupConvergence`, `discardFailedSend` | One `retry_message`; the attempts are Rust's and show in `delivery` |
| C-12 | `conversation/attach/admission.ts`: `admit`, `sourceCap`, `budgetCost`, `ciphertextBytes`, `isVideo` | How many attachments and how large | The same again: `media/write/limits.rs` | `admit_files` answers what is taken and why the rest is not |
| C-13 | `media/rules.ts`: `kindOf`, `canonicalMediaType`, `safeExtension`, `slotOf` and the tables | Picture, video, sound, document or unsupported | The same again: `media/write/kinds.rs` | `kind`, `isGif`, an id and a safe name on each attachment |
| C-14 | `conversation/attach/model.ts`: `createAttachments`, `draftsKept`, `clearedForAudio`, `send` | A voice note replaces one and clears the text; the order of saving the draft and sending | The commands; the rule is only here | `add_attachments`, `send_media_message`; the rule is in Rust's draft |
| C-15 | `conversation/forward/model.ts`: `makePlan`, `sendPlan`, `loadDestinations`; `forward/rules.ts`: `isDestination` and the limits | Forwarding to several chats, the tokens, the 50 MiB, 30 messages, 5 chats | `forward/mod.rs` has the 50 MiB again; the other two limits are only here | `forward(messages, chats)` with a progress event; `forward_destinations(query)` |
| C-16 | `conversation/actions/hiddenMessages.ts`: `hideMessage`; `conversation/timeline/Timeline.tsx`: `shownMessages`; `safety/blockedAuthors.ts`: `withoutBlockedAuthors` | Deleted for me, kept in the web view only and given to search as exclusions. Messages of blocked people taken out of the window | None found | Kept per account in Rust; applied in the window, search and gallery |
| C-17 | `conversation/threads/rules.ts`: `mainMessages`, `threadMessages`, `unquoted`, `replyCounts`, `placementOf`, `isUnavailableParent` | What is in a thread and how many answers, counted from what is loaded, so the count is wrong when answers are not. One function matches an error's text | `commands/threads.rs` sends; nothing counts | `threadReplyCount` and `threadRoot` on a message; a window over a thread |
| C-18 | `polls/rules.ts`: `validated`, `normalized`, `toggledSelection`, `isOpen`, `reached` and the limits; `polls/model.ts` | A poll's rules (2 to 10 options, 1024 and 256 bytes, equal options) and a vote shown before it is confirmed | `commands/polls.rs` passes on; no check found | `create_poll` answers what is wrong, by field; `canVote` and the pending choice in the poll's view |
| C-19 | `polls/model.ts`, `emoji/library.ts` | Both build Nostr reply tags (`e` and `q`) | The commands take raw tags | The commands take `reply_to` |
| C-20 | `conversation/messages/rules.ts`: `quoteOf`, `quoteText`, `mediaLabel`, `deletedText`, `agentEvent`, `unsupportedEvent`, `systemText` | What a message says in one line | The same idea for notifications and the chat list: `notify/projection.rs`, `chats/row.rs` | A `summary` (a key and values) on each message and each quote. One module serves the timeline, the chat list and notifications |
| C-21 | `location/location.ts`: `parseLocation`, `locationText`; `conversation/contact/rules.ts`: `sharedContact`, `contactShareText`; `media/giphy.ts`: `remoteGif`, `isRemoteGifText` | That a text is a location, a contact or a GIF; and what text is sent for one | All three again: `notify/shared.rs`, `notify/sanitize.rs`, `media/giphy.rs` | `content` variants; `send_location`, `send_contact` |
| C-22 | `conversation/previews/targets.ts`: `previewLinks`, `previewReference`, `eventReference` | Which links of a message get a preview | `link_previews/mod.rs` has the same limit | `preview` on the message |
| C-23 | `media/admission.ts`: `readGif`, `attachedGifPlays`, `admitRemoteGif` and the limits | Reads a GIF's blocks to refuse one that unpacks to too much | `media/giphy.rs` fetches and says "whether it may play is the front end's" | Rust checks and answers `playable` with the bytes |
| C-24 | `search/sharedMedia.ts`: `linkItems`, `normalizedLink`; `search/libraryModel.ts`; `search/engine.ts`: `historyPages` | Fetches up to 2000 whole messages to find the links in them | `search/mod.rs` was written to avoid that for text | `shared_links(chat, cursor)` |
| C-25 | `search/text.ts`: `tokens`, `matchesSearchable`, `isSearchableRecord`, `snippet` | How a query is folded and matched | The same again, written to mirror it: `search/mod.rs` | Rust takes the query as typed and answers hits with a snippet and the ranges that match |
| C-26 | `search/engine.ts`: `searchAllMessages`; `search/useGlobalSearch.ts`: `scopesOf`, `senderNamesOf` | Which chats are searched; joins names and titles with more calls | | `search_messages(query)` answers rows with the chat's title and the sender's name |
| C-27 | `media/gallery.ts`: `joined`, `createHistory`; `media/messageLookup.ts`: `lookUpMessage` | Merges the window's media with older pages; reads up to 200 rows to find one message | `media/read/history.rs` pages | `media_gallery(chat, around)`; `message(id)` |
| C-28 | `voice/rules.ts`: `normalizedWaveform`, `persistedSamples`, `analyzedWaveform`; `voice/analysis.ts`: `analyze` | A voice note's waveform and length; decodes received sound in the web view to get them | The same again for what is sent: `media/write/waveform.rs` | `waveform` and `durationSeconds` on the attachment, also for received ones |
| C-29 | `voice/model.ts`: `createVoice`, `sendsOnFinish`, `voiceFileName`; `media/quality.ts`: `voiceBitrate` | When a recording is sent; its name; the bit rate | `media/write/quality.rs` has the bit rate again | `add_voice_note(bytes, send_now)`; the quality is a setting in Rust |
| C-30 | `emoji/customEmoji.ts`: `emojiTag`, `resolveEmoji`, `emojiTokens` | Reads NIP-30 tags and finds the picture of a shortcode | `conversation/timeline.rs` filters the tags and resolves nothing | Custom emoji as runs in the tree, each with its picture |
| C-31 | `conversation/composer/availability.ts`: `availabilityOf`, `inactiveMessage`; `conversation/attach/options.ts`: `supportsMedia` | Whether one can write in a chat, from membership, lifecycle and epoch; whether it takes media | Raw flags | `composer: { state, reason, mediaEnabled }` in the chat's header |
| C-32 | `conversation/composer/sizeLimit.ts`: `maxMessageLength`, `isSizeRejection` | 8000, defined twice here; a rejection is recognised by the error's text | 8000 again in `notify/actions.rs` (the core's) | One limit (C6); a typed error |
| C-33 | `conversation/timeline/conversationWindow.ts`: `createConversationWindow`; `timeline/intent.ts`: `runCommand`, `createPageAdmission` | The client of the window: revisions, three retries of a stale command, opening again, a call before the first open, falling back when the anchor is gone | `conversation/window.rs` owns the window | Rust takes `open(at)`, `page(direction)`, `jump(id)`, `follow_latest` and does the rest |
| C-34 | `conversation/actions/reactions.ts`: `detailsContent`, `emojiGroups`, `canRemoveAlone`; `polls/votes.ts`: `createPollVotes`, `voteGroups` | Groups and orders who reacted and who voted | | `reaction_details(message)`, `poll_votes`, grouped and kept current |
| C-35 | `media/documents.ts`: `parseDocument`, `parseContact` | Reads a vCard or a text file someone sent | | `document_preview(target)` |
| C-36 | `emoji/library.ts`: `Library`; `emoji/rules.ts`: `loadsAutomatically`, `namesAuthor`, `hostsOf` | Sticker packs and emoji sets: what is installed, progress, what loads by itself | `stickers/`, `emoji/` | A library state Rust publishes, with `autoLoad` on each sticker |

## Onboarding, chats, groups, people, profile, invites, devices, safety

| Id | Where | What it decides | Rust today | Becomes |
| --- | --- | --- | --- | --- |
| O-1 | `onboarding/createIdentity.ts`: `createSignUpModel` (`createAndFinish`, `savePendingProfile`, `startOver`); `onboarding/signUpDraft.ts`; `onboarding/signUp.ts`: `restoreDraft`; `onboarding/service.ts`: `waitForReadiness` | A sign-up as eleven calls in order, with a journal of seven stages in the web view's storage. It guesses which account it made from a list read before. It asks every 250 ms for up to 60 s whether the setup is ready | The single steps (`commands/accounts.rs`) | A sign-up machine in Rust with its journal: `start_sign_up`, `resume`, `start_over`, and its state published |
| O-2 | `onboarding/setup/accountSetup.ts`: `createAccountSetup` (`run`, `isCurrent`, `send`, `cancel`, `connect`), `waitsForPerson`, `canFinish`, `opensByItself` | Calls `advanceOnboarding` after every command | `run_onboarding` in `commands/onboarding.rs` does this and is not called | Rust runs the checks; the snapshot says `running`, `waitsForPerson`, `canFinish` |
| O-3 | `onboarding/relays/plan.ts`: `relayPlan`, `isValidRelayProposal`, `asksFirst`, `isWithdrawn`; `onboarding/setup/plans.ts`; `onboarding/setup/presentation.ts`; `onboarding/relays/findings.ts` | For each step: its status of twelve, its actions in order, which ask first, its lines | `onboarding/types.rs` sends the raw snapshot | A plan per step: a status, the actions with `asksFirst`, keys and values, the relays with their role |
| O-4 | `onboarding/relays/repair.ts`: `repairOf`, `isApprovable`, `accountsForTags`, `differsFromDefaults`, `editOutcome` | Whether "approve" is offered for what will be published | None found | `isApprovable` and typed rows on the proposal |
| O-5 | `onboarding/relays/address.ts`: `normalizedRelay`, `normalizedRelays`, `maxRelays`; `onboarding/sanitize.ts`: `isNonPublicHost` and its tables; `onboarding/relays/draft.ts`: `selectionOf`; `onboarding/setup/defaultRelays.ts` | A relay's address; hosts that are not public; the default relays, a copy held to Rust's by a test | The host tables twice: `people/address.rs`, `notify/sanitize.rs`. The defaults: `runtime/deployment.rs` | One check in `pc-rules`; the defaults come in the plan; a proposal answers what is wrong |
| O-6 | `onboarding/setup/signIn.ts`: `importKey`, `removeUnlinked`, `load`; `onboarding/signUp.ts`: `accounts` | Signing in with a key: on one error remove and begin again, on another recover. Which accounts can be used | The single steps | `sign_in(key, decision)` answers what it needs decided; each account says `usable` and its `setup` |
| O-7 | `onboarding/setup/nsec.ts`: `normalizedNsec`, `protectedKey`, `readKey`; `onboarding/remoteSigner/pairing.ts`: `isBunkerLink`; `onboarding/setup/sensitiveClipboard.ts`: `createPasteTracker` | What kind of key a text is, with a bech32 check by hand. Keeps the private key in a closure to compare it. Clears the clipboard after 60 s | MDK refuses a bad key; `nip46/mod.rs` checks the `bunker://` prefix again | `classify_key_input(text)`; `begin_onboarding` clears the clipboard itself |
| O-8 | `onboarding/remoteSigner/pairing.ts`: `createPairing` (`open`, `pair`, `watch`, `retry`); `remoteSigner/failure.ts`; `remoteSigner/grants.ts`: `known` | Pairing with a signer: asks every 500 ms for the status; only an https approval link; the wrong account; permission strings sorted into groups | The steps (`nip46/mod.rs`, `commands/nip46.rs`) | Done (P4.16b): the pairing flow in `identity/nip46/flow.rs` (`openRemoteSignerFlow`, `sendRemoteSignerFlow`); the review comes by group (`Nip46Review`) |
| O-9 | `onboarding/relays/recovery.ts`: `createRecovery`, `recover`, `remove`, `readyProfiles` | Recovering or removing a broken profile, three calls in order | The steps | `recovery_profiles()` and two commands |
| O-10 | `chats/noteToSelf.ts`: `isNoteToSelf`, `findNoteToSelf`, `makeNoteToSelf`, `createNoteStore` | The note to self is the group named "Note to self" with one member. Found by reading groups, made with six calls | None | Done (P4.17a): a chat row says `noteToSelf` (`chats/list/notes.rs`), in a window and alone; the sign-up makes it (P4.15g). `isNoteToSelf` stays for the group's own screens until P4.18 and P4.19 |
| O-11 | `chats/withLeft.ts`: `compareRows`, `mergeLeft`, `useChatWindowWithLeft`; `chats/ChatFilter.tsx`: `filterQueries`; `chats/useChats.ts`: `useChatSearch` | Merges two windows and orders the rows as MDK would; the search of chats | `chats/query.rs` has the views one by one | Done (P4.17e): `openChatsWindow(tab or found)` (`chats/list/with_left.rs`) is one window of the chats with the left groups among them, whose commands go to the window they are for; the tabs' queries are the core's (`ChatsTab`). The search is one command (P4.17d) |
| O-12 | `chats/actions.ts`: `leadingActions`, `trailingActions`, `menuActions`; `chats/useChatActions.ts` | A row's actions: a direct chat is deleted and not left, the note to self cannot be left. "Read" picks one of two commands | `chats/row.rs` sends `can…` flags, which this overrides | Done (P4.17b): the row's `offer` (`chats/list/offer.rs`), its swipes and menu in order; `markChatRead` |
| O-13 | `chats/preview.ts`: `departureOf`, `badgeOf`, `titleOf`, `shownMessage`, `showsBlockedPeer`, `previewOf`, `agentText`; `chats/groupSystem.ts`: `groupSystemText`; `groups/lifecycle/leave.ts`: `chatRowStatus` | A row's title, preview and badge; reads kinds again | `chats/row.rs` picks the message | Done (P4.17c): `title`, `status`, `badge`, `saying` and `expiresAtMs` on the row (`chats/list/saying.rs`); the page words them. Left in the page: a blocked peer's preview (`showsBlockedPeer`, from the page's block list) and the wording of a group's line (`groupSystemText`, C5) |
| O-14 | `chats/keepMutedArchived.ts`: `useArchiveMutedChats`; `chats/preferences.ts` | Archives muted chats, but only while the chat list is on the screen. The default timer of new chats, passed in by four callers | None found | Done (P4.17f): the core archives the active account's muted chats while the device asks for it, whatever is on screen (`chats/list/muted.rs`, a task of the account's scope that follows the settings' changes), and starts a direct chat without a time with the device's default timer (`startDirectConversation`). The page reads the default only for a new group's picker and a separate chat, which is a new group |
| O-15 | `chats/peerProfiles.ts`: `ProfileWarmup`, `peersToWarm`; `groups/details/useKnownNames.ts`; `people/usePeople.ts`: `useFetchedProfiles`; `profile/useProfile.ts` | When a profile is fetched again (from one minute to one hour) | `people/fetch.rs`, `refresh.rs` fetch when asked | Rust fetches what a row lacks; names arrive in the window. Part done (P4.18a): the chat list's rows (`chats/people/warmup.rs`); `chats/peerProfiles.ts` is gone. Done (P4.18b): `openPerson` and `openPeople` (`chats/people/followed.rs`); `useProfile`, `useKnownNames` and `useProfiles` only follow them |
| O-16 | `chats/listCard.ts`: `firstCard`; `chats/dayOne.ts`; `chats/BackupCard.tsx`: `useFirstRealChat`, `useHoldsKey`, `useBackupCard`; `devices/store.ts`: `offersNewDeviceLink`, `bringChatsDue`, `bannerOf` | Which card or banner is due | `accounts/attention.rs` counts unread only | One `chatListAttention`. Part done (P4.17g): the backup card's first real chat, whether the key is held and when it is due are the core's (`backupCard`); `useFirstRealChat` and `useHoldsKey` are gone. Part done (P4.17h): the count of other chats and the people card are the core's (`openFirstDays`); `chats/dayOne.ts` only follows it |
| O-17 | `groups/lifecycle/leave.ts`: `leaveChat`, `shouldSelfDemoteBeforeLeave`, `canLeave`, `leaveBlocker`, `adminHandoffCandidates`, `lastAdminResolution`, `destructiveAction`; `groups/lifecycle/useLeaveFlow.ts`: `prepareLeave`, `runLeave`, `confirmHandoff`, `confirmDelete` | Leaving a group: promote, step down, leave, with what to do when one step fails | In part: `groups/lifecycle/rules.rs` | `leave_plan(group)` and `leave_group(group, successor)` as one operation that can be taken up again |
| O-18 | `groups/lifecycle/advisory.ts`: `retryAdvised`, `performGroupChange` | Around every change of a group: on two errors ask, acknowledge, try again | The acknowledging commands | A change takes the advisories that were accepted and answers `AdvisoryRequired`; the question stays |
| O-19 | `groups/lifecycle/disband.ts`: `disbandState`, `disbandStatus`, `canEndGroup`, `showsEndGroup`; `groups/lifecycle/endGroup.ts`; `groups/lifecycle/LeaveSection.tsx`: `useGroupLifecycle` | Ending a group: two calls; its state from two sources | Raw flags | `lifecycle` on the group; one `end_group` |
| O-20 | `groups/details/rules.ts`: `orderedMembers`, `canSelfDemote`, `memberActions`, `canEditGroup`, `canInviteMembers`, `validatedGroupName`, the timer's bounds, `requiresPruneConfirmation`; `groups/new/rules.ts` | Who may do what in a group; names of 100 and descriptions of 280; timers from 30 s to 365 d | `groups/rules.rs` refuses; no limits found in `commands/groups.rs` | `canEdit`, `canInvite`, members in order with their actions; the limits (C6); the commands check |
| O-21 | `groups/details/useGroupDetails.ts`: `saveInfo`, `invite`, `updateRetention` | Changing a group's name, picture and timer: up to four calls, with a note of what is half done | | One `update_group_info` that answers per part |
| O-22 | `groups/memberResolution.ts`: `reasons`, `leftOutMessage`, `missingKeyPackageMessage`; `people/startChat.ts`: `startFailure`, `skippedFailure`, `createdDespite`; `groups/new/createGroup.ts` | Who could not be added and why. Two error codes that mean it worked | | Creating answers the group and who was left out with a reason, never an error that means done |
| O-23 | `people/useDirectChat.ts`: `start`, `run` | Starting a chat with someone: an existing one, a choice, a new one, or a separate group | | `open_chat_with(person, mode)` |
| O-24 | `groups/requests/useInvitation.ts`: `accept`, `decline`, `finishDecline`, `useInviter`; `groups/requests/rules.ts`: `declinePlan`, `blockTarget` | Accepting twice with a pause; reading again on three uncertain errors; stepping down before declining | | `accept_invite` that can be repeated; `decline_invite`; the invitation's view with the inviter's name |
| O-25 | `groups/lifecycle/notices.ts`: `createGroupNotices`, `catchUp`, `noticeText` | Collects notices with a call per group and drops repeats | | Rust publishes notices, the kept ones too, once each |
| O-26 | `groups/lifecycle/useGroupRecovery.ts`: `refresh`, `decide`; `groups/lifecycle/presentation.ts`: `recoveryNeedsAttention`, `quarantineReason` | A group's health from three calls | | One `groupHealth` subscription |
| O-27 | `people/usePeople.ts`; `people/contacts.ts`: `contactsFirst`, `identityPages`; `people/identity.ts`: `usableName`, `referenceText`, `identifierShape`. The order "nickname, directory, profile, short key" again in `groups/details/rules.ts`, `invites/joined.ts`, `groups/requests/useInvitation.ts`, `invites/InviteJoinedNotices.tsx` | The directory from three sources; under which name a person is shown, decided in at least five places | `people/directory.rs`, `search.rs`, `recipient.rs` | `contacts()` in order; every person has one `displayName` |
| O-28 | `profile/nicknames.ts` | Nicknames, in the web view's storage only | `notify/policy.rs` takes a function it is never given | A store per account in Rust |
| O-29 | `invites/joined.ts`; `invites/invited.ts`: `joinByInvite`; `people/joinInvite.ts`: `joinWithInvite`; `profile/useHereInvite.ts`: `reusable`, `take`; `invites/InviteJoinedNotices.tsx`: `showJoined` | Invite links: two versions of joining, which fail differently; who joined, in the web view's storage; whether to notify | `invites/store.rs`, `accept.rs` | `join_by_invite`; `joinedVia` and `isNew` on the row; Rust raises the notification |
| O-30 | `safety/blockList.ts`: `createBlockList`, `setBlocked`; `safety/rules.ts`: `isNewerRevision`, `blockedRows`, `blockReportFollowUp`, `eligibility`, `submissionPlan`, `canReviewReports`; `safety/GroupReports.tsx` | Blocking and then reading the list; an uncertain state; block then report; a call per report | `safety/blocks.rs`, `safety/mod.rs` | `block(account, report)` answers done or uncertain; reports come in pages with their message |
| O-31 | `devices/store.ts`: `createDeviceLinks`; `devices/presentation.ts`: `promptToPresent`, `isNewSignIn`, `canRemove`, `offersStartFresh`; `devices/syncStatus.ts`; `devices/codeLink.ts`; `onboarding/link/LinkThisDevice.tsx` | Reads seven parts with about twelve calls. A link code's ten minutes are held by a timer on the page. `PCL1:` again | `devices/`, `linking/` | One devices view model as a subscription; Rust ends the code's session |
| O-32 | `profile/rules.ts`: `profileAddress`, `profileLink`, `canFollow`, `invalidField`, `publishedProfile`; `onboarding/sanitize.ts`: `displayName`, `multilineText`, `imageUrl`; `chats/text.ts`: `singleLine`; `profile/useProfileEditor.ts`: `publishPhoto`, `upload` | A profile's rules and the cleaning of its fields (80 and 1000 characters) | `notify/sanitize.rs`, `people/address.rs` | Rust cleans on publishing and answers what is wrong by field; `set_profile_photo`. Part done (P4.18c): the own profile's form (`identity/profile_form.rs`: `profileDraft`, `checkProfile`), and a person's `address` and `about`; `profileAddress`, `draftOf`, `invalidField` and `publishedProfile` are gone. Done (P4.18e): `canFollow`, as `followState`. `onboarding/sanitize.ts` stays for the sign-up's setup and a group's description (P4.19) |
| O-33 | `onboarding/originalPhoto.ts`; `onboarding/Onboarding.tsx` (terms); `devices/DevicesOverlay.tsx` (removing an account, then two clean-ups in TypeScript) | An account is wholly removed only if the page's code runs to its end | | Stores in Rust, emptied by `remove_account` |

## The app's frame, the back-end helpers, calls, the radio, settings, the lock

| Id | Where | What it decides | Rust today | Becomes |
| --- | --- | --- | --- | --- |
| S-1 | `lock/appLock.ts`: `createAppLock`, `shouldLockOnForeground`, `gracePeriods`, `canAuthenticate` | The whole app lock: on or off, the grace time, locked at the start, proof before it is relaxed, open when the device has no passcode, hiding content | The primitives only: `lock_capability`, `authenticate_owner`, `set_screen_privacy` | A lock machine in Rust fed by the scene; `request_unlock`, `set_lock_enabled`, `set_grace`; its state published |
| S-2 | `src/app/session.ts`: `createSession` (`adoptAccounts`, `followAccounts`, `adopt`, `read`); `onboarding/signUp.ts` and `onboarding/setup/signIn.ts`: `accounts` | The app's phase, which account is active and which next, retries on six codes, which accounts are held back and which setup is shown | The runtime's state and `activateAccountScope` | Done (P4.14b): the root (`session/root/`), `openRoot`, `rootChanged`, `sendRoot` |
| S-3 | `settings/account/exit.ts`: `signOutOf`, `wipe`, `settle`, `activate`, `erase`; `settings/account/forget.ts` | Signing out, wiping and erasing as several calls, with a flag to finish after a crash | | One command each that answers a report |
| S-4 | `calls/machine.ts`: `terminalPhaseOf`, `follow`, `reduce` | A second state machine over Rust's: what a reason means, two calls at once, "connected" | `calls/machine.rs`; the reasons are read again in `calls/missed.rs`, `history.rs`, `line.rs` | A call's view: phase, when it connected and ended, the outcome, its actions |
| S-5 | `calls/useCall.ts` | Ends a call whose media failed while connecting | The same in `calls/system.rs`, which says so | Deleted here |
| S-6 | `calls/machine.ts`: `MAX_IN_CALL`; `calls/AddPeopleSheet.tsx`: `callIsFull`; `calls/CallBanner.tsx` | Four in a call | `calls/machine.rs`; a third copy in the fake | `canJoin`, `canAddPeople`, `full` |
| S-7 | `calls/entry.tsx`: `offersCalls`, `writableRow`; `calls/log/useCallBack.ts`; `calls/machine.ts`: `actionsOf` | Whether a chat can be called; what a call offers in each phase | Checked again by `startCall` | `canCall` on the row and the header |
| S-8 | `push/delivery.ts`: `deliveryMode`, `selectDelivery`, `selectPush`, `selectLocal` | Android: push or the background connection, for all accounts, undone account by account on failure | One switch: `plugins/background/delivery.rs` | `set_delivery_mode(mode)` |
| S-9 | `settings/system/RelaysPage.tsx`: `save`, `publishAgain`; `settings/system/rules.ts`: `normalizedRelayUrl`, `canAddRelay`, `validatedRelays`, `republished` | Relay rules again (wss, a public host, 2048 bytes, 16); classify, check, publish | MDK classifies (`commands/network.rs`) | `set_relays(target, as_typed)` answers typed refusals; `republish_missing()` |
| S-10 | `desktop/words.ts`; `calls/incomingNotice.ts`; `radio/inRangeNotice.ts` | The page puts the nickname into a notification's text afterwards | `notify/projection.rs` has the hook, with no value | Names are chosen before a notification is made (with O-28) |
| S-11 | `calls/incomingNotice.ts`: `showIncomingCall`, `wordIncoming`, `incomingIdentifier` | Whether an incoming call is notified and whether the caller is named; an id that must equal Rust's | `notify/calls.rs` | Rust sends a finished presentation, as for messages |
| S-12 | `radio/inRangeNotice.ts`: `showInRange`; `desktop/DesktopIntegration.tsx` | Whether "a contact is in range" is notified; shows it if the setting cannot be read | `radio/notice.rs` decides when | All of it in Rust |
| S-13 | `lock/links.ts`: `parseLink`, `chatDestination`; `lock/OpenedLinks.tsx` | What a link, a QR code or an invite link from outside means, and where it leads | `desktop/links.rs` knows the schemes, `invites/token.rs` the token; "what a link means is the page's" | `resolve_link(text)` answers an action |
| S-14 | `invites/invited.ts`: `joinByInvite` as `OpenedLinks.tsx` calls it | Start a chat, note the inviter, send the token | | One `join_by_invite` (with O-29) |
| S-15 | `src/backend/attachments.ts`: `canAwait`, `needsRetry`, `recordDemand`, `fetchAttachment`, `checkSize` | Sorts 19 download states; waits until one is ready | `media/read/` owns the transfers | The status says `awaitable`, `needsRetry`, `failure`; `acquire_attachment` answers when it is there |
| S-16 | `src/backend/attachments.ts`: `attachmentPreview`, `findAttachment` | Pages up to 20 times within 30 s to find one attachment | | `shared_media_preview`, `locate_attachment` |
| S-17 | `settings/system/storageModel.ts`; `settings/system/rules.ts`: `storageUsage`, `cutoffDate`, `keepNeedsConfirmation` | The storage screen: pages, a call per chat, removing as two calls | | A storage view with its rows joined; `remove_attachment`; `keepChangeRemovesData` |
| S-18 | `settings/system/StoragePage.tsx`: `choose`; `settings/system/rules.ts`: `defaultLevels`, `presetLevels`, `presetOf` | A preset of automatic downloads set with four calls; the defaults again | `media/read/auto_download.rs` | `set_auto_download_preset`; the view says the levels and the preset |
| S-19 | `settings/account/rules.ts`: `keyPasswordMinimum`, `isKeyPasswordLongEnough` | Twelve characters for an exported key's password | `error.rs` has `EmptyPassphrase` only | Rust refuses a shorter one; the number is a limit (C6) |
| S-20 | `settings/account/backup.ts`: `backupCardDue` | When the backup card is offered: after the first real chat, twice at most, seven days apart | | Done (P4.17g): `backupCard` (`identity/backup.rs`), with the first real chat found by the core (`chats/list/real_chat.rs`) and whether the device holds the key. The page asks again when told and when the week is over |
| S-21 | `notifications/question.ts`; `notifications/NotificationQuestion.tsx`; `notifications/NotificationsOffCard.tsx` | When to ask for the permission to notify, and when to show the card | | `shouldAskToNotify` from Rust |
| S-22 | `notifications/LocalNotifications.tsx`; `desktop/DesktopIntegration.tsx` | Where a tap leads: waits for ready and unlocked, the newest wins. Two separate reports of what is on the screen | Rust suppresses | One `set_visible_chat`; Rust answers the route or that there is none |
| S-23 | `radio/rules.ts`: `RADIO_TEXT_BYTES`, `radioBytes` | 96 bytes by radio | `radio/format.rs`; a third copy in the fake | A limit (C6) |
| S-24 | `radio/presets.json`; `radio/presets.ts`: `checkPreset`; `radio/settingsCheck.ts`: `listedCountries` | The legal bands. Rust compiles this file from the front end's tree | `radio/settings.rs` `check_legal` | The file is the core's; `radio_countries()` |
| S-25 | `radio/settingsCheck.ts`: `isIllegal`, `needsOffer`, `suggestionKey`, `contactsMoved`, `chosenCountry`, `markSeen`; `radio/PairRadioPage.tsx` | Whether new settings are offered; the country | | The check says `offer` and `movedSinceSeen`; the country is a setting in Rust |
| S-26 | `radio/channels.ts`; `radio/live.ts`; `radio/useRadio.ts` | Builds the radio's view from a ping and several reads, one per channel | | `radioView` and `radioChannels` as subscriptions |
| S-27 | `radio/marks.tsx`: `heardContact`, `useChatRadio`; `src/app/connectivity.ts`: `bandOf` | That a chat goes by radio; which band shows | | `reach` and `marked` on the row and the header |
| S-28 | `src/backend/chatListQuery.ts`: the filter trees and MDK's limits | Builds MDK's query by node | | Done (P4.17d): `searchChats(text)` (`chats/list/search.rs`) builds the search, cuts the text to what MDK takes, reads the chats and the left groups it finds, and gives the windows that show them. The page keeps the query of a tab (`unfilteredQuery`) and the rows of a window |
| S-29 | `src/backend/chatListQuery.ts`: `untilListReady`, `isRetryableWindowError`; `src/backend/chatList.ts` | Retries and ignores by error code | | Done (P4.17d): `chatListIds` and `searchChats` wait in the core while MDK prepares the list (`until_ready`); the page retries nothing by error code |
| S-30 | `src/backend/chatListQuery.ts`: `muteDurations`, `mutedUntilMs` | The end of a mute, from the page's clock | | Done (P4.17b): `setChatMuted(chat, duration)`, the end by the core's clock (`MuteDuration`) |
| S-31 | `src/backend/people.ts`: `mergeCandidates` | Known people merged with found ones | `people/search.rs` orders the found | One `recipient_candidates(query)`. Done (P4.18d): `chats/people/picker.rs`, one subscription for a picker (`openPeoplePicker`, `typeIntoPeoplePicker`); `browse`, `mergeCandidates`, `identifierShape`, `nameToInvite` and `browseState` are gone from the page |
| S-32 | `settings/system/rules.ts`: `keyPackagesShown`; `settings/system/KeyPackages.tsx` | Which key package is current | | A view from Rust |
| S-33 | `settings/account/rules.ts`: `switcherAccounts`, `otherProfiles`, `keyMissingAccounts`, `unreadBadge`, `backgroundUnread`, `rowStatus`, `backendAccounts` | The account list and the unread counts over profiles | | Done (P4.14c): the root view's `profiles` (`session/root/profiles.rs`); `rowCount` and `elsewhere` of the attention (`identity/accounts/attention.rs`). `backendAccounts` went with P4.14b |
| S-34 | `settings/account/remoteSignerRules.ts`: `signerActions`; `updates/rules.ts`: `hasUpdater`, `rowAction`, `bandOf` | What a state allows | | Done (P4.16a): `actions` in the signer's status (`identity/nip46/mod.rs`); `shown`, `rowAction` and `band` in the updater's (`updates/mod.rs`) |
| S-35 | `calls/enabled.ts`; `chats/preferences.ts`; `media/quality.ts`; `media/giphy.ts`: `loadsAutomatically` | Settings that change what the app does, where Rust cannot see them. One decides whether GIPHY is contacted | | Settings in Rust (P4.1) |
| S-36 | `src/backend/uploads.ts` | An upload's id is made here; progress is asked for every 250 ms | | Progress on the stream of what is on its way |
| S-37 | `calls/log/useCallLog.ts` | Reads every shown row again at each ping | | A window over the call log |
| S-38 | `settings/account/wipeReport.ts` | Shapes the report of a wipe | | Rust answers it in that shape |
| S-39 | `src/app/connectivity.ts`: `useOffline`; `src/backend/attachments.ts` (`setMediaConnectivity`) | The web view's `navigator.onLine` is what the app knows of the network, except on Android | `connectivity/mod.rs`, Android only | The port `Connectivity`; Rust publishes `offline` |

## The wall

`src/features/wall/` came with #559. It is written and switched off: it has no back end yet, only a fake
(`src/backend/fake/wall.ts`) behind an interface written by hand. `docs/wall-plan.md` is the plan for its back end.
Nearly all of the folder is about the screen and stays: the objects, their covers and colours, how they hang and turn.

| Id | Where | What it decides | Rust today | Becomes |
| --- | --- | --- | --- | --- |
| X-1 | `src/backend/wall.ts`: `WallBackend`, `WallPiece`, `OwnWall`, `FoundLink`, `mostUp` | The wall's interface, written by hand because there is no Rust to generate it from. Five things at most | None | Entries of the command table, built in the core from the first line; this file goes. `mostUp` is a limit (C6). The drawer never leaves the person's devices: a rule of the core, with a test |
| X-2 | `wall/links.ts`: `sites` | Which site a link is from, and so what kind of thing it is | None | With `look_up_link` in the core, which fetches through the port `Fetch` |
| X-3 | `wall/enabled.ts`: `wall.enabled` in the web view's storage | Whether the wall shows on this device | None | A setting in Rust, with W-18, for as long as the switch exists |

## What stays, with data from Rust

These run for every key, every frame or every row, or need the web view. They stay in TypeScript and take what they
need as data that Rust sent before.

| Where | What it does | What it needs from Rust |
| --- | --- | --- |
| `conversation/composer/mentions.ts`: `activeQuery`, `matching`, `reconciled`, `picked` | The mention list while typing | The roster, once per change of the group |
| `conversation/composer/sizeLimit.ts`: `textOverage`; the radio's byte count in `Composer.tsx` | The counters under the composer | The limits (C6) |
| `conversation/timeline/clusters.ts`, `days.ts` | Bubbles grouped by author and minute; day headings in the user's time zone | An author key and a time per row |
| `conversation/messages/timestamps.ts` | `<t:…>` shown in the user's language, refreshed by a timer | The seconds, already parsed |
| `conversation/messages/rules.ts`: `singleEmoji`, `collapsedLength`, `needsReader` | How a bubble is laid out | Nothing more |
| `conversation/timeline/downArrow.ts`: `placementOf`, `destinationOf` | The down arrow, per scroll frame | The order key of C-7 |
| `emoji/catalog.ts`: `searchCatalog` | Searching the emoji catalogue | Nothing: the catalogue is a file |
| `search/conversationSearch.ts`, `search/highlight.ts` | The pause after typing, stepping through hits, marking them | The ranges that match (C-25) |
| `voice/recorder.ts`, `voice/rules.ts` (hold, lock, cancel, the level meter) | Recording | Nothing; the samples go to Rust at the end |
| `calls/useCallVideo.ts`, `calls/camera.ts`, `calls/sounds.ts` | The camera's pictures, the tones | The picture's size and rate; which tone |
| `people/usePeople.ts` (browsing while typing), `groups/details/rules.ts`: `filteredMembers` | Filtering a list that is in memory | The list in order, with a folded key to match on |
| `polls/rules.ts`: `closesIn` | A countdown | `endsAt` |
| `src/backend/subscription.ts`, `chatList.ts`, `conversation.ts`: the reducers | Applying an update, keeping objects the same for React | One generic form (`window.ts`) |
| `src/backend/avatars.ts`: what is on the screen | Says which pictures are wanted | `want_avatars(targets)` of any size; the batching and the order of sources go to Rust |
| `profile/qrCode.ts`: `qrModules` | Draws a QR code | Could be the modules from Rust; not needed |

What plainly stays: `conversation/timeline/viewport.ts`, `bottom.ts`, `datePinning.ts`, `paging.ts`; all of
`conversation/page/`; `conversation/actions/menuLayout.ts`; `media/polaroid/`, `zoom.ts`, `Viewer.tsx`,
`thumbhash.ts`; `voice/Waveform.tsx`, `usePlayback.ts`; `onboarding/photo.ts`, `cropper.ts`; `chats/viewport.ts`,
`SwipeRow.tsx`, `relativeTime.ts`; `profile/share.ts`, `qrArt.ts`; `lock/scanner/`; `src/app/navigation.ts`,
`keyboard.ts`, `theme/`; `src/shell/`; `src/ui/`; `src/i18n/`; every table that only words a value Rust sent.

## Web storage

What the web view keeps today that is not about looks. Each moves to the core's store and is imported once
([README.md](README.md#46-what-the-front-end-sees), C9). W-17 to W-22 and X-3 have moved (P4.1), and W-3 to W-5 (P4.2); each of the others moves with the slice of its logic.

| Id | Key | Set in | What it holds |
| --- | --- | --- | --- |
| W-1 | `marmot.activeAccountRef` | Read once, and handed to the core's settings (P4.14b, `session/root/`) | The active account |
| W-2 | `marmot.chooseProfileAfterSignOut` | Read once, and handed to the core's settings (P4.14b, `session/root/`) | That the profile chooser must show |
| W-3 | `marmot.appLock.enabled` | `lock/appLock.ts` | The app lock is on. Imported before the first screen |
| W-4 | `marmot.appLock.gracePeriod` | `lock/appLock.ts` | Its grace time |
| W-5 | `marmot.blockScreenshots` | `lock/appLock.ts` | Content is hidden from screenshots |
| W-6 | `marmot.appDataErasurePending` | `settings/account/exit.ts` | An erase of everything was begun |
| W-7 | `contacts.nicknamesByContactKey` | `profile/nicknames.ts` | Nicknames, by owner and contact |
| W-8 | `messages.hiddenMessageIdsByConversation` | `conversation/actions/hiddenMessages.ts` | What was deleted for me |
| W-9 | `invites.joinedChats` | `invites/joined.ts` | Who joined by my invite, and the "New" mark |
| W-10 | `invites.invitedChats` | `invites/invited.ts` | Chats I joined by an invite, and who invited |
| W-11 | `invites.sentOwed` | `notifications/question.ts` | Accounts still owed the "invite sent" screen |
| W-12 | `notifications.questionOwed` | `notifications/question.ts` | Accounts still owed the question about notifications |
| W-13 | `notifications.offCardSeen` | `notifications/NotificationsOffCard.tsx` | Accounts that saw the card |
| W-14 | `profile.backup` | Handed to the core once (P4.17g, `identity/backup.rs`) | How and when a profile was backed up; the offers made |
| W-15 | `onboarding.signUpDraft` | Read once, and handed to the core's journal (P4.15g, `identity/sign_up/journal.rs`) | A sign-up on its way: name, photo, account, stage, an invite with its secret token. Up to 16 MB |
| W-16 | `onboarding.bringPeople` | `onboarding/bringPeopleStep.ts` | The account owed the "bring your people" step |
| W-17 | `welcome.hasAcceptedTerms` | `onboarding/terms.ts` | The terms were accepted |
| W-18 | `calls.enabled` | `calls/enabled.ts` | The switch for calls |
| W-19 | `chats.defaultTimerSeconds` | `chats/preferences.ts` | The disappearing time of new chats |
| W-20 | `chats.keepMutedArchived` | `chats/preferences.ts` | Muted chats are archived |
| W-21 | `media.sendQuality` | `media/quality.ts` | How much pictures and sound are compressed |
| W-22 | `media.automaticallyLoadRemoteGIFs` | `media/giphy.ts` | GIPHY is contacted without asking |
| W-23 | `peoples.radio.country` | `radio/settingsCheck.ts` | The country whose radio rules apply |
| W-24 | `peoples.radio.settings-seen` | `radio/settingsCheck.ts` | The last suggestion seen, per radio |
| W-25 | IndexedDB `peoples-chat-originals` | `onboarding/originalPhoto.ts` | The own avatar before cropping, and the crop. Moves with O-33 |

Stays in the web view: `appearance.theme`, `appearance.chat-colour`, `appearance.text-size`, `appearance.language`,
`layout.chatListWidth`, `reactions.quick`, `reactions.recent`, `chat.emoji-picker.recents`,
`developer.enabled.<account>`. `chatFolders.*` is only deleted today and goes.

## Numbers kept twice

Guard G7 holds that none of these is defined in `src/` once its slice is done. "TS only" means Rust does not enforce
it today, so the slice adds the check.

| Number | In TypeScript | In Rust |
| --- | --- | --- |
| A message's length, 8000 | `conversation/composer/sizeLimit.ts`, `conversation/messages/sanitize.ts` | `notify/actions.rs` (the core's) |
| A radio text, 96 bytes | `radio/rules.ts`; the fake | `radio/format.rs` |
| People in a call, 4 | `calls/machine.ts`; the fake | `calls/machine.rs` |
| Relays, 16 | `onboarding/relays/address.ts`, `settings/system/rules.ts` | `people/refresh.rs` |
| Attachments in a message | `voice/model.ts`, `conversation/attach/admission.ts` | `media/write/limits.rs` |
| Forwarded bytes, 50 MiB | `conversation/forward/rules.ts` | `forward/mod.rs` |
| Forwarded messages, 30; chats, 5 | `conversation/forward/rules.ts` | TS only |
| Search pages and results | `search/engine.ts` | `search/mod.rs` |
| Waveform samples and frames | `voice/rules.ts` | `media/write/waveform.rs` |
| The voice bit rates | `media/quality.ts` | `media/write/quality.rs` |
| The default relays | `onboarding/setup/defaultRelays.ts` | `runtime/deployment.rs` |
| The default automatic downloads | `settings/system/rules.ts` | `media/read/auto_download.rs` |
| The chat list's page, 50; MDK's query limits | `src/backend/chatList.ts`, `chatListQuery.ts` | MDK |
| The link code's prefix `PCL1:` and its ten minutes | `devices/codeLink.ts` | `linking/qr.rs` |
| The signer link's prefix `bunker://` | the fake (since P4.16b) | `nip46/mod.rs` |
| Call pictures a second, 15 | `calls/useCallVideo.ts` | the call engine |
| An exported key's password, 12 | `settings/account/rules.ts` | TS only |
| A poll: 2 to 10 options, 1024 and 256 bytes | `polls/rules.ts` | TS only |
| A group's name, 100; description, 280; timer, 30 s to 365 d | `groups/details/rules.ts`, `groups/new/rules.ts` | TS only |
| A display name, 80; an about text, 1000 | `onboarding/sanitize.ts` | not checked whether publishing enforces it |
| A report's explanation, 1000; a device's label, 64 bytes | `safety/rules.ts`, `devices/presentation.ts` | TS only |

# Settings: relays, notifications, storage, diagnostics, developer tools

`src/features/settings/system/`: the settings pages after Appearance. `pages.ts` lists them; `account/pages.ts` takes them in
with one line.

| File | What it holds |
| --- | --- |
| `StoragePage.tsx` | "Chats and storage": Manage Storage, auto-download by kind, remote GIFs (White Noise's Data Usage) |
| `ManageStorage.tsx`, `storageModel.ts` | What the profile's attachments take, keeping media, the cache, removing; a chat's attachments; the largest |
| `NotificationsPage.tsx` | The profile's local notifications; the device's preview mode and mentions in muted chats |
| `RelaysPage.tsx` | The account's NIP-65 and inbox lists, edited and published one at a time, and what is published |
| `DiagnosticsPage.tsx` | The device's answer to sharing usage and diagnostics (`useDiagnostics`) |
| `DeveloperPage.tsx`, `KeyPackages.tsx` | Developer tools, per profile: exporter status, relay connections, key packages |
| `Subpage.tsx` | A page inside a page (Key Packages, Manage Storage, a chat's storage): it takes the page header's place |
| `Scoped.tsx` | Waits for the active account's scope; another account starts the page over |
| `rules.ts` | Everything without a screen: relay checks, key package presentation, storage figures, the device's choices |

The back end is described in [network.md](network.md), [storage.md](storage.md), [push.md](push.md) and
[safety.md](safety.md) (the consent).

## Rules

- **Relays.** An address is normalised here, then classified by the back end; one that is not `allowed` refuses the whole
  change and is named in the toast. Repeats are dropped. The last relay of a list stays ("Keep at least one relay."). One
  change at a time: the controls are off while a list is published. After a failed publication the lists are read again.
- **Key packages** are a page of Developer Tools, as in White Noise. The current one is the one in the state `current`, never
  the newest by time. "Publish New Key Package" is `rotateKeyPackage`; deleting asks the relays the publication was found on.
  Refresh asks the relays (`refreshAccountKeyPackages`); opening reads only this device.
- **Notifications.** Local notifications are the account's (MDK). The preview mode (default `generic`) and mentions in muted
  chats (default on) are the device's, for every profile, kept by the back end in `notification-preferences.json`
  (`notificationPreferences`, `setNotificationPreviewMode`, `setMentionsBreakThroughMute`), which the notifications and the
  wake collector read. A write that fails keeps the choice in force and says why. A new preview mode takes away the
  notifications that wait, as White Noise's `cancelForegroundBatches`. They are inert while the profile's notifications are
  off, or a phone does not let the app notify. This build has no push, so no push row is offered. On a phone the system's
  permission is shown above: **Allow Notifications** while nobody was asked, **Open Settings** after a refusal
  ([notifications.md](notifications.md#asking-to-notify)).
- **Storage.** Every read belongs to the listing it started in; a change runs alone and starts every listing over. A shorter
  time to keep media asks first and says what it removed; a longer one says nothing unless it removed something. "Remove
  older" takes the start of the day the question names. Usage is read again every 15 seconds while old attachments move,
  every 2 while the database is compacted. One attachment is removed through its own reference (`attachmentLocalAssets`,
  then `controlAttachment(remove)`).
- **Diagnostics.** A failed save shows no answer as saved, and asks to try again. With sharing on, the page says that this
  build cannot share.
- **Developer tools** are on or off per profile (`developer.enabled.<account>`).

## In tests

`tests/browser/system-settings/` (its address says what is seeded) and `system-settings.spec.ts`; `system.test.tsx`,
`storageModel.test.ts` and `rules.test.ts` here.

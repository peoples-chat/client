# Relays and key packages

`core/crates/domain/src/api/network.rs` has the commands, `core/crates/domain/src/network/` their types. Every command
about an account takes the scope's id and fails with an `OpenError`.

## Relays

| Command | What it does |
| --- | --- |
| `accountRelayLists(scopeId)` | The account's two lists as they are known here: `nip65` (kind 10002) and `inbox` (kind 10050) |
| `defaultRelayLists()` | What a new account's lists have, to restore them |
| `setAccountNip65Relays(scopeId, relays)`, `setAccountInboxRelays(scopeId, relays)` | Publishes one list and answers with both |
| `classifyRelayEndpoints(endpoints)` | `allowed`, `retired`, `invalid` or `unsafe` for each, in the order asked, repeats too |
| `retiredRelayHosts()` | Hosts that are never contacted |
| `accountRelayLiveness(scopeId)` | The relays of the lists, and whether they are connected. Contacts nothing |
| `openRelayLiveness(scopeId, channel)` | The same, followed: each update is all of them |
| `reconnectRelay(scopeId, url)` | Connects again to a relay of the lists. Another address is refused |
| `relayHealth()` | All connections together, for diagnostics |

- Blanks and repeats in a list are left out. An empty list is refused (`Runtime`): check for the last relay before.
- Classify an address the user typed before publishing it.
- The relays asked first, and published to as well, are the first of these that names any: the account's remembered ones,
  its defaults, its `nip65` list, its `inbox` list, and the app's own relays. The front end does not name them.
- `lastError` is text of a relay or of the system: never show or log it.

## When the network comes back

`core/crates/domain/src/network/connectivity/` tells MDK, on every system, as White Noise does (`NotificationCoordinator.swift`,
`scheduleConnectivityCatchUp`; `NotificationNetworkRecovery.kt`):

| Signal | Where it comes from | What runs |
| --- | --- | --- |
| The network came back | Android: its network callbacks (`plugins/background/`). Desktop and iOS: the web view's word, which the page tells at the start and at each change (`networkChanged(online)`, `src/app/connectivity.ts`); a word of `true` after one of `false` is a return. Where Android tells, the page's word is no return | The outbound queue is woken (`notify_connectivity_restored`), and beside it the accounts are caught up (`catch_up_accounts`) |
| The runtime started | Desktop and iOS: each generation that reaches `running`, at launch and after the background (`RuntimeLifecycle.swift`) | Only the catch-up |

- One recovery runs at a time. Requests made meanwhile join into one; a request during a recovery starts a new one
  afterwards. A network return asked for before a recovery runs keeps its outbound wake.
- A catch-up that fails, or a runtime that does not run, is tried again after 0.5, 1 and 2 s, then given up until the next
  request. The outbound wake is best effort and tried once per recovery.

## Whether the app is offline

The band at the top of the app and the radio's marks say that the app is offline once the web view's word stayed `false`
for three seconds (`network/online.rs`, `LOSS_GRACE`): Wi-Fi roaming and waking up drop the network for a moment, and none
of that is being offline. A word of `true` ends it at once. `offline()` answers it and `offlineChanged` follows it. It is
the web view's word on every system, Android's too.

## Key packages

| Command | What it does |
| --- | --- |
| `localAccountKeyPackages(scopeId)` | Those of this device. Contacts nothing |
| `refreshAccountKeyPackages(scopeId)` | The same with those on the relays. When it fails, keep showing the local ones |
| `accountKeyPackageRelayEvents(scopeId)` | Every publication the relays have, also replaced ones |
| `rotateKeyPackage(scopeId)` | Replaces the one others invite this device with |
| `republishKeyPackage(scopeId)` | Publishes the current one again |
| `deleteAccountKeyPackage(scopeId, eventIdHex, relays)` | Asks `relays` to delete a publication |

Republishing sends the same signed event. After the current one was deleted, relays refuse it (`Runtime`): rotate instead.

The keys themselves never leave MDK. In tests: `setRelayStatus` of the fake (`src/backend/fake/network.ts`).

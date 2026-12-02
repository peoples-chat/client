# Relays and key packages

`src-tauri/src/commands/network.rs` has the commands, `src-tauri/src/network/` their types. Every command about an account
takes the scope's id and fails with an `OpenError`.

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

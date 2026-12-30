# The radio lab run

`npm run verify:radio` (#1033) runs the app's radio path against the real radios in the lab. It is separate from
`npm run verify`, which needs no hardware and never runs it. Carried over from the earlier client (`origin/main`:
`core/examples/verify_radio/`, `docs/radio-lab.md`), which Brian allowed (2026-12-03). The code is in
`core/crates/domain/examples/verify_radio/`. See [radio.md](radio.md) for the radio path itself.

```sh
npm run verify:radio               # checks every radio, then tests the first two USB radios on the air
npm run verify:radio -- --dry-run  # lists the radios it found and their firmware; sends nothing
npm run verify:radio -- --outage   # the same checks, then one chat through a relay outage (below)
npm run verify:radio -- --outage-noticed  # the same outage; the apps notice the relay's return themselves (#1042)
npm run verify:radio -- --channel  # the same checks, then one message each way on the radios' Public channel (#509)
npm run verify:radio -- --pair usb,ble    # the message tests between the first USB radio and the Bluetooth one
npm run verify:radio -- --radios R1,R3 --outage  # the outage run between two radios by label
```

It runs on macOS and Linux. It exits with 0 when all passed, 1 when something failed, 2 for a wrong argument and 130
when interrupted.

## Which radios go on the air

By default the first two USB radios in `radios.toml`. `--pair A,B` picks them by kind, `usb` or `ble`, the first of
each kind in the file's order (`--pair usb,ble` is R1 and R3 in the lab; `--pair ble,usb` has R3 send first).
`--radios L1,L2` picks them by label. Either goes with `--outage` or `--outage-noticed`, and a value may follow `=`
(`--pair=usb,ble`). A pair the lab file doesn't have fails before the lock is taken.

## The Bluetooth radio (#481)

The demo's radios are Bluetooth companion radios, so the lab run can take R3, on Bluetooth, through the Mac's Bluetooth
bridge: the launchd job `chat.peoples.factory.ble-bridge` (`~/factory/bin/ble-bridge --lab radios.toml`). The bridge
connects the radio named by `ble_name` of the radio with `role = "ble"`, and offers it on `127.0.0.1:5535` as MeshCore's
companion protocol over TCP, framed as over USB. The run connects to that port with the same link it uses for a USB
radio (`link.rs`): every frame is logged, and only the commands below get through.

To run it:

1. Check that the bridge is running and has the radio: `npm run verify:radio -- --dry-run` lists R3 as
   `R3: 127.0.0.1:5535 (Bluetooth MeshCore-… through the bridge), firmware …`.
2. `npm run verify:radio -- --pair usb,ble`, and `npm run verify:radio -- --pair usb,ble --outage`.

R3 is checked as a USB radio is: it must answer, report the firmware and public key of its entry, be on the lab preset,
and transmit at most `max_tx_power_dbm`. On any difference the run fails before anything is sent. Its clock is set like
the others'. In the message tests the second radio's link is closed for 5 s: for R3 that is the run's TCP connection
to the bridge, which the app then opens again by itself. The bridge and the radio's Bluetooth link stay as they are.

When the bridge isn't running (nothing answers on its port), or runs without its radio (it doesn't answer the greeting
within 5 s, or closes the connection), the run says so in one line, such as
`R3: the Bluetooth bridge isn't running: nothing answers on 127.0.0.1:5535 (Connection refused); skipped`, and goes
on without R3. A run whose pair includes R3 then fails with `R3 was skipped (above), so nothing went on the air between
R1 and R3`; a run that doesn't need R3 goes on. The run never starts, stops or reconfigures the bridge or the radio,
and never cycles R3's power: a radio that stops answering through the bridge fails the run.

`fake_lab_tests.rs` runs all of this against a fake radio on a TCP port standing in for the bridge: the message tests
(`a_usb_and_a_bluetooth_radio_pass_every_check_through_the_bridge`), the outage with R3 first
(`the_outage_run_goes_between_the_bluetooth_and_a_usb_radio`), R3 off the preset, no bridge, and a bridge without its
radio. Fakes without a bridge refuse to connect, so no test reaches the lab's own.

## What a run does

1. **Reads the lab file**, `~/factory/radios.toml`. Without it, the run stops before touching anything.
2. **Takes the lab lock**, `~/factory/locks/radio-lab`, and holds it until the end.
3. **Finds each USB radio** by its USB serial number. Port names such as `/dev/cu.usbmodem101` change, and are never used
   to tell radios apart. The radio with `role = "ble"` is reached through the Bluetooth bridge (above), or skipped in one
   line when the bridge doesn't reach it.
4. **Checks each radio** before anything else happens: its firmware version and public key against its entry, its
   frequency, bandwidth, spreading factor and coding rate against `[lab]`, and its transmit power against
   `max_tx_power_dbm`. All radios are checked, every difference is reported, and then the run fails. Until then only
   reading commands go to a radio: the greeting (1), the description (22) and the contacts (4).
5. **Checks that each radio still responds**, by asking for its contacts. A dry run stops before this step. A skipped
   Bluetooth radio fails the run here when the pair needs it.
6. **Sets each radio's clock** to the computer's time (command 6), and prints what it read before and after. This happens
   once every radio has passed the checks, and before anything goes on the air. A radio ignores an advert that isn't
   stamped later than the last one it took from that contact, so one whose clock is behind goes unheard. The clock isn't
   a protected setting; the MeshCore app sets it on every connect. A radio doesn't move its clock back: one that is ahead
   keeps its time, and the run says so and goes on.
7. **Lists a radio with neither a `usb_serial` nor `role = "ble"`** as not checked, and leaves it alone.

A run that isn't dry then goes on to the over-the-air tests between the first two USB radios in the file, or the pair
the command line chose.

## The over-the-air tests

`messages.rs`. Two apps, each with its own MDK runtime, account and radio path, wired as the app wires them
(`core/crates/domain/src/radio/scope.rs`), start a direct chat through a relay inside the harness. Each path pairs its radio over
USB as the app does (`pair_radio`), through ports that open the radio with the harness's own link: the radio is checked
again at every open, and every frame is logged. Each path writes its radio record, with its radio key, into the chat's
state, which the relay carries. The relay is then cut off, so only the radios can carry what follows.

Before the apps start, each radio is taken off the other's contacts (radios keep them between runs), so that only the
apps can put them back.

| Check | Passes when |
| --- | --- |
| Pairing | Each app pairs its radio on its port, connected, with the settings the radio reports, which are the lab's |
| Records | Each app has the other's current record, published: its radio and its radio key |
| Contacts | Each radio lists the other as a contact, added by its app before any advert |
| Idle, with the relay (#52) | For 90 s, neither app sends its radio a command that transmits: only app start (1), contacts (4), add or update a contact (9), next message (10), remove a contact (15), battery (20) and device query (22); none logs a transmission |
| Reach | Once the relay counts as gone, each chat is reachable by radio before anything was heard from the other radio |
| Idle, without the relay (#52) | The same for 90 s more, while each chat is reachable by radio |
| Heard | Each app records when it hears the other radio's advert |
| Messages | A message each way goes by radio, arrives in the other app's radio store under MDK's id, and is confirmed within 60 s, with at most one retry |
| Reconnecting | The second radio's serial port is closed for 5 s; the app sees it gone, opens it again by itself, and the next message arrives |

The times to arrive and to be confirmed are printed, with the radio's own estimate.

**What goes on the air:** one zero-hop advert from each radio (sent again up to twice if not heard), three short messages,
any retry, and the radios' own confirmations. All at the lab preset's 2 dBm. The apps' links are checked every 10 s
(battery, 20), as a Bluetooth link is, so that the idle phases include the checks.

**When an advert isn't reported** after three tries, the run fails, and says what the sender's clock reads, the advert time
the other radio holds for it, and the computer's time. No message is sent instead.

**Closing the port isn't a power cycle.** The radio keeps running. The harness closes the port, tells the app the link
ended, and hides the port until it "plugs it in" again.

`npm run test:rust` runs the same tests against two fake radios (`fake_lab_tests.rs`), and the checks, the lock and the
power cycling against smaller fakes (`tests.rs`).

## The outage run

`--outage` (#49), `outage.rs`: the bench version of losing the internet in the middle of a chat. The radio checks, the
lock, the frame log, the two apps, the pairing, the records and the contacts are those above; then, in place of the
over-the-air tests, one direct chat goes through a relay outage. Every text is sent as the app sends it: MDK's
`submit_text`, then the radio path's `after_submit`, which picks the relay, the radio or waiting. The relay is the
harness's own, on this computer, and goes offline with `TestRelay::set_offline`; no public relay is used.

| Step | Passes when |
| --- | --- |
| 1. Both online | A text from the first app reaches the second by the relay; neither path logs a transmission, and the frame log has no send-text command (2) to either radio |
| 2. Relay offline | Both chats become reachable by radio. The first app sends two texts, a second apart; each arrives and is confirmed as in the message tests, and the second app's timeline (MDK's rows with the radio's laid over them, #1030) has both once, in order, each its own row marked as received by radio |
| 3. The answer | The second app answers by radio, the same way; the first app's timeline has it once, marked as by radio |
| 5. A mention, offline | A text with a mention waits (`after_submit` says so): its id has a tag a packet can't carry ([radio.md](radio.md), #1025). No send-text command goes to a radio, and the other app hasn't got it |
| 4. Relay back | Each app tells MDK, as on the network's return (`notify_connectivity_restored`, then `catch_up_accounts`). The relay copies of the three radio texts and the waiting mention arrive. In both timelines each message is there once, as MDK's row, at its sender's time; the radio texts keep their marks (the sender's as confirmed), the relay's own texts have none, and the radio store has dropped the received texts |

Step 5 is sent before step 4, as it must go while the relay is away. The run prints the times: a radio text's arrival
and confirmation after the send, with the radio's estimate, as in the message tests; each relay copy's arrival after the
relay came back; and the mention's arrival after its send.

**What goes on the air:** three short texts (two from the first radio, one from the second), any retry, and the radios'
confirmations. No advert: the apps put the contacts on the radios from the records, and a text to a contact without a
known route floods, which a radio in direct range hears.

**The relay's return is told to MDK** by the run, as the app's connectivity recovery (`core/crates/domain/src/network/connectivity/`) does
when the system reports the network back.

**`--outage-noticed`** (#1042) runs the same outage, but at step 4 the run tells MDK nothing, as when a relay comes back
while the network stayed up. Each app's radio path notices the relay in MDK's relay liveness and runs the app's recovery
(in the run, the same two calls); step 4 passes when both apps noticed it, and the four relay copies arrived, within 15 s
of the relay's return. The run prints when each app noticed it. See [radio.md](radio.md#the-relays-return-1042).

**`--channel`** (#509) runs the checks, then, instead of the message tests, reads each radio's channels (`GET_CHANNEL`,
31, for each slot the radio has; `SET_CHANNEL`, 32, stays refused) and finds "Public" on both. The first radio sends
`peoples.chat lab check <seconds>` on it (`SEND_CHANNEL_TXT_MSG`, 3), and the run waits up to a minute for the second
radio to hear it on its own Public slot with the sender's name in front; then the same the other way. No app, relay or
MDK: the channels are the radio's. Anyone on the lab preset with the Public key hears the two messages.
`the_channel_check_sends_one_message_each_way_on_public` runs it against two fake radios.

`fake_lab_tests.rs` runs the outage against two fake radios in `npm run test:rust`
(`one_chat_survives_a_relay_outage_over_two_radios`, and `the_apps_notice_the_relays_return_without_being_told` for
`--outage-noticed`), and a run whose first radio text is lost twice fails before the relay comes back.

## The lab file

```toml
[lab]
preset = "private-test"
frequency_mhz = 869.850
bandwidth_khz = 62.5
spreading_factor = 7
coding_rate = 5
max_tx_power_dbm = 2
bridge_port = 5535             # optional: where the Bluetooth bridge listens on 127.0.0.1; 5535 when not given

[[radio]]
label = "R1"
usb_serial = "0123456789ABCDEF"
firmware = "v1.18.0-81dbae5"   # exactly as the radio reports it
public_key = "abcd…"           # optional; all 64 hex digits, checked when given
hub_port = "1-1.4:2"           # optional: <hub location>:<port>, as uhubctl names them

[[radio]]
label = "R3"
role = "ble"                   # reached through the Bluetooth bridge; at most one radio has it
ble_name = "MeshCore-…"        # the radio the bridge connects
firmware = "v1.18.0-81dbae5"
public_key = "4470…"
```

Other fields are ignored (other roles, such as `"usb-a"`, only name a radio's part). A `hub_port` in angle brackets,
such as `"<none: …>"`, means there is none.

| Environment variable | Default |
| --- | --- |
| `RADIOS_TOML` | `~/factory/radios.toml` |
| `RADIO_LAB_LOCK` | `~/factory/locks/radio-lab` |
| `RADIO_LOG_DIR` | `.factory/radio/` in the repository |
| `UHUBCTL` | `uhubctl` on the `PATH` |

## The lock

The lock is a file that exists while a run holds it. It names the process and when it started. It is created in one step,
so two runs can't both get it, and it is removed after success, failure, a panic, Ctrl-C, SIGTERM and SIGHUP.

A process that is killed outright (SIGKILL, power loss) leaves it behind. The next run doesn't take it over: it fails, says
that the lock is stale, and a person removes the file once sure that no one is using the radios.

Anything else that uses the radios must take the same lock the same way: create the file, and fail if it exists.

## A radio that stops responding

A radio that doesn't answer, or is no longer on USB, gets its power cycled once: `uhubctl -l <location> -p <port> -a cycle
-d 3`. The run then waits up to 60 seconds for it, and checks it again as in step 4. Without a `hub_port`, the run fails
and says to restart the radio by hand: the lab's hub has no per-port power switching today. A dry run never cycles power.
A radio with the wrong firmware or settings, or a port that another program holds, is never cycled either.

## What the harness never does

It never changes a radio's firmware, frequency, preset or power, and never starts, stops or reconfigures the Bluetooth
bridge. Every frame to a radio, on USB or through the bridge, goes through the harness's own link (`link.rs`), which
lets only these companion commands through: app start (1), send text (2), contacts (4),
time (5), set time (6), advert (7), add or update a contact (9), next message (10), reset path (13), remove a contact
(15), battery (20) and device query (22). Anything else is refused and logged as `blocked`.

The over-the-air tests remove the two radios' entries for each other, and the apps add them again. No other contact is
touched.

## The frame log

Each run writes `frames-<unix ms>-<pid>.jsonl`: one line for every frame to or from a radio, in order.

```json
{"at_ms":1795700000000,"dir":"to_radio","frame":"16…","radio":"R1"}
```

- `dir` is `to_radio`, `from_radio`, or `blocked` for a command the harness refused to send.
- `frame` is the companion frame in hex, without the serial link's start byte and length. A `from_radio` frame can be
  handed to meshcore-rs's `MessageReader::handle_rx` as it is.
- The radio's Bluetooth PIN, channel secrets and every position (the radio's own, its contacts' and those in adverts
  heard) are zeroed. Lengths don't change.

A log still holds public keys, contact names and message packets. Look at it before committing or publishing it.

## Runs

| Date | Radios | Result |
| --- | --- | --- |
| 2026-12-04 | R1 and R2, Seeed Wio Tracker L1, firmware v1.18.0-81dbae5, private-test preset at 2 dBm | Passed. Both clocks were a few seconds ahead and left alone. Each advert was heard at the first try. Messages arrived after 0.4–0.5 s and were confirmed after 0.7–0.8 s, with no retry; the radio estimated 5.5 s (2.6 s after the reconnect). R2 was back 1.1 s after its port returned. |
| 2026-12-04 (#52) | R1 and R2, as above | Passed, with the idle phases: 90 s with the relay and 90 s without it, 11 to 17 commands to each radio (9 link checks), none that transmits. Over the whole run the apps sent `SEND_TXT_MSG` (2) three times, for the three messages, with no retry, and `SEND_SELF_ADVERT` (7) once per radio, for the adverts check. |
| 2026-12-04 (#49) | The same, `--outage`, twice in a row | Passed both times. Online, the text arrived by the relay after 1.0 s and no text went to a radio. The chats were reachable by radio 10.0 s after the relay went (`DOWN_AFTER`). The three radio texts arrived after 0.4–0.5 s and were confirmed after 0.7–0.9 s, with no retry (the radio estimated 6.4 s for the first, 3.0 s after). The mention waited. Once the relay was back, the chats were on the internet again after 5.0 and 0.5 s; the relay copies to the second app arrived after 5.3 and 0.8 s, the reply's to the first after 10.4 and 5.9 s, and the mention 12.4 and 7.9 s after it was sent. Each message once, at its sender's time, with its radio mark |
| 2026-12-05 (#1042) | The same, `--outage-noticed`, twice in a row | Passed both times, with nothing told to MDK when the relay came back. Both apps noticed the relay's return after 0.3 s in the first run and 4.9 s in the second (MDK tries again every 5 s), and their chats were on the internet again then. The relay copies to the second app and the mention arrived after 0.4 and 5.2 s; the reply's copy to the first app after 5.8 and 9.8 s, as slow as with the run's call in #49 (10.4 and 5.9 s). The radio texts went as in #49: arrived after 0.4–0.5 s, confirmed after 0.7–0.9 s, no retry |

The Bluetooth radio through the bridge (#481) waits for its first run on R1 and R3, when R3 is back in the lab.

**Left out of the earlier harness:** the path spike and the adverts listen
(measurements of the earlier client, not of this app), and saving a run's frames as fixtures for the fake radio.

# The radio lab run

`npm run verify:radio` (#1033) runs the app's radio path against the real radios in the lab. It is separate from
`npm run verify`, which needs no hardware and never runs it. Carried over from the earlier client (`origin/main`:
`core/examples/verify_radio/`, `docs/radio-lab.md`), which Brian allowed (2026-12-03). The code is in
`src-tauri/examples/verify_radio/`. See [radio.md](radio.md) for the radio path itself.

```sh
npm run verify:radio               # checks every radio, then tests the first two USB radios on the air
npm run verify:radio -- --dry-run  # lists the radios it found and their firmware; sends nothing
```

It runs on macOS and Linux. It exits with 0 when all passed, 1 when something failed, 2 for a wrong argument and 130
when interrupted.

## What a run does

1. **Reads the lab file**, `~/factory/radios.toml`. Without it, the run stops before touching anything.
2. **Takes the lab lock**, `~/factory/locks/radio-lab`, and holds it until the end.
3. **Finds each USB radio** by its USB serial number. Port names such as `/dev/cu.usbmodem101` change, and are never used
   to tell radios apart.
4. **Checks each radio** before anything else happens: its firmware version and public key against its entry, its
   frequency, bandwidth, spreading factor and coding rate against `[lab]`, and its transmit power against
   `max_tx_power_dbm`. All radios are checked, every difference is reported, and then the run fails. Until then only
   reading commands go to a radio: the greeting (1), the description (22) and the contacts (4).
5. **Checks that each radio still responds**, by asking for its contacts. A dry run stops before this step.
6. **Sets each radio's clock** to the computer's time (command 6), and prints what it read before and after. This happens
   once every radio has passed the checks, and before anything goes on the air. A radio ignores an advert that isn't
   stamped later than the last one it took from that contact, so one whose clock is behind goes unheard. The clock isn't
   a protected setting; the MeshCore app sets it on every connect. A radio doesn't move its clock back: one that is ahead
   keeps its time, and the run says so and goes on.
7. **Lists a radio without a `usb_serial`** (R3, on Bluetooth) as not checked, and leaves it alone. Bluetooth comes with
   P21.

A run that isn't dry then goes on to the over-the-air tests between the first two USB radios in the file.

## The over-the-air tests

`messages.rs`. Two apps, each with its own MDK runtime, account and radio path, wired as the app wires them
(`src-tauri/src/radio/scope.rs`), start a direct chat through a relay inside the harness. Each path pairs its radio over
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

## The lab file

```toml
[lab]
preset = "private-test"
frequency_mhz = 869.850
bandwidth_khz = 62.5
spreading_factor = 7
coding_rate = 5
max_tx_power_dbm = 2

[[radio]]
label = "R1"
usb_serial = "0123456789ABCDEF"
firmware = "v1.18.0-81dbae5"   # exactly as the radio reports it
public_key = "abcd…"           # optional; all 64 hex digits, checked when given
hub_port = "1-1.4:2"           # optional: <hub location>:<port>, as uhubctl names them
```

Other fields are ignored. A `hub_port` in angle brackets, such as `"<none: …>"`, means there is none.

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

It never changes a radio's firmware, frequency, preset or power. Every frame to a USB radio goes through the harness's own
serial link (`link.rs`), which lets only these companion commands through: app start (1), send text (2), contacts (4),
time (5), set time (6), advert (7), add or update a contact (9), next message (10), reset path (13), remove a contact
(15), battery (20) and device query (22). Anything else is refused and logged as `blocked`.

The over-the-air tests remove the two USB radios' entries for each other, and the apps add them again. No other contact is
touched.

## The frame log

Each run writes `frames-<unix ms>-<pid>.jsonl`: one line for every frame to or from a USB radio, in order.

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

**Left out of the earlier harness:** the Bluetooth radio through the bridge (P21), the path spike and the adverts listen
(measurements of the earlier client, not of this app), and saving a run's frames as fixtures for the fake radio.

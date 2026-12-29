# Spike #549: peoples.chat as an add-on on a MeshCore radio

Reading messages, answering with a preset and sending one's position from the radio itself, while the phone is not there.
The code is in [`firmware/meshcore-addon`](../../firmware/meshcore-addon). Nothing in the app uses it yet, and **it has
not run on a radio**: it compiles for three, and its core is tested on a computer.

**In short**

- **It can be an add-on.** It builds beside MeshCore's companion firmware (v1.19.0, `0ec90837`) with none of MeshCore's
  files changed. By design the app, stock MeshCore apps and the radio's own screens keep working as before.
- **It is not a plug-in to install on its own.** These radios run one firmware image, so it is still flashed as one. What
  "add-on" buys is that a new MeshCore version is a new pin, not a merge.
- **The radio gets no account.** It holds radio keys for at most 8 direct chats, lent by the phone. Someone who takes it
  can read and send radio messages in those chats until the keys are replaced. They don't get the account.
- **It carries over.** The same source builds for the Seeed Wio Tracker L1, the GAT562 Mesh Tracker Pro (another maker,
  same chip) and the Heltec V3 (ESP32). A radio like the first two costs four lines of configuration.
- **The app's side is still to be built**, and one part needs MDK: see [What the app needs](#what-the-app-needs).

## How it attaches

| Where | What the add-on does there | How |
| --- | --- | --- |
| `setup`, `UITask::loop` | Starts after the firmware; takes the screen while its panel is open | The linker's `--wrap` |
| `MeshEventListener` | Shows the app's sealed packets as text on the firmware's own message screen | `setListener`, passing everything else on |
| `BaseSerialInterface` | Answers the app's frames over any link the radio has | `startInterface`, passing everything else on |
| Joystick up, unused by the companion firmware | Opens the panel: a chat, "Send my location", four presets | Buttons of its own |

- **The app still gets what the radio received.** The radio's queue for the phone is not touched: each packet is
  collected later as it came, for the app to open as it does today. The queue is in memory, so switching the radio off
  loses it. That is MeshCore's behaviour now, but it matters more here.
- **Commands come only from the connected phone or computer**, not over the mesh. MeshCore's text commands were not used
  because a contact allowed to run them could.
- **`--wrap` is the weak part.** It depends on two function names. If MeshCore renames one, the build fails or the
  add-on stays silent, so a new pin must be checked for both.

## What the phone lends

- **For each chat:** the contact's name and radio address, the contact's radio key, and this member's own radio key with
  a **range of counters**. Two packets with one key and counter would give both texts away, so the phone sets a range
  aside and never uses it. The radio stores each counter as used before it seals, and refuses a range that goes back.
- **The range has to be renewed whenever the phone sends by radio.** The receiver drops counters 64 or more below the
  highest it has seen, so after the phone sends with a counter above the range, the radio's messages could be dropped
  silently.
- **What the radio sent** waits for the phone: the last 16 messages, with time, counter and whether they were confirmed.
- **Frames** start with `0xF5`, a number MeshCore hasn't assigned. Stock firmware answers with an error, which tells the
  app that there is no add-on. `core/chats.h` lists the frames.

## What the app needs

1. **Lending, renewing and taking back**, in `src-tauri/src/radio/store.rs` (`take_counter`) and the pairing screens.
2. **A sender that tries radio when a message isn't received.** Assumed here. Today `route` (`reach.rs`) uses radio only
   when the sender itself has no relay, so a contact who is online never reaches the radio.
3. **Messages sent from the radio, in the chat's history.** The relay copy needs the original time to get the same id.
   MDK v0.22.0's `submit_text` takes no time (`crates/marmot-app/src/runtime/local_submissions.rs`), so publishing these
   today would show them twice at the contact. MDK would have to allow it, or the app keeps them as radio-only.
4. **Keys that change while the radio is away.** When the chat gets a new radio key, the lent one stops working after 10
   minutes, and the radio can't know.

## Not solved

- **Keys lie unencrypted in the radio's flash.** Whoever has the radio may read them out, so taking a lost radio out of
  use has to mean a new key in each chat. There is no PIN on the screen.
- **The clock.** A radio without a battery-backed clock doesn't know the time after a restart until GPS or the phone sets
  it. The panel then refuses to send.
- **One contact radio per chat, one key per side.** A contact with two radios, or a key replaced minutes ago, is not
  handled.
- **Radios with one button** (Heltec V3) show messages but have no panel.
- **An independent security review**, which the radio format needs anyway, should cover lending keys.

## Working with MeshCore and the makers

- **What to ask MeshCore for:** an official way to do what `--wrap` does (a start hook and a way to add a screen), and a
  frame code for add-ons. Its CONTRIBUTING asks for an issue first for features, small changes, and a person who has read
  every line. So a person should open it, once this has run on a radio.
- **What to offer a maker** such as Seeed: a build of the stock firmware plus this, for their radio.
- **The licence will come up.** MeshCore is MIT; this is AGPL-3.0, like the app, so a combined build would be under the
  AGPL. The add-on is new code, not translated from White Noise, so its authors could choose MIT for it.

## Questions

1. Is a firmware add-on acceptable, given "stock radio firmware before custom parts"? The app keeps working with stock
   firmware either way.
2. MIT for `firmware/meshcore-addon`?
3. May the app lend a chat's radio key to a radio before the security review?

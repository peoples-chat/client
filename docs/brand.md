# Brand guide: how peoples.chat looks, moves and speaks

For whoever, or whatever, changes the interface. Read it before you add or change anything a person sees. It says what to
keep and why; the values are in the code, which it points to. `src/styles/brand.test.ts` checks what a test can check.

The interactive mockup is the benchmark for how it should feel: https://board.9up.games/mockup/P1Yu9QbfR04bp8ei2P3w5qcK/

## The idea

People who hold hands. peoples.chat belongs to the people who use it, and keeps working when the internet does not, because
neighbours pass a message on. So the look is **togetherness, made by hand**: linocut prints and cut paper, warm and calm.

It is about each other, never about the threat. No shields, hackers, storms, spies or dark drama. The app is **resilient**,
never "invincible" or "unbreakable".

When in doubt, choose the simpler and quieter. The charm is in the edges and the drawings, not in decoration.

## Seven rules that are never broken

1. **Marks are there or not.** Nothing is see-through: no `opacity` between 0 and 1, no translucent colours, no gradients, no
   blur, no glass. Something fades by getting *smaller or slimmer*, and what matters less is smaller, not paler.
   A pale tint counts as see-through too: the open chat is printed in the full ink of its header.
   The one exception is a real thing that lies on the page: see Objects.
2. **Nothing textured behind words.** Texture is on edges and in drawings. Only the page's own grain (`print.css`) lies over
   everything, and it is too faint to see while reading. The pattern of a chat's page is around the messages, never behind words.
3. **What comes to you is paper. What you do is ink.** Paper has a cut edge and a short shadow. Ink has a worn edge and no
   shadow. Never both, never neither: no surface has a machine's straight edge or round corner, the row under the pointer included.
4. **Colour says where you are** (below). It is never decoration.
5. **Yellow and black belong to the radio.** Nowhere else, stamps included. The one exception is a button that is pressed in
   a call (muted, for example): it is black.
6. **Warm, never cold.** No blue, no grey, no pure white or black. Use the tokens.
7. **Text is easy to read.** Reading text is Peoples Text, in the text colour, at a size from the tokens.

## Colour

All colours are tokens in `src/styles/tokens.css`. Never write a colour in a feature's own CSS or TSX.

| Where | Colour | Token |
|---|---|---|
| Hello: the first button, unread, calls, sending in a chat of two | raspberry | `--color-hello`, `--color-action` |
| A chat between two, links, titles, the app's own things | plum | `--color-primary`, `--color-link` |
| A group and everything in it | moss green | `--color-leaf`; set by `data-tone="group"` |
| Radio: no internet, messages go from hand to hand | yellow on black | `--color-radio`, `--color-night`; set by `data-radio`, `data-tone="radio"` |
| Sparks, rings, stripes: only in drawings and patterns | orange | `--color-spark` |
| The page, and what lies on it | paper | `--color-bg`, `--color-surface-raised`, `--color-field` |

- Use the **role**, not the colour: `--color-action` turns green in a group and yellow on radio by itself. A component that
  names `--color-hello` there stays raspberry, which is wrong.
- One loud colour per screen, and one primary button. A second button is paper.
- Full raspberry is for buttons, badges and whole screens of welcome and calls, not behind messages.
- Raspberry (`#bf2f55`), not red: a pure red looks like an alarm. Red is only for what went wrong or can’t be undone
  (`--color-danger`).
- Greens lean to yellow, as moss (`#5f7424`) does. A cool or blue green stands out from the rest.
- The one yellow that is not the radio is the edge of the small stamp on an invitation letter (`--color-stamp`).
- Dark mode is warm brown-black, with the same roles. Both dark blocks in `tokens.css` must stay the same.

## Paper and ink: how to make a surface

Use the components in `src/ui` first (`Button`, `IconButton`, `InfoCard`, `Sheet`, `TextField`, `ListRow`, `Avatar`, `Icon`…).
They have the look already. Make a new surface only when none fits. Then, in `src/styles/print.css`:

1. Add its class to the three face lists at the top (`position`, `::before`, the fill under the face).
2. Paper: add it to the paper mask list and to the shadow list. Ink: to an ink mask list.
3. Add it to the lists in the `@supports not (-webkit-mask-box-image…)` block. Firefox has no such mask; forget this and the
   edge is ruler-straight there.
4. In the feature's CSS set `--face: var(--color-…)`. **Do not set `background`**: the face is painted from `--face`.

A small thing that only needs an inky shape can have the class `face` and a `--face`.

Edges fray by a few pixels: fine and tight, like ink that wore off. Not wobbly, not grungy, not a clean halftone. The masks are
made by `node design/print/edges.ts`; do not draw new ones by hand.

Nothing may reach outside its box to the right or below, or the page scrolls. Shadows are `box-shadow` or `--lift`.

No scrim: a sheet does not darken what is behind it.

## The page of a chat

- The page has a pattern that says where you are, as the colours do: **half moons** between two people, **meadow** in a group,
  **rain** on radio. It is one solid ink a shade off the page (`--color-ground`), its marks at their slimmest. Do not make it
  stronger: it should only be noticed when it moves.
- Where a message lands a wave runs out from its outline: the marks grow a little and shrink again. Far away is smaller, not fainter.
- Paper, ink, grain and messages are **one sheet**. They scroll and glide together (`src/features/conversation/page/`).

## Objects

Some things are not prints but real: the **stamp** that prints what a person sends, and the **polaroids** that photos are.
Only these are lit, shaded, turned in depth and out of focus. They are what they look like, so:

- They keep their real shape. A polaroid is 88 by 107 mm with a square picture, wherever it is; the whole picture is in the viewer.
- They lie on top of the paper, so they have no paper grain. On radio a polaroid has a black frame.
- One light, from above. A shine is only on what is turned, never on what lies still.
- What a photo says (who, the words, the time) stands on its card. Longer words, a link or a quote are in a bubble below it.
- Their look is in `src/styles/objects.css` and in pictures made beforehand (`src/styles/objects/`), never worked out while they move.
- Nothing else becomes an object because it can. A new one is something people have held in their hands.

## Type

- **Peoples Cut** (`--font-title`): titles, names at the top, large buttons, the wordmark. Never under about 19 px, never in
  running text, never in capitals. Titles that are cut are listed at the end of `print.css`, or have the class `title-cut`.
- **Peoples Text** (`--font-family`): everything else. 400 to 800; emphasis is weight, not colour or italics.
- Sizes are the `--text-*` tokens, in `--rem`, so that text follows the system's text size. No `px`.
- A title that wraps gets `text-wrap: balance`: no single word alone on a line.
- Both fonts are made in `design/print/` and are in the app. Load nothing from the network.

## People, stamps, marks and icons

- **A person without a picture** has a round seal; **a group** has a square postage stamp with teeth. Never the other way
  round, and never initials. Always `Avatar`: it picks pattern and ink from the key (`src/ui/stamp.ts`).
- Stamp inks are green, raspberry, plum and orange. Eight patterns. Not yellow, not black.
- **The people** holding hands (`src/ui/art/`) are the brand. Plain cut-out figures of different heights, one arm up and the
  other down, following one wave through all the hands. No faces, clothes, hair or gender. Two is a chat, more is a group,
  black ones are the volunteers' radios. Draw them with `drawChain`, never anew.
- **The gouge mark** (`gouge` and `mark` in `cut.ts`) is the smallest thing we have: a short, pointed cut. Use it wherever
  another app has bars, dots or a dashed line: sound waves, the typing bubble, the line at new messages, votes not cast.
- **Icons** are solid, hand-cut, one colour: `Icon`. A new one is drawn in `design/print/icons.ts` and made with
  `node design/print/icons.ts`. Never an outline icon, an icon library or an emoji as an icon.
- **An invitation is a letter**: an envelope with a striped edge, the sender's picture or seal, "Ava wants to be on your
  wavelength", the code in lino, a stamp. The words are true for friends old and new. Never write them in the name of somebody
  who did not send it, and leave the sender's address off. The code must stay scannable; a test reads it with the app's own
  scanner. Do not make its marks thinner.
- The app icon has **three** people. Two alone, on raspberry, look like a couple, and like a dating app. It is made by
  `node design/print/logo.ts` and `npm run icons`.
- The logo is `Logo`. Do not redraw it, tilt it, recolour it or put it on a pattern.
- Where the people and the name stand together, **the small letters (e, o, s) are exactly a third as high as the people**. Side by
  side, they stand in the people's middle third. `.link-welcome-brand` in `link.css` shows how.

## Movement

- It moves like paper and people: slides, a wave through the arms, a small overshoot that settles. No fades, no glow, no
  spinning, no bouncing for its own sake.
- A new message: the chat glides up to make room, and only then does the message come. **What comes to you is rolled on like a
  sticker**, from the sender's corner. **What you send is stamped**, in one swing. A photo is put down. Nothing else moves
  meanwhile. Several at once, or while the reader is further up, are simply there.
- Quick to answer: 120 to 250 ms. One thing moves at a time, and it never makes anyone wait.
- A notification nobody asked for may take its time: it slides in from above in 400 ms and out again in 300. It never pops.
- Header, content and footer move together. Nothing jumps when a transition ends.
- Joy where something good happens: a connection made, a vote cast. Not on routine presses.
- The radio takes over under a sheet that slides over the screen (`src/features/radio/veil.ts`). Anything new that looks
  different on radio must change *while it is covered*: read the radio with `useChatRadio` or `useRadioNight`.
- With reduced motion everything stands still, and still says the same.
- Moving drawings use `LiveArt`, which stops when it is not seen.

## Words

Write as one neighbour to another. Short, warm, plain, and true.

| Say | Not |
|---|---|
| I'm new here | Create account |
| Nice to meet you | Set up your profile |
| It's better with your people | Invite contacts to get started |
| Internet's out. Radio's on! | Network unavailable: fallback mode active |
| Ask everyone something | Create poll |
| 4 people | 4 members |

- "You" and "your people", never "users", "contacts database" or "clients".
- Say what happens and what to do. No jargon: relay, node, protocol and key only where a person needs them, under Advanced.
- An error is calm, blames nobody, and says the next step.
- One exclamation mark at most, and only when it is good news. No emoji in the app's own words.
- Never promise more than is true about privacy or the radio.
- Example names and messages sound like real people: "who's got the tent??", not "Hello, this is a test message".
- All text goes through `src/i18n`, English first. Danish is a real translation in the same tone, not word for word.

## Before you say it is done

1. Look at it at 390 and 1280 px, in light and dark, and if it is in a chat also **in a group and on radio**. Then once in
   Firefox at ordinary resolution.
2. Hold it beside the nearest screen that exists, and beside the mockup. It should look as if the same hand cut it.
3. Ask: is anything see-through? Is there a second loud colour? Is yellow used off the radio? Is there texture behind words?
   Does it have a name for screen readers, and 44 px to press?
4. `npx vitest run src/styles` passes. If `brand.test.ts` fails, change the design, not the test. Its list of leftovers is of
   old places, most of them over photos and video. It only gets shorter; do not copy from them.

If the app has to do something this guide has no answer for, take the plainest thing in it: paper, plum, Peoples Text, one
raspberry button. Say in the PR that it was new, so that a person can look.

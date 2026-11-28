// What a chat shows for a message: one the app can't render yet (#123), and one its sender edited
// or deleted, or that never reached the chat (#122). Rendered to markup, without a browser.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Message } from "../core/types";
import { MessageBubble, MessageList } from "./MessageList";
import { messageSummary, quoteSummary } from "./messageContent";

const message = (id: string, extra: Partial<Message> = {}): Message => ({
  id,
  direction: "in",
  text: `Text of ${id}`,
  sentAt: 1_795_300_000_000,
  transport: "internet",
  ...extra,
});

/** A message without text, changed by `extra`. */
const unshown = (extra: Partial<Message>): Message => message("m1", { text: "", ...extra });

/** The bubble as static HTML. The tests run without a DOM, so they read it by `data-testid`. */
function render(shown: Message): string {
  return renderToStaticMarkup(<MessageBubble message={shown} contactName="Bea Holm" />);
}

const decode = (text: string) =>
  text.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Each element with `data-testid="id"`: its text, or the value of `attribute`. */
function byTestId(html: string, id: string, attribute?: string): string[] {
  const found: string[] = [];
  const opening = new RegExp(`<([a-z]+)([^>]*)data-testid="${id}"([^>]*)>`, "g");
  for (const match of html.matchAll(opening)) {
    if (attribute) {
      const value = new RegExp(`${attribute}="([^"]*)"`).exec(match[2] + match[3]);
      found.push(decode(value?.[1] ?? ""));
      continue;
    }
    // Find the element's end: its own closing tag, counting nested ones of the same name.
    const tag = match[1];
    const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
    tags.lastIndex = match.index + match[0].length;
    let depth = 1;
    let end = html.length;
    for (const next of html.matchAll(tags)) {
      if (next.index < tags.lastIndex) continue;
      depth += next[1] ? -1 : 1;
      if (depth === 0) {
        end = next.index;
        break;
      }
    }
    found.push(decode(html.slice(match.index + match[0].length, end).replace(/<[^>]*>/g, "")));
  }
  return found;
}

describe("issue 123: messages the app can't show", () => {
  it("names a photo and shows its caption", () => {
    const shown = render(unshown({ placeholder: "photo", text: "The view from the hill" }));
    expect(byTestId(shown, "message-placeholder")).toEqual(["Photopeoples.chat can't show this yet"]);
    expect(byTestId(shown, "message-text")).toEqual(["The view from the hill"]);
  });

  it("names stickers, polls and unknown messages, without empty text", () => {
    for (const [placeholder, label] of [
      ["sticker", "Sticker"],
      ["poll", "Poll"],
      ["unsupported", "Unsupported message"],
    ] as const) {
      const shown = render(unshown({ placeholder }));
      expect(byTestId(shown, "message-placeholder")[0]).toContain(label);
      expect(byTestId(shown, "message-text")).toEqual([]);
    }
  });

  it("shows a chat event as a line, not a bubble", () => {
    const shown = render(unshown({ placeholder: "chatEvent", text: "Bea left the chat" }));
    expect(byTestId(shown, "message-chat-event")).toEqual(["Bea left the chat"]);
    expect(byTestId(shown, "message-m1")).toEqual([]);
  });

  it("shows reactions on their message, with a count", () => {
    const shown = render(
      unshown({
        text: "Shall we meet?",
        direction: "out",
        delivery: "sent",
        reactions: [
          { emoji: "❤️", count: 2, mine: true },
          { emoji: "👍", count: 1, mine: false },
        ],
      }),
    );
    expect(byTestId(shown, "message-reaction")).toEqual(["❤️2", "👍1"]);
    expect(byTestId(shown, "message-reaction", "aria-label")).toEqual(["You and 1 more reacted with ❤️", "1 person reacted with 👍"]);
  });

  it("shows the quote a reply answers, and says when it is not available", () => {
    const mine = render(
      unshown({ text: "Three works", replyTo: { messageId: "m0", direction: "out", text: "Shall we meet at three?" } }),
    );
    expect(byTestId(mine, "message-quote")).toEqual(["YouShall we meet at three?"]);
    expect(byTestId(mine, "message-text")).toEqual(["Three works"]);

    const theirs = render(unshown({ text: "Nice", replyTo: { messageId: "m0", direction: "in", text: "", placeholder: "photo" } }));
    expect(byTestId(theirs, "message-quote")).toEqual(["Bea HolmPhoto"]);

    const gone = render(unshown({ text: "What?", replyTo: { messageId: "m0", text: "" } }));
    expect(byTestId(gone, "message-quote")).toEqual(["Message not available"]);
  });

  it("doesn't credit the contact with a quote in a group chat, where anyone can have written it", () => {
    const reply = unshown({
      text: "Agreed",
      sender: { publicKey: "c".repeat(64), name: "Cy Berg" },
      replyTo: { messageId: "m0", direction: "in", text: "Shall we meet?" },
    });
    const shown = renderToStaticMarkup(<MessageBubble message={reply} />);
    expect(byTestId(shown, "message-sender")).toEqual(["Cy Berg"]);
    expect(byTestId(shown, "message-quote-author")).toEqual([]);
    expect(byTestId(shown, "message-quote")).toEqual(["Shall we meet?"]);
  });

  it("sums a message up in one line for the chat list", () => {
    expect(messageSummary(unshown({ text: "Hello" }))).toBe("Hello");
    expect(messageSummary(unshown({ placeholder: "photo", text: "Look" }))).toBe("Photo: Look");
    expect(messageSummary(unshown({ placeholder: "sticker" }))).toBe("Sticker");
    expect(messageSummary(unshown({ placeholder: "chatEvent", text: "" }))).toBe("Chat update");
    expect(messageSummary(unshown({ deleted: true }))).toBe("This message was deleted.");
    expect(quoteSummary({ messageId: "m0", text: "" })).toBe("Message not available");
  });
});

/** The markup of a chat with the one message `shown`. */
function rendered(shown: Message): string {
  const html = renderToStaticMarkup(<MessageList messages={[shown]} />);
  expect(html).toContain(`data-testid="message-${shown.id}"`);
  return html;
}

describe("issue 122: MessageList", () => {
  it("shows an edited message with its new text and an edited mark", () => {
    const html = rendered(message("m1", { text: "Meet at the new mill", edited: true }));
    expect(html).toContain('data-state="edited"');
    expect(html).toContain("Meet at the new mill");
    expect(html).toContain('data-testid="message-edited"');
  });

  it("shows a deleted message as deleted, without text or an edited mark", () => {
    const html = rendered(message("m1", { text: "", deleted: true, edited: true }));
    expect(html).toContain('data-state="deleted"');
    expect(html).toContain("This message was deleted.");
    expect(html).not.toContain('data-testid="message-edited"');
  });

  it("shows a withdrawn message of the user's as not delivered, not as sent", () => {
    const html = rendered(message("m1", { direction: "out", delivery: "sent", withdrawn: true, text: "See you there." }));
    expect(html).toContain('data-state="withdrawn"');
    expect(html).toContain("See you there.");
    expect(html).toContain('data-testid="message-not-delivered"');
    expect(html).toContain('data-testid="message-withdrawn-note"');
    expect(html).not.toContain('aria-label="Sent"');
  });

  it("shows a plain message as it was", () => {
    const html = rendered(message("m1", { direction: "out", delivery: "sent" }));
    expect(html).not.toContain("data-state=");
    expect(html).toContain('aria-label="Sent"');
    expect(html).not.toContain('data-testid="message-not-delivered"');
  });
});

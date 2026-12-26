// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertedLength } from "./Field";
import { icons } from "./Icon";
import {
  Avatar, Badge, Button, CheckboxRow, ConfirmDialog, CopyButton, CopyRow, Dialog, ErrorState, Icon, IconButton,
  ListRow, Logo, Menu, RadioGroup, SearchBar, SearchField, Segments, Sheet, Switch,
  SwitchRow, TextField, UnreadBadge,
} from ".";
import { logoPeople } from "./Logo";
import { inks, paletteIndex, patterns, stampOf } from "./stamp";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const role = (name: string, label?: string) => screen.getByRole(name, label === undefined ? {} : { name: label });

describe("buttons", () => {
  it("press", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Next</Button>);
    fireEvent.click(role("button", "Next"));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("keep their name and focus while loading, and take no presses, submits included", () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading onClick={onClick}>Save</Button>
        <IconButton icon="plus" label="Add" loading onClick={onClick} />
      </form>,
    );
    for (const name of ["Save", "Add"]) {
      const button = role("button", name) as HTMLButtonElement;
      expect([button.disabled, button.getAttribute("aria-busy")]).toEqual([false, "true"]);
      fireEvent.click(button);
    }
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("do nothing while disabled", () => {
    const onClick = vi.fn();
    render(<Button disabled onClick={onClick}>Next</Button>);
    fireEvent.click(role("button", "Next"));
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("text field", () => {
  function Field(props: Partial<Parameters<typeof TextField>[0]>) {
    const [value, setValue] = useState(props.value ?? "");
    return <TextField label="Name" {...props} value={value} onChange={setValue} />;
  }

  it("has its label, helper and error", () => {
    render(<Field helper="Shown to others." error="Too long." />);
    const input = screen.getByLabelText("Name");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const described = input.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual(["Shown to others.", "Too long."]);
    expect(role("alert").textContent).toBe("Too long.");
  });

  it("offers to clear only text, and keeps the focus", () => {
    render(<Field showsClear />);
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    expect(screen.queryByRole("button")).toBeNull();
    fireEvent.change(input, { target: { value: "Emil" } });
    fireEvent.click(role("button", "Clear"));
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
  });

  it("submits with Enter, but not while an input method composes", () => {
    const onSubmit = vi.fn();
    render(<Field onSubmit={onSubmit} />);
    const input = screen.getByLabelText("Name");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("hides a secret, and does not correct or capitalise unless asked", () => {
    render(<Field kind="secure" />);
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    expect([input.type, input.getAttribute("autocapitalize"), input.getAttribute("spellcheck")]).toEqual(["password", "none", "false"]);
  });

  it("shows the start of a pasted text, and leaves typing alone", () => {
    render(<Field showsTextFromBeginning value="https://a" />);
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "https://ab" } });
    expect(input.selectionStart).toBe(10);
    fireEvent.change(input, { target: { value: "https://ab/a-long-path" } });
    expect(input.selectionStart).toBe(0);
  });

  it.each([["", "a", 1], ["ab", "axb", 1], ["ab", "axyb", 2], ["abc", "ac", 0], ["aa", "aaa", 1], ["old", "new", 3]])(
    "%s to %s put in %i", (before, after, count) => expect(insertedLength(before, after)).toBe(count),
  );
});

describe("search", () => {
  function Search(props: { onPaste?: () => void; onScan?: () => void }) {
    const [query, setQuery] = useState("");
    return <SearchField prompt="Search" query={query} onChange={setQuery} {...props} />;
  }

  it("offers paste and scan while empty, and clear after that", () => {
    render(<Search onPaste={() => {}} onScan={() => {}} />);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Paste", "Scan QR code"]);
    fireEvent.change(role("searchbox", "Search"), { target: { value: "marmota" } });
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Clear search"]);
    fireEvent.click(role("button", "Clear search"));
    expect((role("searchbox") as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(role("searchbox"));
  });

  it("empties with the first Escape, and lets the second one through", () => {
    render(<Search />);
    const input = role("searchbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "x" } });
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(input.value).toBe("");
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(true);
  });

  it("takes the focus in a bar unless told not to, and lets go of it on submit", () => {
    const bar = { prompt: "Search", query: "", onChange: () => {}, onClose: vi.fn() };
    const { rerender } = render(<SearchBar {...bar} />);
    expect(document.activeElement).toBe(role("searchbox"));
    fireEvent.keyDown(role("searchbox"), { key: "Enter" });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(role("button", "Close search"));
    expect(bar.onClose).toHaveBeenCalledOnce();
    rerender(<SearchBar key="quiet" {...bar} focusesOnAppear={false} />);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("rows", () => {
  it("are controls only when they do something", () => {
    const onClick = vi.fn();
    render(
      <>
        <ListRow label="Plain" />
        <ListRow label="Blocked" value="2" chevron selected onClick={onClick} />
      </>,
    );
    const button = role("button");
    expect([button.textContent, button.getAttribute("aria-current")]).toEqual(["Blocked2", "true"]);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("switch", () => {
    const onChange = vi.fn();
    render(
      <>
        <SwitchRow label="App lock" subtitle="Ask to open" checked={false} onChange={onChange} />
        <Switch label="Off limits" checked disabled onChange={onChange} />
      </>,
    );
    const toggle = role("switch", "App lock");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Ask to open");
    fireEvent.click(toggle);
    fireEvent.click(role("switch", "Off limits"));
    expect(onChange.mock.calls).toEqual([[true]]);
  });

  it("check", () => {
    const onChange = vi.fn();
    render(<CheckboxRow label="Mor" checked onChange={onChange} />);
    fireEvent.click(role("checkbox", "Mor"));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("choose one with the arrow keys, round the ends, with one Tab stop", () => {
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B" }];
    function Group() {
      const [value, setValue] = useState("a");
      return <RadioGroup label="Letters" value={value} options={options} onChange={setValue} />;
    }
    render(<Group />);
    const checked = () => screen.getAllByRole("radio").map((r) => [r.getAttribute("aria-checked"), r.tabIndex]);
    fireEvent.keyDown(role("radio", "A"), { key: "ArrowUp" });
    expect(checked()).toEqual([["false", -1], ["true", 0]]);
    expect(document.activeElement).toBe(role("radio", "B"));
    fireEvent.keyDown(role("radio", "B"), { key: "ArrowDown" });
    expect(checked()).toEqual([["true", 0], ["false", -1]]);
  });

  it("a radio group tells a pick from a move", () => {
    const onChange = vi.fn();
    const onPick = vi.fn();
    const options = [{ value: "a", label: "A" }, { value: "b", label: "B", "data-testid": "letter-b" }];
    render(<RadioGroup label="Letters" value="a" options={options} onChange={onChange} onPick={onPick} />);
    fireEvent.keyDown(role("radio", "A"), { key: "ArrowDown" });
    expect(onChange).toHaveBeenCalledWith("b");
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("letter-b"));
    expect(onPick).toHaveBeenCalledWith("b");
  });

  it("segments say which is on", () => {
    const onChange = vi.fn();
    render(<Segments label="Kind" value="m" options={[{ value: "m", label: "Media" }, { value: "f", label: "Files" }]} onChange={onChange} />);
    expect(role("button", "Media").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(role("button", "Files"));
    expect(onChange).toHaveBeenCalledWith("f");
  });
});

describe("avatar", () => {
  it("hashes a key with FNV-1a, so that every device picks the same print", () => {
    const hashes = { "": 0xcbf29ce484222325n, a: 0xaf63dc4c8601ec8cn, foobar: 0x85944171f73967e8n };
    for (const [key, hash] of Object.entries(hashes)) expect(paletteIndex(key, 9)).toBe(Number(hash % 9n));
    const stamps = Array.from({ length: 400 }, (_, i) => stampOf(`key${i}`));
    expect(new Set(stamps.map(({ pattern }) => pattern))).toEqual(new Set(patterns));
    expect(new Set(stamps.map(({ ink }) => ink))).toEqual(new Set(inks));
  });

  // UI spec U15: honey means radio, so nobody's print is yellow; a radio's is.
  it("prints nobody in honey", () => {
    expect(inks).not.toContain("radio");
    const { container } = render(<Avatar name="/dev/ttyUSB0" tone="radio" icon="radio" />);
    expect(container.querySelector(".ui-avatar")?.className).toContain("ui-avatar-radio");
  });

  it("has every pattern's mask, and a style for every ink", () => {
    const [print, ui] = [readFileSync("src/styles/print.css", "utf8"), readFileSync("src/ui/ui.css", "utf8")];
    for (const pattern of patterns) expect(print).toContain(`./print/pattern-${pattern}.webp`);
    for (const ink of inks) expect(ui).toContain(`.ui-avatar-${ink}`);
  });

  it("is a round seal for a person and a square stamp for a group, with a picture too", () => {
    const { container } = render(<><Avatar name="Bo" src="a.png" /><Avatar name="Climbing" group src="b.png" /></>);
    expect([...container.querySelectorAll(".ui-avatar")].map((one) => one.classList.contains("ui-avatar-group"))).toEqual([false, true]);
  });

  it("keeps the same print through a rename", () => {
    const { container, rerender } = render(<Avatar name="Astrid" publicKey="key7" />);
    const print = () => container.querySelector(".ui-avatar")?.getAttribute("data-print");
    const before = print();
    rerender(<Avatar name="Astrid Holm" publicKey="key7" />);
    expect(print()).toBe(before);
  });

  it("keeps the print when the picture breaks, and tries a new one", () => {
    const { container, rerender } = render(<Avatar name="Astrid Holm" src="a.png" />);
    fireEvent.error(container.querySelector("img") as HTMLImageElement);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".ui-avatar-print")).not.toBeNull();
    rerender(<Avatar name="Astrid Holm" src="b.png" />);
    expect(container.querySelector("img")).not.toBeNull();
  });

  it("is hidden beside a name, and named when it stands alone", () => {
    render(<><Avatar name="Mor" /><Avatar name="Mor" label="Profile avatar preview" /></>);
    expect(screen.getAllByRole("img").map((i) => i.getAttribute("aria-label"))).toEqual(["Profile avatar preview"]);
  });
});

describe("badge", () => {
  it.each([[1, "1", "1 unread message"], [99, "99", "99 unread messages"], [100, "99+", "100 unread messages"], [1234, "99+", "1234 unread messages"]])(
    "%i unread is %s", (count, text, label) => {
      render(<UnreadBadge count={count} />);
      expect(role("img", label).textContent).toBe(text);
    },
  );

  it("is a dot for a chat marked unread by hand", () => {
    render(<UnreadBadge count={0} />);
    expect(role("img", "Unread").textContent).toBe("");
  });

  it("can be a word", () => {
    render(<Badge text="Signed out" emphasis="neutral" />);
    expect(screen.getByText("Signed out")).toBeTruthy();
  });
});

describe("sheets and dialogs", () => {
  const root = () => document.body.firstElementChild as HTMLElement;

  it("take the focus, shut out the rest, and give both back", () => {
    function Page() {
      const [shown, setShown] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setShown(true)}>Open</button>
          {shown && <Sheet title="Actions" onClose={() => setShown(false)} />}
        </>
      );
    }
    render(<Page />);
    const opener = role("button", "Open");
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(role("dialog", "Actions"));
    expect(root().hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(root().hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it("only the top one closes with Escape", () => {
    const closeSheet = vi.fn();
    const closeDialog = vi.fn();
    render(<><Sheet title="Below" onClose={closeSheet} /><Dialog title="Above" onClose={closeDialog} /></>);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect([closeSheet.mock.calls.length, closeDialog.mock.calls.length]).toEqual([0, 1]);
  });

  it("close with a press beside them, not with one that started inside", () => {
    const onClose = vi.fn();
    render(<Dialog title="New chat" onClose={onClose} data-testid="d" />);
    const scrim = screen.getByTestId("d-scrim");
    fireEvent.pointerDown(screen.getByTestId("d"));
    fireEvent.click(scrim);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(scrim);
    fireEvent.click(scrim);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("stay while they must not be left", () => {
    const onClose = vi.fn();
    render(<Sheet title="Wiping" dismissible={false} onClose={onClose} data-testid="s" />);
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.pointerDown(screen.getByTestId("s-scrim"));
    fireEvent.click(screen.getByTestId("s-scrim"));
    for (const button of screen.getAllByRole("button", { name: "Close" })) fireEvent.click(button);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a later step without Close steps back where it would close (m-group-new-name)", () => {
    const onClose = vi.fn();
    const onBack = vi.fn();
    render(<Sheet title="Name the group" closable={false} onBack={onBack} onClose={onClose} data-testid="s" />);
    expect(screen.queryByTestId("sheet-close")).toBeNull();
    fireEvent.click(screen.getByTestId("sheet-back"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.pointerDown(screen.getByTestId("s-scrim"));
    fireEvent.click(screen.getByTestId("s-scrim"));
    expect(onBack).toHaveBeenCalledTimes(3);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a sheet closes when its handle is dragged far enough", () => {
    const onClose = vi.fn();
    render(<Sheet title="Actions" onClose={onClose} />);
    const handle = screen.getAllByRole("button", { name: "Close" })[0] as HTMLElement;
    const dragBy = (distance: number) => {
      fireEvent.pointerDown(handle, { clientY: 100 });
      fireEvent.pointerMove(handle, { clientY: 100 + distance });
      fireEvent.pointerUp(handle, { clientY: 100 + distance });
    };
    dragBy(40);
    expect(onClose).not.toHaveBeenCalled();
    dragBy(120);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("an alert needs an answer, starts on the safe one, and closes before it acts", () => {
    const calls: string[] = [];
    render(
      <ConfirmDialog
        title="Delete chat?" message="It cannot be undone." action={{ label: "Delete", destructive: true }}
        onConfirm={() => calls.push("confirm")} onClose={() => calls.push("close")} data-testid="a"
      />,
    );
    const alert = role("alertdialog", "Delete chat?");
    expect(document.getElementById(alert.getAttribute("aria-describedby") ?? "")?.textContent).toBe("It cannot be undone.");
    expect(document.activeElement).toBe(role("button", "Cancel"));
    fireEvent.pointerDown(screen.getByTestId("a-scrim"));
    fireEvent.click(screen.getByTestId("a-scrim"));
    expect(calls).toEqual([]);
    fireEvent.click(role("button", "Delete"));
    expect(calls).toEqual(["close", "confirm"]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(calls).toEqual(["close", "confirm", "close"]);
  });
});

describe("menu", () => {
  const items = [{ id: "edit", label: "Edit" }, { id: "delete", label: "Delete", danger: true }] as const;

  it("moves with the keys, in its own order, and gives the focus back", () => {
    const onSelect = vi.fn();
    render(<Menu label="More" items={[...items]} onSelect={onSelect} />);
    const trigger = role("button", "More");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(role("menuitem", "Edit"));
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowUp" });
    expect(document.activeElement).toBe(role("menuitem", "Delete"));
    fireEvent.click(role("menuitem", "Delete"));
    expect(onSelect).toHaveBeenCalledWith("delete");
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes with Escape and leaves the sheet it is in open", () => {
    const onClose = vi.fn();
    render(<Sheet title="Sheet" onClose={onClose}><Menu label="More" items={[...items]} onSelect={() => {}} /></Sheet>);
    fireEvent.click(role("button", "More"));
    fireEvent.keyDown(role("menuitem", "Edit"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes with a press outside", () => {
    render(<Menu label="More" items={[...items]} onSelect={() => {}} />);
    fireEvent.click(role("button", "More"));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("copy", () => {
  const writeText = vi.fn();
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.useFakeTimers();
  });
  const press = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
    });
  };
  const name = () => screen.getByRole("button").getAttribute("aria-label");

  it("confirms on the control for two seconds, from the last copy", async () => {
    render(<CopyButton value="npub1" label="Copy npub" />);
    await press();
    expect(writeText).toHaveBeenCalledWith("npub1");
    expect([name(), screen.getByRole("status").textContent]).toEqual(["Copied", "Copied"]);
    act(() => void vi.advanceTimersByTime(1500));
    await press();
    act(() => void vi.advanceTimersByTime(1500));
    expect(name()).toBe("Copied");
    act(() => void vi.advanceTimersByTime(500));
    expect(name()).toBe("Copy npub");
  });

  it("takes the confirmation back when the value changes", async () => {
    const { rerender } = render(<CopyRow label="npub" value="a" />);
    await press();
    expect(name()).toBe("Copied");
    rerender(<CopyRow label="npub" value="b" />);
    expect(name()).toBe("Copy npub");
  });

  it("confirms nothing when the copy fails", async () => {
    writeText.mockRejectedValue(new Error("refused"));
    render(<CopyButton value="a" />);
    await press();
    expect(name()).toBe("Copy");
  });
});

describe("states", () => {
  it("an error offers a retry", () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Startup failed" message="Try again." onRetry={onRetry} />);
    expect(role("alert").textContent).toContain("Startup failed");
    fireEvent.click(role("button", "Retry"));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("icons and logo", () => {
  it("has the 61 glyphs of the design, backspace, five in its style, m-attach-more's poll, and those for playing and trying again", () => {
    expect(Object.keys(icons)).toHaveLength(72);
    expect(icons).toHaveProperty("backspace");
    // A video call's Switch camera (#998).
    expect(icons).toHaveProperty("camera-switch");
    // d-call's Share screen (#1068).
    expect(icons).toHaveProperty("screen-share");
    expect(icons).toHaveProperty("folder");
    expect(icons).toHaveProperty("poll");
  });

  it("is hidden unless it says something", () => {
    render(<><Icon name="pin" /><Icon name="pin" label="Pinned" /></>);
    expect(screen.getAllByRole("img").map((i) => i.getAttribute("aria-label"))).toEqual(["Pinned"]);
  });

  it("draws the people of the launcher icon", () => {
    render(<Logo />);
    expect(role("img", "peoples.chat logo")).toBeTruthy();
    const icon = readFileSync("design/assets/app-icon.svg", "utf8");
    for (const path of logoPeople.slice(0, 2)) expect(icon).toContain(path);
  });
});

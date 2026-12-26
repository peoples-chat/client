// SPDX-License-Identifier: AGPL-3.0-only
// Every component in its states, for the browser tests and screenshots. Not part of the app; its text is sample text.
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { themeNames, themes, useTheme } from "../../../src/app/theme/theme";
import { t } from "../../../src/i18n";
import "../../../src/styles/tokens.css";
import "../../../src/styles/base.css";
import {
  Avatar, Badge, Button, CheckboxRow, ConfirmDialog, CopyChip, CopyRow, Dialog, EmptyState, ErrorState, FilterChips, Icon,
  type IconName, IconButton, InfoCard, ListRow, LoadingState, Logo, Menu, RadioGroup, SearchBar, SearchField,
  SectionHeading, Segments, Sheet, SwitchRow, TextField, ToastHost, toasts, UnreadBadge,
} from "../../../src/ui";
import { icons } from "../../../src/ui/Icon";

const layout = `
  .g { column-width: 340px; column-gap: 32px; padding: 12px 20px; }
  .g > section { break-inside: avoid; display: flex; flex-direction: column; gap: 10px; margin-bottom: 16px; }
  .g .ui-section-heading, .g .ui-row { padding-inline: 0; }
  .g .line { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
  .g .ui-state { margin: 0 auto; }
`;

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section>
      <SectionHeading>{name}</SectionHeading>
      {children}
    </section>
  );
}

function Gallery() {
  const { theme, setTheme } = useTheme();
  const [name, setName] = useState("Emil Dahl");
  const [note, setNote] = useState("First line\nSecond line");
  const [query, setQuery] = useState("");
  const [on, setOn] = useState(true);
  const [segment, setSegment] = useState("media");
  const [shown, setShown] = useState<"sheet" | "dialog" | "alert" | null>(null);
  const close = () => setShown(null);

  return (
    <div className="g" data-testid="gallery">
      <style>{layout}</style>
      <Part name="Logo">
        <Logo />
      </Part>
      <Part name="Theme">
        <RadioGroup
          label="Theme"
          value={theme}
          options={themes.map((value) => ({ value, label: t(themeNames[value]) }))}
          onChange={setTheme}
          data-testid="theme"
        />
      </Part>
      <Part name="Buttons">
        <Button data-testid="primary">Create account</Button>
        <Button emphasis="secondary" icon="qr-code">Show as a QR code</Button>
        <Button emphasis="danger" size="standard">Erase</Button>
        <Button emphasis="text" size="standard">I will do this later</Button>
        <Button emphasis="danger-text" size="standard">Block</Button>
        <Button disabled>Continue</Button>
        <Button loading data-testid="loading">Create account</Button>
        <div className="line">
          <Button size="compact">Done</Button>
          <Button size="compact" loading>Publishing</Button>
          <Button size="compact" emphasis="secondary">Edit</Button>
        </div>
        <div className="line">
          <IconButton icon="search" label="Search" />
          <IconButton icon="plus" label="Add" disabled />
          <IconButton icon="arrow-up" label="Send" emphasis="primary" />
          <IconButton icon="call-end" label="End call" emphasis="danger" />
          <IconButton icon="bell" label="Mute" emphasis="secondary" />
          <IconButton icon="trash" label="Delete" emphasis="danger-text" />
          <Menu
            label="More"
            data-testid="menu"
            items={[
              { id: "reply", label: "Reply", icon: "reply" },
              { id: "copy", label: "Copy", icon: "copy" },
              { id: "delete", label: "Delete", icon: "trash", danger: true },
            ]}
            onSelect={() => {}}
          />
        </div>
      </Part>
      <Part name="Fields">
        <TextField label="Name" value={name} onChange={setName} showsClear helper="Shown to the people you chat with." data-testid="name" />
        <TextField label="Password" kind="secure" value="" placeholder="At least 12 characters" onChange={() => {}} error="Enter at least 12 characters." />
        <TextField label="About" value={note} onChange={setNote} lines={[2, 4]} autoCorrect data-testid="about" />
        <TextField label="Not now" value="Cannot be changed" onChange={() => {}} disabled />
        <SearchField prompt="Search" query={query} onChange={setQuery} onPaste={() => {}} onScan={() => {}} data-testid="search" />
        <SearchBar prompt="Search Chats" query="marmota" onChange={() => {}} onClose={() => {}} focusesOnAppear={false} />
      </Part>
      <Part name="Rows">
        <div>
          <ListRow icon="timer" label="Disappearing messages" value="1 week" chevron onClick={() => {}} />
          <ListRow icon="radio" iconTone="radio" label="Radio" subtitle="MeshCore, heard 5 minutes ago" chevron onClick={() => {}} />
          <ListRow icon="users" iconTone="accent" label="New group" chevron onClick={() => {}} />
          <ListRow icon="block" label="Block" danger onClick={() => {}} />
          <ListRow icon="archive" label="Not available" disabled onClick={() => {}} />
          <ListRow avatar={<Avatar name="Astrid Holm" tone="green" />} label="Astrid Holm" trailing={<Icon name="radio" size={16} label="Reachable by radio" />} selected onClick={() => {}} />
          <ListRow avatar={<Avatar name="Mikkel" tone="neutral" />} label="A name that is far too long to fit in the row it was given" trailing={<UnreadBadge count={120} />} onClick={() => {}} />
          <SwitchRow icon="double-tick" label="Read receipts" checked={on} onChange={setOn} data-testid="switch" />
          <SwitchRow icon="lock" label="App lock" subtitle="Ask for Face ID or passcode to open" checked={false} onChange={() => {}} />
          <SwitchRow label="Cannot be changed" checked disabled onChange={() => {}} />
          <CheckboxRow avatar={<Avatar name="Mor" tone="green" />} label="Mor" checked onChange={() => {}} />
          <CheckboxRow avatar={<Avatar name="Lars Bak" />} label="Lars Bak" checked={false} onChange={() => {}} />
          <CheckboxRow label="I have spoken to Astrid myself" square checked onChange={() => {}} />
          <CopyRow label="npub" value="npub1exampleexampleexample" display="npub1exam…mple" />
        </div>
        <CopyChip name="npub" value="npub1exampleexampleexample" display="npub1exam…mple" />
      </Part>
      <Part name="Avatars and badges">
        <div className="line">
          <Avatar name="Astrid Holm" tone="green" size={28} />
          <Avatar name="Jonas Kjær" tone="neutral" size={36} />
          <Avatar name="Sofie Lund" />
          <Avatar name="Climbing" group />
          <Avatar name="Emil Dahl" tone="self" size={52} />
          <Avatar name="Mikkel Østergaard" tone="dashed" size={52} />
          <Avatar name="Familien" group size={52} />
          <Avatar name="Note to self" icon="bookmark" tone="green" size={52} />
          <Avatar name="Emil Dahl" tone="green" size={92} />
        </div>
        <div className="line">
          <UnreadBadge count={2} />
          <UnreadBadge count={99} />
          <UnreadBadge count={100} />
          <UnreadBadge count={0} />
          <Badge icon="plus" label="Chat invitation" />
          <Badge text="Signed out" emphasis="neutral" />
        </div>
      </Part>
      <Part name="Choices and cards">
        <FilterChips label="Filter" value="all" options={[{ value: "all", label: "All" }, { value: "unread", label: "Unread" }, { value: "groups", label: "Groups" }]} onChange={() => {}} />
        <Segments label="Kind" value={segment} options={[{ value: "media", label: "Media" }, { value: "files", label: "Files" }, { value: "links", label: "Links" }]} onChange={setSegment} />
        <InfoCard icon="key">Your profile key is created on this phone. Nobody else holds a copy.</InfoCard>
        <InfoCard icon="shield" tone="warning" title="Handle with care" data-testid="warning-card">Keep your copy offline.</InfoCard>
        <InfoCard icon="shield-check" tone="success" title="Recovery is set up">Three of your five guardians bring it back.</InfoCard>
      </Part>
      <Part name="Loading, empty, error">
        <LoadingState />
        <EmptyState icon="message" title="No chats yet" action={<Button size="compact">New chat</Button>}>
          Start one with a person you know.
        </EmptyState>
        <ErrorState title="Startup failed" message="Please try again." onRetry={() => {}} />
      </Part>
      <Part name="Over the page">
        <div className="line">
          <Button size="compact" emphasis="secondary" onClick={() => setShown("sheet")}>Sheet</Button>
          <Button size="compact" emphasis="secondary" onClick={() => setShown("dialog")}>Dialog</Button>
          <Button size="compact" emphasis="secondary" onClick={() => setShown("alert")}>Alert</Button>
          <Button size="compact" emphasis="secondary" onClick={() => toasts.success({ title: "Profile saved", duration: 60 })}>Success</Button>
          <Button size="compact" emphasis="secondary" onClick={() => toasts.warning({ title: "Not everything was sent", message: "Two people could not be reached.", duration: 60 })}>Warning</Button>
          <Button size="compact" emphasis="secondary" onClick={toastError}>Error</Button>
        </div>
      </Part>
      <Part name="Icons">
        <div className="line">
          {(Object.keys(icons) as IconName[]).map((icon) => (
            <Icon key={icon} name={icon} />
          ))}
        </div>
      </Part>

      {shown === "sheet" && (
        <Sheet title="Astrid Holm" onClose={close} data-testid="sheet">
          <ListRow icon="pin" label="Unpin" onClick={close} />
          <ListRow icon="bell-off" label="Mute notifications" onClick={close} />
          <ListRow icon="archive" label="Archive" onClick={close} />
          <ListRow icon="trash" label="Delete chat" danger onClick={() => setShown("alert")} />
          <div className="line" style={{ padding: "8px 20px" }}>
            <Button size="compact" emphasis="secondary" onClick={toastError}>Toast</Button>
          </div>
        </Sheet>
      )}
      {shown === "dialog" && (
        <Dialog title="New chat" onClose={close} data-testid="dialog">
          <div style={{ padding: "4px 18px 6px", display: "flex" }}>
            <SearchField prompt="Search by name" query={query} onChange={setQuery} />
          </div>
          <ListRow icon="users" iconTone="accent" label="New group" chevron onClick={close} />
          <ListRow icon="qr-code" iconTone="accent" label="Show my QR code" chevron onClick={close} />
        </Dialog>
      )}
      {shown === "alert" && (
        <ConfirmDialog
          title="Delete chat?"
          message="The messages are removed from this device. The other people keep theirs."
          action={{ label: "Delete", destructive: true }}
          onClose={close}
          data-testid="alert"
        />
      )}
    </div>
  );
}

function toastError() {
  toasts.error({
    title: "Couldn’t save profile",
    message: "Check your connection and try again.",
    diagnostic: "RelayTimeout (3 relays)",
    duration: 60,
  });
}

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(
  <>
    <Gallery />
    <ToastHost />
  </>,
);

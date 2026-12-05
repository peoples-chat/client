// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Components/WNInput.swift, WNInputFooter.swift and WNSearchBar.swift
import { type KeyboardEvent, type ReactNode, type Ref, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { t } from "../i18n";
import { IconButton } from "./Button";
import { classes } from "./classes";
import { Icon, type IconName } from "./Icon";

type Entry = HTMLInputElement | HTMLTextAreaElement;

/** An Enter that picks a suggestion of an input method is not a submit. */
const isSubmit = (event: KeyboardEvent) => event.key === "Enter" && !event.nativeEvent.isComposing;

/** How many characters in a row a change put in. */
export function insertedLength(before: string, after: string): number {
  const shorter = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shorter && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < shorter - prefix && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
  return after.length - prefix - suffix;
}

export interface TextFieldProps {
  label: string;
  /** The label is only for screen readers. */
  hideLabel?: boolean;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  kind?: "text" | "secure";
  /** Grows with its text, from the first number of lines to the second. */
  lines?: [min: number, max: number];
  icon?: IconName;
  helper?: ReactNode;
  /** Stays until it is resolved. */
  error?: string;
  disabled?: boolean;
  showsClear?: boolean;
  clearLabel?: string;
  /** Shows the start of a long pasted value, such as a link. */
  showsTextFromBeginning?: boolean;
  enterKeyHint?: "enter" | "done" | "go" | "next" | "search" | "send";
  autoCapitalize?: "none" | "sentences" | "words";
  autoCorrect?: boolean;
  autoComplete?: string;
  maxLength?: number;
  /** Return; in a field of several lines it makes a new line instead. */
  onSubmit?: () => void;
  /** Something is pasted, before the text changes. */
  onPaste?: () => void;
  /** Controls after the text. */
  trailing?: ReactNode;
  ref?: Ref<Entry>;
  "data-testid"?: string;
  "data-autofocus"?: boolean;
}

export function TextField(props: TextFieldProps) {
  const { label, value, onChange, lines, icon, helper, error, showsClear, showsTextFromBeginning, ref } = props;
  const id = useId();
  const entry = useRef<Entry>(null);
  useImperativeHandle(ref, () => entry.current as Entry);

  const reveal = () => {
    if (!showsTextFromBeginning || !entry.current) return;
    entry.current.setSelectionRange(0, 0);
    entry.current.scrollLeft = 0;
  };

  const previous = useRef(value);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = value;
    if (before !== value && insertedLength(before, value) > 1) reveal();
  });

  useLayoutEffect(() => {
    const area = entry.current;
    // Newer web views size it in ui.css, also when the text size changes.
    if (!lines || !area || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  }, [lines, value]);

  const described = [helper && `${id}-helper`, error && `${id}-error`].filter(Boolean).join(" ");
  const common = {
    id,
    value,
    placeholder: props.placeholder,
    disabled: props.disabled,
    enterKeyHint: props.enterKeyHint,
    autoCapitalize: props.autoCapitalize ?? "none",
    autoCorrect: props.autoCorrect ? "on" : "off",
    spellCheck: props.autoCorrect ?? false,
    autoComplete: props.autoComplete ?? "off",
    maxLength: props.maxLength,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": described || undefined,
    "data-testid": props["data-testid"],
    "data-autofocus": props["data-autofocus"],
    onBlur: () => {
      if (showsTextFromBeginning && entry.current) entry.current.scrollLeft = 0;
    },
    onPaste: props.onPaste && (() => props.onPaste?.()),
  } as const;

  return (
    <div className="ui-field">
      <label htmlFor={id} className={props.hideLabel ? "ui-visually-hidden" : "ui-field-label"}>
        {label}
      </label>
      {/* A press on the chrome, not just on the text, focuses the field. */}
      <div
        className={classes("ui-input", lines && "ui-input-lines", error && "ui-input-error", props.disabled && "ui-input-disabled")}
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          entry.current?.focus();
        }}
      >
        {icon && <Icon name={icon} size={18} />}
        {lines ? (
          <textarea
            {...common}
            ref={entry as Ref<HTMLTextAreaElement>}
            rows={lines[0]}
            style={{ minHeight: `${lines[0]}lh`, maxHeight: `${lines[1]}lh` }}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <input
            {...common}
            ref={entry as Ref<HTMLInputElement>}
            type={props.kind === "secure" ? "password" : "text"}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (props.onSubmit && isSubmit(event)) {
                event.preventDefault();
                props.onSubmit();
              }
            }}
          />
        )}
        {showsClear && value !== "" && !props.disabled && (
          <IconButton
            icon="close"
            size={18}
            label={props.clearLabel ?? t("ui.clear")}
            onClick={() => {
              onChange("");
              // The button goes away, and the focus would go with it.
              entry.current?.focus();
            }}
          />
        )}
        {props.trailing}
      </div>
      {helper && (
        <p id={`${id}-helper`} className="ui-field-helper">
          {helper}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="ui-field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export interface SearchFieldProps {
  /** The placeholder, and the name for screen readers. */
  prompt: string;
  query: string;
  onChange: (query: string) => void;
  /** Where the query is usually pasted or scanned; shown while the field is empty. */
  onPaste?: () => void;
  onScan?: () => void;
  onSubmit?: () => void;
  /** Keys the field does not use itself, such as ↓ and ↑ to choose among suggestions. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** The field chooses among the options of a listbox: which one is chosen is said without moving the focus. */
  combobox?: { controls: string; expanded: boolean; activeDescendant?: string };
  focusesOnAppear?: boolean;
  "data-testid"?: string;
}

export function SearchField(props: SearchFieldProps) {
  const { prompt, query, onChange, onPaste, onScan, onSubmit, onKeyDown, combobox, focusesOnAppear } = props;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focusesOnAppear) input.current?.focus();
  }, [focusesOnAppear]);

  const clear = () => {
    onChange("");
    input.current?.focus();
  };

  return (
    <div
      className="ui-search"
      role="search"
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        input.current?.focus();
      }}
    >
      <Icon name="search" size={18} />
      <label htmlFor={id} className="ui-visually-hidden">
        {prompt}
      </label>
      <input
        ref={input}
        id={id}
        type="search"
        value={query}
        placeholder={prompt}
        enterKeyHint="search"
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        data-testid={props["data-testid"]}
        role={combobox && "combobox"}
        aria-autocomplete={combobox && "list"}
        aria-controls={combobox?.expanded ? combobox.controls : undefined}
        aria-expanded={combobox?.expanded}
        aria-activedescendant={combobox?.activeDescendant}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (isSubmit(event)) {
            event.preventDefault();
            onSubmit?.();
          } else if (event.key === "Escape" && query !== "") {
            // The first Escape empties the field, the next one closes what it is in.
            event.preventDefault();
            clear();
          }
        }}
      />
      {query !== "" ? (
        <IconButton icon="close" size={18} label={t("ui.clear-search")} onClick={clear} />
      ) : (
        <>
          {onPaste && <IconButton icon="copy" size={20} label={t("ui.paste")} onClick={onPaste} />}
          {onScan && <IconButton icon="qr-code" size={20} label={t("ui.scan-qr-code")} onClick={onScan} />}
        </>
      )}
    </div>
  );
}

/** A search field with the control that closes it. */
export function SearchBar({
  onClose,
  focusesOnAppear = true,
  dismissesKeyboardOnSubmit = true,
  ...field
}: SearchFieldProps & { onClose: () => void; dismissesKeyboardOnSubmit?: boolean }) {
  return (
    <div className="ui-search-bar">
      <SearchField
        {...field}
        focusesOnAppear={focusesOnAppear}
        onSubmit={() => {
          field.onSubmit?.();
          if (dismissesKeyboardOnSubmit && document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }}
      />
      <IconButton icon="close" label={t("ui.close-search")} onClick={onClose} data-testid="close-search" />
    </div>
  );
}

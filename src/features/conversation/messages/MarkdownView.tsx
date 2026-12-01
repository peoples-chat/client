// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MarkdownMessageView.swift
// The blocks of a message.
import { useT } from "../../../i18n";
import { classes, Icon } from "../../../ui";
import type { Block, Marker, Run } from "./markdown";
import { MessageLink } from "./MessageLink";

/** Deeper than this nothing moves further to the side. */
const maxIndent = 6;

export function MarkdownView({ blocks, indent = 0 }: { blocks: Block[]; indent?: number }) {
  return blocks.map((block, index) => <BlockView key={index} block={block} indent={indent} />);
}

function BlockView({ block, indent }: { block: Block; indent: number }) {
  switch (block.type) {
    case "paragraph":
      return (
        <p className="md-text">
          <Runs runs={block.runs} />
        </p>
      );
    case "heading":
      // In the size of the text around it: a message is no section of the screen.
      return (
        <p className={`md-text md-heading md-heading-${block.level}`} role="heading" aria-level={block.level + 3}>
          <Runs runs={block.runs} />
        </p>
      );
    case "code":
      return (
        <div className="md-code" data-testid="md-code">
          {block.language && <span className="md-language">{block.language}</span>}
          <pre className="ui-mono">
            <code>{block.text}</code>
          </pre>
        </div>
      );
    case "quote":
      return (
        <blockquote className={classes("md-quote", indent >= maxIndent && "md-quote-flat")} data-testid="md-quote">
          <MarkdownView blocks={block.blocks} indent={indent + 1} />
        </blockquote>
      );
    case "list":
      return (
        <ul className={classes("md-list", block.tight && "md-list-tight")}>
          {block.items.map((item, index) => (
            <li key={index}>
              <MarkerView marker={item.marker} />
              <div className="md-item">
                <MarkdownView blocks={item.blocks} indent={indent + 1} />
              </div>
            </li>
          ))}
        </ul>
      );
    case "rule":
      return <hr className="md-rule" />;
  }
}

function MarkerView({ marker }: { marker: Marker }) {
  const t = useT();
  if (marker.type === "bullet") {
    return (
      <span className="md-marker" aria-hidden="true">
        •
      </span>
    );
  }
  if (marker.type === "ordered") return <span className="md-marker">{marker.label}</span>;
  return (
    <span
      className={classes("md-marker md-task", marker.done && "md-task-done")}
      role="img"
      aria-label={t(marker.done ? "messages.task-done" : "messages.task-open")}
    >
      {marker.done && <Icon name="tick" size={12} />}
    </span>
  );
}

function Runs({ runs }: { runs: Run[] }) {
  return groups(runs).map((group, index) =>
    group.link === undefined ? (
      group.runs.map((run, at) => <RunView key={`${index}.${at}`} run={run} />)
    ) : (
      <MessageLink key={index} url={group.link} className={group.runs[0]?.mention ? "md-mention" : "md-link"}>
        {group.runs.map((run, at) => (
          <RunView key={at} run={run} />
        ))}
      </MessageLink>
    ),
  );
}

/** What belongs to one link is one link, whatever its looks. Two mentions beside each other are two. */
function groups(runs: Run[]): { link: string | undefined; runs: Run[] }[] {
  const out: { link: string | undefined; runs: Run[] }[] = [];
  for (const run of runs) {
    const last = out.at(-1);
    if (last && last.link === run.link && !run.mention) last.runs.push(run);
    else out.push({ link: run.link, runs: [run] });
  }
  return out;
}

function RunView({ run }: { run: Run }) {
  const t = useT();
  const className = classes(
    run.bold && "md-bold",
    run.italic && "md-italic",
    run.strike && "md-strike",
    run.mono && "ui-mono",
    run.shaded && "md-shaded",
    run.mention && run.link === undefined && "md-mention",
  );
  if (run.moment !== undefined) {
    return (
      <time className={className} title={t("messages.exact-time", { time: run.moment })} data-testid="md-time">
        {run.text}
        <span className="ui-visually-hidden"> ({t("messages.exact-time", { time: run.moment })})</span>
      </time>
    );
  }
  return className === "" ? run.text : <span className={className}>{run.text}</span>;
}

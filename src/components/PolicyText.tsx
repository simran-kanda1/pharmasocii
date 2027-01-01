import type { ReactNode } from "react";

/**
 * Renders policy text pasted from Word (plain text) with proper structure:
 *  - "1. Title" lines become section headings ("2a. Title" becomes a sub-heading)
 *  - "1.<tab>Item" lines become a numbered list, indented
 *  - "•<tab>Item" lines become bullets, indented; bullets under a numbered item are indented one more level
 *  - "Label: text" at the start of a bullet shows the label in bold, unless plainLabels is set
 * If the saved text already contains HTML tags, it is rendered as HTML.
 */

type Block =
  | { kind: "h2"; text: string }
  | { kind: "h3"; text: string }
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: { text: string; children: Block[] }[] };

const HEADING_RE = /^(\d+)\. +(\S.*)$/;
const SUBHEADING_RE = /^(\d+[a-z])\. +(\S.*)$/i;
const NUMBERED_ITEM_RE = /^\d+[.)]\t\s*(.+)$/;
const BULLET_RE = /^\s*[•●▪◦‣\-–]\s*\t?\s*(.+)$/;
const SUB_BULLET_RE = /^\s*(?:o|◦|▪)\t\s*(.+)$/;

function looksLikeHtml(text: string) {
  return /<(p|ul|ol|li|h[1-6]|br|strong|b|em|div|span|a)\b[^>]*>/i.test(text);
}

function isHeadingLine(line: string) {
  const m = line.match(HEADING_RE);
  return Boolean(m && m[2].length <= 120 && !/[.;:]$/.test(m[2].trim()));
}

function parse(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let currentOl: Extract<Block, { kind: "ol" }> | null = null;

  const target = (): Block[] => {
    if (currentOl && currentOl.items.length) return currentOl.items[currentOl.items.length - 1].children;
    return blocks;
  };
  const pushBullet = (into: Block[], item: string) => {
    const last = into[into.length - 1];
    if (last && last.kind === "ul") last.items.push(item);
    else into.push({ kind: "ul", items: [item] });
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) continue;

    const sub = line.match(SUBHEADING_RE);
    if (sub && sub[2].length <= 120) {
      currentOl = null;
      blocks.push({ kind: "h3", text: `${sub[1]}. ${sub[2]}` });
      continue;
    }
    if (isHeadingLine(line)) {
      currentOl = null;
      blocks.push({ kind: "h2", text: line.trim() });
      continue;
    }
    const num = line.match(NUMBERED_ITEM_RE);
    if (num) {
      if (!currentOl) {
        currentOl = { kind: "ol", items: [] };
        blocks.push(currentOl);
      }
      currentOl.items.push({ text: num[1].trim(), children: [] });
      continue;
    }
    const subBullet = line.match(SUB_BULLET_RE);
    if (subBullet) {
      pushBullet(target(), subBullet[1].trim());
      continue;
    }
    const bullet = line.match(BULLET_RE);
    if (bullet) {
      pushBullet(target(), bullet[1].trim());
      continue;
    }
    // Plain paragraph closes any open numbered list and starts a new block.
    currentOl = null;
    blocks.push({ kind: "p", text: line.trim() });
  }
  return blocks;
}

function withLabel(text: string): ReactNode {
  const idx = text.indexOf(":");
  if (idx > 0 && idx <= 70 && !/https?$/i.test(text.slice(0, idx))) {
    const label = text.slice(0, idx + 1);
    const rest = text.slice(idx + 1);
    if (label.split(" ").length <= 9) {
      return (
        <>
          <strong className="font-semibold text-foreground">{label}</strong>
          {rest}
        </>
      );
    }
  }
  return text;
}

function renderBlocks(blocks: Block[], plainLabels: boolean, depth = 0): ReactNode[] {
  return blocks.map((b, i) => {
    switch (b.kind) {
      case "h2":
        return (
          <h2 key={i} className="text-lg md:text-xl font-bold text-foreground pt-4 first:pt-0">
            {b.text}
          </h2>
        );
      case "h3":
        return (
          <h3 key={i} className="text-base md:text-lg font-semibold text-foreground pt-2">
            {b.text}
          </h3>
        );
      case "p":
        return <p key={i}>{b.text}</p>;
      case "ul":
        return (
          <ul key={i} className={`${depth > 0 ? "list-[circle]" : "list-disc"} pl-6 md:pl-8 space-y-2 marker:text-primary`}>
            {b.items.map((item, j) => (
              <li key={j} className="pl-1">{plainLabels ? item : withLabel(item)}</li>
            ))}
          </ul>
        );
      case "ol":
        return (
          <ol key={i} className="list-decimal pl-6 md:pl-8 space-y-3 marker:font-semibold">
            {b.items.map((item, j) => (
              <li key={j} className="pl-1">
                <span className={item.children.length ? "font-semibold text-foreground" : ""}>{item.text}</span>
                {item.children.length > 0 && <div className="mt-2 space-y-2">{renderBlocks(item.children, plainLabels, depth + 1)}</div>}
              </li>
            ))}
          </ol>
        );
      default:
        return null;
    }
  });
}

export function PolicyText({ text, plainLabels = false }: { text: string; plainLabels?: boolean }) {
  if (looksLikeHtml(text)) {
    const html = plainLabels ? text.replace(/<\/?(strong|b)\b[^>]*>/gi, "") : text;
    return <div className="space-y-4 policy-html" dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return <div className="space-y-4">{renderBlocks(parse(text), plainLabels)}</div>;
}

export default PolicyText;

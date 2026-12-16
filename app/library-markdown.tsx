import type { ReactNode } from "react";
import { safeWebUrl } from "./library";

const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
const languageFence = /^ {0,3}```[^`]*$/;
const endFence = /^ {0,3}```\s*$/;
const divider = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const quote = /^ {0,3}> ?(.*)$/;
const unordered = /^ {0,3}[-+*]\s+(.+)$/;
const ordered = /^ {0,3}(\d{1,9})\.\s+(.+)$/;
const headingElements = ["h3", "h4", "h5", "h6", "h6", "h6"] as const;

function inline(text: string) {
  const pattern = /(!?)\[([^\]\n]{0,250})\]\(([^)\s]{1,2048})\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|(?<!\w)_([^_\n]+)_(?!\w)/g;
  const nodes: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const [raw, image, label, url, code, bold, boldUnderscore, italic, italicUnderscore] = match;
    const start = match.index;
    if (start > end) nodes.push(text.slice(end, start));
    if (image) nodes.push(label ? `[Image: ${label}]` : "[Image]");
    else if (url) {
      const href = safeWebUrl(url);
      nodes.push(href ? <a key={start} href={href} target="_blank" rel="noopener noreferrer">{label || href}</a> : label);
    } else if (code) nodes.push(<code key={start}>{code}</code>);
    else if (bold || boldUnderscore) nodes.push(<strong key={start}>{bold ?? boldUnderscore}</strong>);
    else nodes.push(<em key={start}>{italic ?? italicUnderscore}</em>);
    end = start + raw.length;
  }
  if (end < text.length) nodes.push(text.slice(end));
  return nodes;
}

function unfoldsParagraph(line: string) {
  return Boolean(line.trim()) && !heading.test(line) && !languageFence.test(line) && !divider.test(line)
    && !quote.test(line) && !unordered.test(line) && !ordered.test(line);
}

export function LibraryMarkdown({ body }: { body: string }) {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const start = index;
    const line = lines[index++];
    if (!line.trim()) continue;

    const title = heading.exec(line);
    if (title) {
      const Heading = headingElements[title[1].length - 1];
      blocks.push(<Heading key={start}>{inline(title[2].replace(/\s+#+\s*$/, ""))}</Heading>);
      continue;
    }
    if (languageFence.test(line)) {
      const code: string[] = [];
      while (index < lines.length && !endFence.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      blocks.push(<pre key={start}><code>{code.join("\n")}</code></pre>);
      continue;
    }
    if (divider.test(line)) {
      blocks.push(<hr key={start} />);
      continue;
    }
    const quoted = quote.exec(line);
    if (quoted) {
      const text = [quoted[1]];
      let next: RegExpExecArray | null;
      while (index < lines.length && (next = quote.exec(lines[index]))) {
        text.push(next[1]);
        index++;
      }
      blocks.push(<blockquote key={start}>{inline(text.join("\n"))}</blockquote>);
      continue;
    }
    const bullet = unordered.exec(line);
    const numbered = ordered.exec(line);
    if (bullet || numbered) {
      const pattern = numbered ? ordered : unordered;
      const text = [numbered ? numbered[2] : bullet![1]];
      let next: RegExpExecArray | null;
      while (index < lines.length && (next = pattern.exec(lines[index]))) {
        text.push(next[numbered ? 2 : 1]);
        index++;
      }
      const items = text.map((item, position) => <li key={position}>{inline(item)}</li>);
      blocks.push(numbered
        ? <ol key={start} start={Number(numbered[1])}>{items}</ol>
        : <ul key={start}>{items}</ul>);
      continue;
    }

    const paragraph = [line];
    while (index < lines.length && unfoldsParagraph(lines[index])) paragraph.push(lines[index++]);
    blocks.push(<p key={start}>{inline(paragraph.join("\n"))}</p>);
  }

  return <div className="library-markdown">{blocks.length ? blocks : <p className="library-muted">Your preview will appear here.</p>}</div>;
}

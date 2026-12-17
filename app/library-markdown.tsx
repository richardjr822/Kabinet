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

function tableCells(line: string) {
  const cells = line.trim().split(/(?<!\\)\|/);
  if (cells[0] === "") cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells.map(cell => cell.trim().replaceAll("\\|", "|"));
}

function tableHeader(lines: string[], start: number) {
  if (!lines[start].includes("|") || !lines[start + 1]?.includes("|")) return;
  const separators = tableCells(lines[start + 1]);
  if (separators.length < 2 || !separators.every(cell => /^:?-+:?$/.test(cell))) return;
  const headers = tableCells(lines[start]);
  if (headers.length === separators.length) return headers;
}

export function MarkdownBlocks({ body, tables = false }: { body: string; tables?: boolean }) {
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

    const headers = tables && tableHeader(lines, start);
    if (headers) {
      index++;
      const rows: string[][] = [];
      while (index < lines.length && lines[index].includes("|")) {
        const cells = tableCells(lines[index]);
        if (cells.length !== headers.length) break;
        rows.push(cells);
        index++;
      }
      blocks.push(
        <div key={start} className="markdown-table">
          <table>
            <thead><tr>{headers.map((cell, column) => <th key={column} scope="col">{inline(cell)}</th>)}</tr></thead>
            <tbody>{rows.map((row, position) => (
              <tr key={position}>{row.map((cell, column) => <td key={column}>{inline(cell)}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      );
      continue;
    }

    const paragraph = [line];
    while (index < lines.length && unfoldsParagraph(lines[index]) && !(tables && tableHeader(lines, index)))
      paragraph.push(lines[index++]);
    blocks.push(<p key={start}>{inline(paragraph.join("\n"))}</p>);
  }

  return blocks;
}

export function LibraryMarkdown({ body }: { body: string }) {
  return <div className="library-markdown">{body.trim()
    ? <MarkdownBlocks body={body} />
    : <p className="library-muted">Your preview will appear here.</p>}</div>;
}

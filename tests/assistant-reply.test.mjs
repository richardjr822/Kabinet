import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `
      import { createElement } from "react";
      import { renderToStaticMarkup } from "react-dom/server.edge";
      import { AssistantReply } from "./app/AssistantReply.tsx";
      export const render = (text, streaming) =>
        renderToStaticMarkup(createElement(AssistantReply, { text, streaming }));
    `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  platform: "node",
  define: { "process.env.NODE_ENV": '"production"' },
  write: false,
});
const { render } = await import("data:text/javascript;base64," + Buffer.from(bundle.contents).toString("base64"));

test("Pip unwraps single-response JSON without hiding confirmations or incomplete saved replies", () => {
  const reply = JSON.stringify({ response: "Understood.\n**No tasks** recorded." });
  for (const streaming of [true, false]) {
    assert.match(render(reply, streaming), /<p>Understood.\n<strong>No tasks<\/strong> recorded\.<\/p>/);
  }
  assert.match(render(reply + "\nNo changes made."), /recorded\.\nNo changes made\./);
  for (const fragment of ["{", '{ "resp', reply.slice(0, -1)]) assert.equal(render(fragment, true), "");
  assert.match(render(reply.slice(0, -1)), /response/);
  assert.match(render('{"response":"hi","count":2}'), /count/);
  assert.match(render('{"response":42}'), /42/);
  assert.match(render("```json\n" + reply + "\n```"), /<pre><code>.*response/);
});

test("Pip formats streamed and saved capability tables, lists and escaped pipes", () => {
  const text = "**Pip’s Capabilities**\n| Area | What Pip Can Do |\n|:---|---:|\n| **Tasks** | Plan \\| review |\n\n- One\n- Two";
  for (const streaming of [true, false]) {
    const html = render(text, streaming);
    assert.match(html, /<strong>Pip’s Capabilities<\/strong>/);
    assert.match(html, /<th scope="col">Area<\/th><th scope="col">What Pip Can Do<\/th>/);
    assert.match(html, /<td><strong>Tasks<\/strong><\/td><td>Plan \| review<\/td>/);
    assert.match(html, /<ul><li>One<\/li><li>Two<\/li><\/ul>/);
  }
  assert.doesNotMatch(render("A | B\n---\n1 | 2"), /<table>/);
  assert.match(render("A | B\n-|-\n1 | 2"), /<table>/);
});

test("Pip treats HTML and remote images as text and limits links to safe web URLs", () => {
  const html = render("<script>bad()</script> ![x](https://example.org) [bad](javascript:alert) [safe](https://example.org)");
  assert.doesNotMatch(html, /<script|<img|javascript:/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /href="https:\/\/example.org\/" target="_blank" rel="noopener noreferrer"/);
});

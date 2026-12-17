import { memo } from "react";
import { MarkdownBlocks } from "./library-markdown";

// The Worker appends this confirmation outside the model's response.
const noChanges = "\nNo changes made.";

function replyBody(text: string, streaming: boolean) {
  const value = text.trim();
  if (!value.startsWith("{")) return text;
  const suffix = value.endsWith(noChanges) ? noChanges : "";
  const json = value.slice(0, value.length - suffix.length);
  if (json.endsWith("}")) {
    try {
      const data = JSON.parse(json);
      if (Object.keys(data).length === 1 && typeof data.response === "string" && data.response.trim())
        return data.response + suffix;
    } catch {
      // Preserve malformed examples and unrelated JSON verbatim.
    }
  } else if (streaming && ('{"response":'.startsWith(value.replace(/\s/g, "")) || /^\{\s*"response"\s*:/.test(value))) {
    return "";
  }
  return text;
}

export const AssistantReply = memo(function AssistantReply({ text, streaming = false }: {
  text: string;
  streaming?: boolean;
}) {
  const body = replyBody(text, streaming);
  if (!body.trim()) return null;
  return (
    <div className="ai-reply" aria-hidden={streaming || undefined}>
      <MarkdownBlocks body={body} tables />
    </div>
  );
});

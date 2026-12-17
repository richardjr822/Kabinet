export type Tool = { name: string; description: string; parameters: Record<string, unknown> };
export type Input = {
  instructions: string;
  messages: { role: "user" | "assistant"; content: string }[];
  tool?: Tool;
};
export type Call = { name: string; arguments: unknown };
export type Adapter = (
  input: Input,
  delta: (text: string) => void,
  signal?: AbortSignal,
) => Promise<Call | null>;

export type AssistantEnv = {
  GROQ_API_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  OPENAI_SECONDARY_API_KEY?: string;
  OPENAI_SECONDARY_MODEL?: string;
};

export function configuredProviders(env: AssistantEnv, local: boolean) {
  const providers = new Map<string, Adapter>();
  if (local) {
    for (const name of ["Demo A", "Demo B"])
      providers.set(name, async (input, delta) => {
        const data = JSON.parse(input.messages.at(-1)!.content);
        const start = data.prompt.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)?.[0];
        if (input.tool?.name === "prepare_workspace") {
          const move = /^move (?:my )?work session (.+) to \d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/i.exec(data.prompt.trim());
          return move ? { name: input.tool.name, arguments: {
            mode: "move", lookups: [{ area: "calendar_entries", query: move[1] }],
          } } : null;
        }
        if (data.session && start) {
          delta("Checking availability…");
          return {
            name: "move_session",
            arguments: { id: data.session.id, revision: data.session.revision, starts_at: start },
          };
        }
        delta(name + " is offline. ");
        if (data.details?.agenda) delta(data.details.agenda);
        else if (data.records?.length) delta(data.records.map((row: Record<string, string>) =>
          row.title ?? row.name ?? row.day ?? row.feature ?? row.area).join("\n"));
        else delta("Try asking for your schedule or say “Move work session Writing to 2030-06-01T14:00”.");
        return null;
      });
    return providers;
  }
  if (env.OPENAI_API_KEY && env.OPENAI_MODEL)
    providers.set("OpenAI", openAI(env.OPENAI_API_KEY, env.OPENAI_MODEL));
  if (env.OPENAI_SECONDARY_API_KEY && env.OPENAI_SECONDARY_MODEL) {
    providers.set("OpenAI 2", openAI(env.OPENAI_SECONDARY_API_KEY, env.OPENAI_SECONDARY_MODEL));
  }
  if (env.GROQ_API_KEY) {
    providers.set("Groq 120B", groq(env.GROQ_API_KEY, "openai/gpt-oss-120b"));
    providers.set("Groq", groq(env.GROQ_API_KEY, "openai/gpt-oss-20b"));
  }
  return providers;
}

const maxResponseBytes = 4 * 1024 * 1024;

// A disconnected stream may end after a data line but before the event's blank line.
async function* responseEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let pending = "";
  let previousCR = false;
  let data: string[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      size += chunk.value.byteLength;
      if (size > maxResponseBytes) throw new Error("Response too large");
      let text = decoder.decode(chunk.value, { stream: true });
      if (!text) continue;
      if (previousCR && text.startsWith("\n")) text = text.slice(1);
      previousCR = text.endsWith("\r");
      const lines = (pending + text).split(/\r\n|\r|\n/);
      pending = lines.pop()!;
      for (const line of lines) {
        if (line === "") {
          if (data.length) {
            const payload = data.join("\n");
            data = [];
            if (payload) yield payload;
          }
        } else if (line === "data" || line.startsWith("data:")) {
          const value = line.slice(5);
          data.push(value.startsWith(" ") ? value.slice(1) : value);
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Only completed responses can authorize a tool. Never forward raw events or API errors.
export function openAI(key: string, model: string): Adapter {
  return async ({ instructions, messages, tool }, delta, signal) => {
    const timeout = AbortSignal.timeout(60000);
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        store: false,
        stream: true,
        model,
        instructions,
        input: messages,
        max_output_tokens: 4096,
        parallel_tool_calls: false,
        tools: tool ? [{ type: "function", ...tool, strict: true }] : [],
      }),
    });
    const contentType = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    if (!response.ok || !response.body || contentType !== "text/event-stream") {
      await response.body?.cancel().catch(() => {});
      throw new Error("Provider unavailable");
    }
    for await (const payload of responseEvents(response.body)) {
      const event = JSON.parse(payload);
      switch (event?.type) {
        case "response.output_text.delta":
        case "response.refusal.delta":
          if (typeof event.delta === "string" && event.delta) delta(event.delta);
          break;
        case "response.completed": {
          if (event.response?.status !== "completed" || !Array.isArray(event.response.output))
            throw new Error("Incomplete");
          const calls = event.response.output.filter(
            (item: { type: string }) => item?.type === "function_call",
          );
          if (!calls.length) return null;
          const [call] = calls;
          if (
            calls.length !== 1 ||
            call.name !== tool?.name ||
            typeof call.arguments !== "string" ||
            (call.status !== undefined && call.status !== "completed")
          )
            throw new Error("Invalid function call");
          return { name: call.name, arguments: JSON.parse(call.arguments) };
        }
        case "error":
        case "response.failed":
        case "response.incomplete":
          throw new Error("Incomplete");
      }
    }
    throw new Error("Interrupted");
  };
}

// Only these fixed, user-facing errors may cross the provider boundary.
export class ProviderError extends Error {}

function groq(key: string, model: string): Adapter {
  return async ({ instructions, messages, tool }, delta, signal) => {
    const timeout = AbortSignal.timeout(60000);
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      redirect: "manual",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: instructions }, ...messages],
        stream: true,
        include_reasoning: false,
        reasoning_effort: "low",
        max_completion_tokens: 2048,
        ...(tool && { tools: [{ type: "function", function: tool }], parallel_tool_calls: false }),
      }),
    }).catch(() => {
      throw new ProviderError("Could not reach Groq. No changes were made. Try again in a moment.");
    });
    if (!response.ok || !response.body ||
        response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "text/event-stream") {
      await response.body?.cancel().catch(() => {});
      if (response.status === 429) throw new ProviderError("Groq reached its rate limit. Wait before retrying.");
      if (response.status === 413) throw new ProviderError("Try a shorter chat or a more specific request.");
      throw new ProviderError("Groq is unavailable. Check the provider configuration or try again later.");
    }

    // Chat Completions fragments a function call across events. Do not authorize
    // an action until both the finish reason and the terminal event have arrived.
    let finish = "", name = "", args = "", id = "";
    for await (const payload of responseEvents(response.body)) {
      if (payload === "[DONE]") {
        if (finish === "stop" && !name && !args && !id) return null;
        if (finish === "tool_calls" && tool && name === tool.name && id && args)
          return { name, arguments: JSON.parse(args) };
        throw new ProviderError("Groq returned an incomplete reply. No changes were made. Try again.");
      }
      const event = JSON.parse(payload);
      if (event?.error || !Array.isArray(event?.choices))
        throw new ProviderError("Groq interrupted the reply. No changes were made. Try again.");
      if (!event.choices.length) continue;
      const [choice] = event.choices;
      if (finish || event.choices.length !== 1 || choice.index !== 0) throw new Error("Unexpected choice");
      const part = choice.delta;
      if (typeof part?.content === "string" && part.content) delta(part.content);
      if (part?.tool_calls != null && (!Array.isArray(part.tool_calls) || part.tool_calls.length)) {
        const calls = part.tool_calls;
        if (!tool) throw new ProviderError("No changes made. Say which record to change and how.");
        if (!Array.isArray(calls) || calls.length !== 1 || calls[0].index !== 0)
          throw new ProviderError("Groq proposed multiple actions. Nothing was saved. Try one action at a time.");
        const [call] = calls;
        if ((call.type && call.type !== "function") || (id && call.id && id !== call.id) ||
            (call.id != null && typeof call.id !== "string") ||
            (call.function?.name != null && typeof call.function.name !== "string") ||
            (call.function?.arguments != null && typeof call.function.arguments !== "string"))
          throw new Error("Invalid tool");
        id ||= call.id ?? "";
        name += call.function?.name ?? "";
        args += call.function?.arguments ?? "";
        if (!tool.name.startsWith(name) || args.length > 64000) throw new Error("Invalid tool");
      }
      if (choice.finish_reason != null) {
        if (choice.finish_reason !== "stop" && choice.finish_reason !== "tool_calls")
          throw new ProviderError("Groq could not finish the reply. Try a shorter request.");
        finish = choice.finish_reason;
      }
    }
    throw new ProviderError("The Groq stream ended early. No changes were made. Try again.");
  };
}

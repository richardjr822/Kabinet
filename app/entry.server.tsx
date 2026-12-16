import { renderToReadableStream } from "react-dom/server";
import { ServerRouter, type EntryContext } from "react-router";

// Replace the router's default error-object logging. Exceptions may contain private inputs.
export function handleError() {
  console.error("Workspace request failed.");
}

export default async function renderDocument(
  request: Request,
  status: number,
  headers: Headers,
  context: EntryContext,
) {
  let renderFailed = false;
  const stream = await renderToReadableStream(
    <ServerRouter context={context} url={request.url} />,
    {
      signal: request.signal,
      onError() {
        renderFailed = true;
      },
    },
  );

  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(stream, { headers, status: renderFailed ? 500 : status });
}

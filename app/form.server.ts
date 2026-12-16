const idPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

// A 50,000-character note can use nine URL-encoded bytes per UTF-16 unit.
export async function readWorkspaceForm(request: Request) {
  const limit = 512 * 1024;
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^(application\/x-www-form-urlencoded|multipart\/form-data)(;|$)/i.test(type) || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        return "oversize";
      }
      chunks.push(value.slice());
    }
    return await new Response(new Blob(chunks), { headers: { "Content-Type": type } }).formData();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function isId(value: FormDataEntryValue | null): value is string {
  return typeof value === "string" && value.length === 36 && idPattern.test(value);
}

export function readInteger(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || !value || /\D/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

// Only server-created forms can stage a write. Existing actions still validate
// their fields and build the exact same revision-guarded statement.
export function stagedForm() {
  const statements: D1PreparedStatement[] = [];
  return Object.assign(new FormData(), { statements });
}

export async function write(form: FormData, statement: D1PreparedStatement) {
  if ("statements" in form && Array.isArray(form.statements)) {
    // The batch must check changes() immediately after this statement.
    form.statements.push(statement);
    return true;
  }
  return (await statement.run()).meta.changes > 0;
}

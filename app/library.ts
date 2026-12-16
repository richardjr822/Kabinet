export const libraryLimits = {
  title: 160,
  note: 50_000,
  url: 2_048,
  description: 500,
  folder: 80,
  tag: 32,
  tags: 12,
  search: 120,
};

export type LibraryKind = "note" | "bookmark";

export type LibraryFolder = {
  id: string;
  name: string;
  revision: number;
};

type LibraryItem = {
  id: string;
  title: string;
  folder_id: string | null;
  updated_at: number;
  revision: number;
};

export type LibraryNote = LibraryItem & { kind: "note"; body: string };
export type LibraryBookmark = LibraryItem & { kind: "bookmark"; url: string; description: string; tags: string[] };
export type LibraryRecord = LibraryNote | LibraryBookmark;
export type LibraryListItem = (LibraryItem & { kind: "note"; excerpt: string }) | LibraryBookmark;

export type LibraryFilters = { kind: LibraryKind; folder: string; tag: string; page: number };
export type LibraryIndex = { items: LibraryListItem[]; hasMore: boolean };
export type LibrarySearch = LibraryFilters & LibraryIndex & { query: string };

export type LibraryActionResult =
  | { saved: true; id?: string; search?: LibrarySearch }
  | { error: string; status?: number; conflict?: true };

export function safeWebUrl(value: string) {
  const input = value.trim();
  if (input.length > libraryLimits.url || !/^https?:\/\/[^/?#]/i.test(input) || /[\s\\\u0000-\u001f\u007f]/.test(input)) {
    return undefined;
  }
  try {
    const url = new URL(input);
    if ((url.protocol === "https:" || url.protocol === "http:") && url.hostname
      && !url.username && !url.password && url.href.length <= libraryLimits.url) {
      return url.href;
    }
  } catch {
    return undefined;
  }
}

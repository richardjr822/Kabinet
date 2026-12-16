import { useEffect } from "react";
import { useFetcher, useRevalidator } from "react-router";
import type { loadRoutines } from "./routines.server";
import type { JournalDays } from "./routines";

export type RoutinesData = Awaited<ReturnType<typeof loadRoutines>>;
type RoutineResponse = { saved: true; revision?: number; search?: JournalDays } | { error: string };

export const fullDate = new Intl.DateTimeFormat("en-PH", {
  weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
});

export const monthDate = new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric", timeZone: "UTC" });

export function dateTime(day: string) {
  return new Date(`${day}T00:00:00Z`);
}

export function useRoutineFetcher() {
  const fetcher = useFetcher<RoutineResponse>();
  const { revalidate } = useRevalidator();
  const busy = fetcher.state !== "idle";
  const error = !busy && fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;

  useEffect(() => {
    if (error) void revalidate();
  }, [error, revalidate]);

  return { fetcher, busy, error };
}

export function RoutineError({ error }: { error: string | null | undefined }) {
  return error ? <p className="error routine-error" role="alert">{error}</p> : null;
}

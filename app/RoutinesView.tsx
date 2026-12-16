import { HabitsView } from "./routines-habits";
import { JournalView } from "./routines-journal";
import type { loadRoutines } from "./routines.server";
import "./routines.css";

export function RoutinesView({ data, today }: { data: Awaited<ReturnType<typeof loadRoutines>>; today: string }) {
  return <div className="routines">
    {data.view === "habits" ? <HabitsView data={data} today={today} /> : <JournalView data={data} today={today} />}
  </div>;
}

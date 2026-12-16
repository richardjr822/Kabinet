const paths = {
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0 M16 16l5 5",
  sidebar: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2z M9 4v16",
  more: "M5 12h.4m6.4 0h.4m6.4 0h.4",
  enter: "M20 5v10H4m6-6-6 6 6 6",
  light: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5 19 19 M5 19l1.5-1.5 M17.5 6.5 19 5",
  dark: "M21 13A9 9 0 0 1 11 3a9.1 9.1 0 1 0 10 10Z",
  play: "M6 4l13 8-13 8z",
  assistant: "M8 18H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-5l-5 4z M8 9h8 M8 13h5",
  settings: "M3 7h3 M11 7h10 M3 17h10 M18 17h3 M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0 M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0",
  dashboard: "M4 4h6v8H4z M14 4h6v5h-6z M4 16h6v4H4z M14 13h6v7h-6z",
  tasks: "M3 6l2 2 4-5 M12 6h9 M3 13l2 2 4-5 M12 13h9 M4 20h3 M12 20h9",
  board: "M3 4h18v16H3z M9 4v16 M15 4v16 M5.5 8h1 M11.5 12h1 M17.5 8h1",
  projects: "M3 7V5h7l2 2h9v12H3z M3 10h18",
  calendar: "M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3z M7 3v4 M17 3v4 M3 10h18 M8 15h.5 M12 15h.5 M16 15h.5",
  focus: "M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16 M10 2h4 M18 7l2-2 M12 9v4l3 2",
  finances: "M20 8V5a1 1 0 0 0-1-1H6a3 3 0 0 0-3 3v10q0 3 3 3h14V8H6q-3 0-2-3 M21 12h-5v4h5z",
  habits: "M20 11a8.5 8.5 0 1 1-6-7 M8 11l4 4 9-11",
  notes: "M5 3h14v13l-5 5H5z M14 21v-5h5 M9 8h6 M9 12h4",
  bookmarks: "M6 21V5q0-2 2-2h8q2 0 2 2v16l-6-4z",
  journal: "M6 3h13v18H6q-2 0-2-2V5q0-2 2-2z M8 3v18 M12 8h4 M12 12h3",
  alerts: "M5 16q1-3 1-7a6 6 0 0 1 12 0q0 4 2 8H4z M10 20q2 3 4 0",
  customize: "M3 7h3 M11 7h10 M3 17h10 M18 17h3 M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0 M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0",
  close: "M6 6l12 12M6 18 18 6",
  up: "M6 14l6-6 6 6",
  send: "M12 20V4 M5 11l7-7 7 7",
  history: "M3 5v5h5 M3.5 10a9 9 0 1 1 1 7 M12 7v5l3 2",
  down: "M6 10l6 6 6-6",
  open: "M10 6l6 6-6 6",
  plus: "M5 12h14 M12 5v14",
  edit: "M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1z M14 6l4 4",
  grip: "M8 5v.5 M16 5v.5 M8 12v.5 M16 12v.5 M8 19v.5 M16 19v.5",
  check: "M5 12l5 5 9-10",
  external: "M6 18 18 6 M7 6h11v11",
};
export function Icon({ name, size = 19 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={name === "grip" ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}

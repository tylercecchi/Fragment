// A few plain line icons, drawn at 16px on a 24px grid.

const paths = {
  bookmark: "M6 3.5h12v17l-6-4.2-6 4.2z",
  canvas: "M4 4h16v16H4zM4 9h16M9 9v11",
  plus: "M12 5v14M5 12h14",
  close: "M6 6l12 12M18 6L6 18",
  back: "M15 5l-7 7 7 7",
  note: "M5 5h14M5 10h14M5 15h9",
  summary: "M5 6h14M5 11h14M5 16h8M17 14v6M14 17h6",
  frame: "M4 4h16v16H4zM4 9h16",
  check: "M5 12.5l4.5 4.5L19 7",
  panel: "M4 4h16v16H4zM9 4v16",
  thread: "M3 14c3-7 6-7 9 0s6 7 9 0",
  chevron: "M7 10l5 5 5-5",
  compare: "M4 5h7v14H4zM13 5h7v14h-7z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5a1 1 0 1 1-2 0a1 1 0 1 1 2 0z",
  agent: "M5 6h5v5H5zM14 13h5v5h-5zM10 8.5h3a2 2 0 0 1 2 2V13",
  trash: "M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5",
  handoff: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  person: "M15.5 8a3.5 3.5 0 1 1-7 0a3.5 3.5 0 1 1 7 0zM5 20c.8-3.5 3.6-5.5 7-5.5s6.2 2 7 5.5",
  ask: "M20.5 12a8.5 8.5 0 1 1-17 0a8.5 8.5 0 1 1 17 0zM9.6 9.6a2.4 2.4 0 1 1 3.4 2.2c-.6.3-1 .8-1 1.4v.6M12 16.8v.1",
  edit: "M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4",
  redo: "M19 12a7 7 0 1 1-2.05-4.95M19 4.5V8h-3.5",
  more: "M7 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0zM13.5 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0zM20 12a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0z",
};

export type IconName = keyof typeof paths;

export function Icon({ name, filled }: { name: IconName; filled?: boolean }) {
  return (
    <svg className="icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d={paths[name]}
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

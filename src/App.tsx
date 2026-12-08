import { useEffect, useState } from "react";
import type { Project } from "../shared/types";
import { request, useHashRoute, useResource } from "./api";
import { LAST_PROJECT, PROJECT_CREATED } from "./newProjectEvent";
import { ProjectView } from "./ProjectView";
import { AppHeader } from "./AppHeader";

export function App() {
  return (
    <div className="app">
      <AppHeader />
      {/* Bluescale for images (the Closest design's parti): grey by luminance, then screened with the accent; transparent stays transparent. */}
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true" focusable="false">
        <filter id="parti-bluescale" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0.012  0 0 0 0 1  0 0 0 1 0" />
        </filter>
      </svg>
      <div className="app-body"><Routes /></div>
    </div>
  );
}

function Routes() {
  const [route, navigate] = useHashRoute();
  // Remember the project you're in, so going home comes back to it.
  useEffect(() => { if (route[0] === "p" && route[1]) localStorage.setItem(LAST_PROJECT, route[1]); }, [route]);
  if (route[0] === "p" && route[1]) {
    const section = route[2];
    return (
      <ProjectView
        key={route[1]}
        projectId={route[1]}
        view={section === "call" ? "call" : section === "export" ? "export" : section === "s" && route[3] ? "screen" : "canvas"}
        screenId={section === "s" ? (route[3] ?? null) : null}
        draftId={route[4] === "d" ? (route[5] ?? null) : null}
        noteId={section === "n" ? (route[3] ?? null) : null}
        callKind={section === "call" && route[3] === "flow" ? "flow" : "screen"}
        callFrom={section === "call" && route[3] === "flow" ? (route[4] ?? null) : null}
        navigate={navigate}
      />
    );
  }
  return <Home navigate={navigate} />;
}

/**
 * Home: the project list lives in the header's switcher and settings in the account menu, so home
 * returns to the project you were last in. With no projects yet, it makes one, "Untitled project",
 * and opens it: naming it is optional (rename it from the header), so there's nothing to fill in first.
 */
let firstProject: Promise<Project> | null = null;
function Home({ navigate }: { navigate: (path: string) => void }) {
  const { data: projects, error } = useResource<Project[]>("/api/projects");
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!projects) return;
    if (projects.length === 0) {
      // Once, even if this runs twice.
      firstProject ??= request<Project>("/api/projects", "POST", { name: "Untitled project", device: "mobile" });
      firstProject.then((p) => { window.dispatchEvent(new Event(PROJECT_CREATED)); navigate(`/p/${p.id}`); }, (e: Error) => { firstProject = null; setFailed(e.message); });
      return;
    }
    const last = localStorage.getItem(LAST_PROJECT);
    const target = projects.find((p) => p.id === last) ?? projects[0]!;
    navigate(`/p/${target.id}`);
  }, [projects, navigate]);
  if (error || failed) return <main className="home"><p className="error">{error ?? failed}</p></main>;
  return null;
}

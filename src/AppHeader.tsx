import { useEffect, useRef, useState } from "react";
import { MODEL_CHOICES, type DefaultsLibrary, type ModelChoice, type Project } from "../shared/types";
import { request, useAction, useHashRoute, useResource } from "./api";
import { setThreadSlot } from "./headerSlot";
import { Icon } from "./icons";
import { NewProjectDialog } from "./NewProject";
import { LAST_PROJECT, openNewProject, PROJECT_CREATED, PROJECT_RENAMED } from "./newProjectEvent";

interface Settings {
  provider: "plan" | "api";
  model: ModelChoice;
  hasApiKey: boolean;
  plan: { loggedIn: boolean; plan: string | null; email: string | null; version: string | null; problem: string | null };
}

/** The bar across the top of the app: its name, which leads home, and who's signed in. */
export function AppHeader() {
  const [route] = useHashRoute();
  const projectId = route[0] === "p" ? route[1] ?? null : null;
  return (
    <header className="app-header">
      <a className="app-name" href="#/">Fragment</a>
      <div className="app-header-middle">
        {projectId && <ProjectSwitcher projectId={projectId} />}
        {/* The screen view puts its thread switcher here. */}
        {projectId && <span className="header-thread-slot" ref={setThreadSlot} />}
      </div>
      <div className="app-header-end"><Profile /></div>
      <NewProjectDialog />
    </header>
  );
}

/** Closes a menu on a click outside it, Escape, or moving to another page. */
function useDismiss(open: boolean, setOpen: (open: boolean) => void) {
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const shut = () => setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    window.addEventListener("hashchange", shut);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); window.removeEventListener("hashchange", shut); };
  }, [open, setOpen]);
  return wrap;
}

/** The project you're in, in the middle of the header; opens to switch, rename, or start another. */
function ProjectSwitcher({ projectId }: { projectId: string }) {
  const { data: projects, reload } = useResource<Project[]>("/api/projects");
  const [open, setOpen] = useState(false);
  const wrap = useDismiss(open, setOpen);
  const current = projects?.find((p) => p.id === projectId);
  // The header outlives any one project: fetch the list again when a project is made or renamed,
  // or when it's showing one the list doesn't have yet (a project just created, say).
  useEffect(() => {
    const again = () => void reload();
    window.addEventListener(PROJECT_CREATED, again);
    window.addEventListener(PROJECT_RENAMED, again);
    return () => { window.removeEventListener(PROJECT_CREATED, again); window.removeEventListener(PROJECT_RENAMED, again); };
  }, [reload]);
  const triedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!projects || current || triedFor.current === projectId) return;
    triedFor.current = projectId; // once per project, so a missing one can't loop
    void reload();
  }, [projects, current, projectId, reload]);
  return (
    <div className="project-switcher" ref={wrap}>
      <button className="project-switcher-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Switch project">
        <span className="project-switcher-name">{current?.name ?? "Project"}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div className="project-menu menu" role="menu">
          {(projects ?? []).map((p) => <ProjectRow key={p.id} project={p} current={p.id === projectId} onRenamed={reload} />)}
          <div className="menu-divider" role="separator" />
          <button className="menu-item project-menu-new" role="menuitem" onClick={() => { setOpen(false); openNewProject(); }}>
            <span><Icon name="plus" /> New project</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** One project in the switcher: open it, or (with the pencil that shows on hover) rename it in place. */
function ProjectRow({ project, current, onRenamed }: { project: Project; current: boolean; onRenamed: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const saving = useAction();
  const [confirming, setConfirming] = useState(false);
  const cancel = () => { setEditing(false); setConfirming(false); setName(project.name); };
  // Deleted, the project moves to Fragment's "deleted" folder; if it was open, home opens another.
  const remove = () => void saving.run(async () => {
    await request(`/api/projects/${project.id}`, "DELETE");
    if (localStorage.getItem(LAST_PROJECT) === project.id) localStorage.removeItem(LAST_PROJECT);
    await onRenamed();
    window.dispatchEvent(new Event(PROJECT_RENAMED));
    if (current) window.location.hash = "#/";
  });
  const save = () => {
    const next = name.trim();
    if (!next || next === project.name) { cancel(); return; }
    void saving.run(async () => {
      await request(`/api/projects/${project.id}`, "PATCH", { name: next });
      await onRenamed();
      window.dispatchEvent(new Event(PROJECT_RENAMED));
      setEditing(false);
    });
  };
  if (editing) {
    return (
      <form className="project-menu-edit" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <input className="input" autoFocus value={name} aria-label={`New name for ${project.name}`} maxLength={120}
          onChange={(e) => setName(e.target.value)} onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); } }} />
        <button className="button primary small" disabled={saving.busy || !name.trim()}>Save</button>
        {saving.error && <span className="error">{saving.error}</span>}
      </form>
    );
  }
  // Deleting asks once, in the row itself.
  if (confirming) {
    return (
      <div className="project-delete-confirm" role="group" aria-label={`Delete ${project.name}`}>
        <span>Delete “{project.name}”?</span>
        <span className="project-delete-actions">
          <button type="button" className="button small danger" disabled={saving.busy} onClick={remove}>Delete</button>
          <button type="button" className="link" onClick={() => setConfirming(false)}>Keep it</button>
        </span>
        {saving.error && <span className="error">{saving.error}</span>}
      </div>
    );
  }
  return (
    <div className={`project-menu-row ${current ? "is-current" : ""}`}>
      <a className="menu-item project-menu-item" role="menuitem" href={`#/p/${project.id}`} aria-current={current ? "page" : undefined}>
        <span className="project-menu-name">
          <span className={`project-dot ${current ? "is-on" : ""}`} aria-hidden="true" />
          {project.name}
        </span>
      </a>
      <button className="icon-button project-menu-rename" aria-label={`Rename ${project.name}`} title="Rename" onClick={() => setEditing(true)}>
        <Icon name="edit" />
      </button>
      <button className="icon-button project-menu-rename project-menu-delete" aria-label={`Delete ${project.name}`} title="Delete" onClick={() => setConfirming(true)}>
        <Icon name="trash" />
      </button>
    </div>
  );
}

function Profile() {
  const { data, setData } = useResource<Settings>("/api/settings");
  const [open, setOpen] = useState(false);
  const choosing = useAction();
  const choose = (model: ModelChoice) => void choosing.run(async () => {
    setData(await request<Settings>("/api/settings", "PATCH", { model }));
  });
  const runOn = (provider: "plan" | "api") => void choosing.run(async () => {
    setData(await request<Settings>("/api/settings", "PATCH", { provider }));
  });
  const wrap = useDismiss(open, setOpen);
  const email = data?.plan.loggedIn ? data.plan.email : null;
  const initial = email?.trim()[0]?.toUpperCase();
  const plan = data?.plan.plan ? `Claude ${data.plan.plan[0]!.toUpperCase()}${data.plan.plan.slice(1)}` : "your Claude plan";
  return (
    <div className="profile" ref={wrap}>
      <button className="profile-button" aria-haspopup="menu" aria-expanded={open} aria-label={email ? `Account: ${email}` : "Account"}
        title={email ?? "Account"} onClick={() => setOpen((o) => !o)}>
        {initial ? <span className="profile-initial">{initial}</span> : <Icon name="person" />}
      </button>
      {open && (
        <div className="profile-menu menu" role="menu">
          <div className="profile-who">
            <span className="profile-email">{email ?? "Not signed in"}</span>
            <span className="profile-plan">{data?.provider === "api" ? "Using API credits" : email ? `On ${plan}, through Claude Code` : "Sign in to Claude Code to use your plan"}</span>
          </div>
          {/* What rounds run on: the designer's Claude plan, through Claude Code, or API credits. */}
          {data && (
            <div className="profile-runs-on" role="group" aria-label="Runs on">
              <span className="profile-section-label">Runs on</span>
              <fieldset className="segmented">
                <legend className="sr-only">Runs on</legend>
                <div className="segmented-track">
                  <label title="Every model call goes through Claude Code, signed in with your claude.ai account, and counts against your plan's usage">
                    <input type="radio" name="provider" checked={data.provider === "plan"} disabled={choosing.busy} onChange={() => runOn("plan")} />
                    <span>Your Claude plan</span>
                  </label>
                  <label title="Every model call uses the API key in .env, billed as API credits">
                    <input type="radio" name="provider" checked={data.provider === "api"} disabled={choosing.busy} onChange={() => runOn("api")} />
                    <span>API credits</span>
                  </label>
                </div>
              </fieldset>
              {data.provider === "plan" ? (
                data.plan.problem
                  ? <span className="error">{data.plan.problem}</span>
                  : <span className="profile-model-note">Through Claude Code {data.plan.version}. Rounds count against your plan’s usage limits; Fragment never sees your login.</span>
              ) : data.hasApiKey ? (
                <span className="profile-model-note">Using the API key in .env, billed as API credits.</span>
              ) : (
                <span className="error">No API key found. Add ANTHROPIC_API_KEY to .env and restart, or run on your Claude plan.</span>
              )}
            </div>
          )}
          {/* Which model rounds run on, for the whole app. */}
          <div className="profile-models" role="group" aria-label="Model">
            <span className="profile-section-label">Model</span>
            {MODEL_CHOICES.map((m) => (
              <button key={m.value} role="menuitemradio" aria-checked={data?.model === m.value} disabled={choosing.busy}
                className={`menu-item profile-model ${data?.model === m.value ? "is-current" : ""}`} onClick={() => choose(m.value)}>
                <span className="profile-model-name">{m.label}{data?.model === m.value && <Icon name="check" />}</span>
                <span className="menu-hint">{m.hint}</span>
              </button>
            ))}
            <span className="profile-model-note">If your plan doesn't include the model you choose, rounds use Opus 5.5 instead.</span>
            {choosing.error && <span className="error">{choosing.error}</span>}
          </div>
          <DefaultsLibraryMenu />
          <button className="menu-item" role="menuitem" onClick={() => { setOpen(false); openNewProject(); }}>New project</button>
        </div>
      )}
    </div>
  );
}

/**
 * The defaults library, managed from the profile menu: every set (Fragment's is built in), which one
 * new threads start with, and renaming or deleting your own. Choosing a set for a thread is in its Harness.
 */
function DefaultsLibraryMenu() {
  const lib = useResource<DefaultsLibrary>("/api/defaults-library");
  const action = useAction();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const run = (fn: () => Promise<unknown>) => action.run(async () => { await fn(); await lib.reload(); });
  const sets = lib.data?.sets ?? [];
  return (
    <div className="profile-library" role="group" aria-label="Defaults library">
      <span className="profile-section-label">Defaults library</span>
      <ul className="profile-sets">
        {sets.map((set) => {
          const starts = lib.data?.startWith === set.id;
          return (
            <li key={set.id} className={`profile-set ${starts ? "is-start" : ""}`}>
              {renaming === set.id ? (
                <form className="profile-set-rename" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void run(async () => {
                  await request(`/api/defaults-sets/${set.id}`, "PATCH", { name: name.trim() }); setRenaming(null);
                }); }}>
                  <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Set name"
                    onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setRenaming(null); } }} />
                  <button className="button small" disabled={!name.trim() || action.busy}>Save</button>
                </form>
              ) : (
                <>
                  <button type="button" className="profile-set-start" role="menuitemradio" aria-checked={starts} disabled={action.busy || starts}
                    title={starts ? "New threads start with this set" : "Start new threads with this set"}
                    onClick={() => void run(() => request(`/api/defaults-sets/${set.id}/start-with`, "POST"))}>
                    <span className="profile-set-mark" aria-hidden="true" />
                    <span className="profile-set-name">{set.name}</span>
                    <span className="profile-set-count">{set.count}</span>
                  </button>
                  {!set.builtIn && (
                    <span className="profile-set-tools">
                      <button type="button" className="icon-button" aria-label={`Rename ${set.name}`} title="Rename" onClick={() => { setRenaming(set.id); setName(set.name); }}><Icon name="edit" /></button>
                      <button type="button" className="icon-button" aria-label={`Delete ${set.name}`} title="Delete" disabled={action.busy}
                        onClick={() => void run(() => request(`/api/defaults-sets/${set.id}`, "DELETE"))}><Icon name="trash" /></button>
                    </span>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <span className="profile-model-note">New threads start with the marked set. Save a thread's rules and defaults as a set from its Harness.</span>
      {action.error && <span className="error">{action.error}</span>}
    </div>
  );
}

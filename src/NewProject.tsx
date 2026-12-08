import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Device, Project } from "../shared/types";
import { request, useAction } from "./api";
import { Icon } from "./icons";
import { NEW_PROJECT, PROJECT_CREATED } from "./newProjectEvent";

/**
 * Starting a project: a name and a device, in a small dialog that the account menu, the project
 * switcher and the welcome screen all open. One instance lives in the header.
 */
export function NewProjectDialog() {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [device, setDevice] = useState<Device>("mobile");
  const action = useAction();

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(NEW_PROJECT, show);
    return () => window.removeEventListener(NEW_PROJECT, show);
  }, []);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  const close = () => { dialog.current?.close(); };
  const create = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    void action.run(async () => {
      const project = await request<Project>("/api/projects", "POST", { name: name.trim(), device });
      close();
      setName("");
      window.dispatchEvent(new Event(PROJECT_CREATED));
      window.location.hash = `/p/${project.id}`;
    });
  };

  if (!open) return null;
  return (
    <dialog ref={dialog} className="new-project-dialog" onClose={() => setOpen(false)} aria-label="New project"
      onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <form className="new-project-form" onSubmit={create}>
        <header className="new-project-head">
          <h2>New project</h2>
          <button type="button" className="icon-button" onClick={close} aria-label="Close" title="Close"><Icon name="close" /></button>
        </header>
        <label className="field">
          <span>Name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus required placeholder="e.g. Send Money" />
        </label>
        <fieldset className="segmented">
          <legend>Device</legend>
          <div className="segmented-track">
            {(["mobile", "desktop"] as const).map((d) => (
              <label key={d}>
                <input type="radio" name="new-device" checked={device === d} onChange={() => setDevice(d)} />
                <span>{d === "mobile" ? "Mobile" : "Desktop"}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="new-project-actions">
          <button className="button primary" disabled={action.busy || !name.trim()}>Create project</button>
        </div>
        {action.error && <p className="error">{action.error}</p>}
      </form>
    </dialog>
  );
}

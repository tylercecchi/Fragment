/** Opens the New project dialog from anywhere (the account menu, the project switcher, the welcome screen). */
export const NEW_PROJECT = "fragment:new-project";
export const openNewProject = () => window.dispatchEvent(new Event(NEW_PROJECT));

/** The project last opened, so going home returns to it. */
export const LAST_PROJECT = "fragment.lastProject";

/** A project's name changed, so anything showing it can reload. */
export const PROJECT_RENAMED = "fragment:project-renamed";

/** A project was just made, so lists of projects can fetch again. */
export const PROJECT_CREATED = "fragment:project-created";

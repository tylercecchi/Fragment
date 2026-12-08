/** Fired when the designer picks a design as Closest; the design it names plays the wave. */
export const PICK_WAVE = "fragment:pick-wave";
export const playPickWave = (draftId: string) => window.dispatchEvent(new CustomEvent(PICK_WAVE, { detail: draftId }));

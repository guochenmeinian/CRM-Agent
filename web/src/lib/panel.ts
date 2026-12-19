export const PANEL_KEY = "crmarena.panelW";

export function clampPanel(w: number): number {
  const max = typeof window !== "undefined" ? Math.max(420, Math.floor(window.innerWidth * 0.56)) : 720;
  return Math.max(340, Math.min(max, w));
}

export function panelWidth(): number {
  if (typeof window === "undefined") return 440;
  const w = Number(localStorage.getItem(PANEL_KEY));
  return Number.isFinite(w) && w > 0 ? clampPanel(w) : clampPanel(Math.round(window.innerWidth * 0.34));
}

export const savePanelWidth = (w: number) => localStorage.setItem(PANEL_KEY, String(Math.round(w)));

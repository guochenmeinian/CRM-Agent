/* 右侧面板宽度：拖左边缘调整，记在本地；选题抽屉也用同一个宽度。 */
export const PANEL_KEY = "oa.panelW";
export const PANEL_DEFAULT = 640;
export const PANEL_MIN = 340;
/** 中间对话区至少留这么宽 */
const MAIN_MIN = 460;

/** 左侧栏收起时不占地方 */
const sidebarWidth = () => document.querySelector("aside")?.getBoundingClientRect().width ?? 264;

export const clampPanel = (w: number) =>
  typeof window === "undefined" ? w : Math.round(Math.max(PANEL_MIN, Math.min(w, window.innerWidth - sidebarWidth() - MAIN_MIN)));

export function panelWidth(): number {
  if (typeof window === "undefined") return PANEL_DEFAULT;
  const w = Number(localStorage.getItem(PANEL_KEY));
  return clampPanel(w >= PANEL_MIN ? w : PANEL_DEFAULT);
}

export const savePanelWidth = (w: number) => localStorage.setItem(PANEL_KEY, String(Math.round(w)));

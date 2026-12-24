/** Single-factor experiments. Read once per episode, never from tool arguments. */
export const switches = ["skills", "sql", "context", "preflight", "comparison"] as const;
export type Disabled = typeof switches[number] | "";
export function disabled(raw = process.env.CRM_PI_WITHOUT ?? ""): Disabled {
  if (raw && !switches.some(x => x === raw)) throw Error("Unknown Pi ablation: " + raw);
  return raw as Disabled;
}

/** Resolve optional blocks before task text is inserted. */
export function featurePrompt(template: string, off: Disabled) {
  return template.replace(/\[\[(skills|sql)\|([^|\]]*)(?:\|([^\]]*))?\]\]/g,
    (_, feature, enabled, fallback) => feature === off ? (fallback ?? "") : enabled);
}

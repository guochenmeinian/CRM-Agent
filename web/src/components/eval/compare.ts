import type { BatchTask } from "@/lib/api";

export type Change = "better" | "worse";

/** How a task moved from the compared run to this one. */
export function change(now?: BatchTask, before?: BatchTask): Change | null {
  if (!now || !before || now.score === before.score) return null;
  return now.score > before.score ? "better" : "worse";
}

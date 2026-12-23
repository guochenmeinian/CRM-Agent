import type { Harness } from "@/lib/api";
import { Segmented } from "./Motion";

const LABEL: Record<Harness, string> = { "crm-pi": "CRM Agent", "crmarena-react": "Baseline" };

// Preserve the identity of historical runs without offering retired presets.
const history: Record<string, string> = { ...LABEL, "crm-core": "LangGraph", "crm-agent": "CRM Business" };
export const harnessLabel = (harness?: string) => harness ? history[harness] ?? harness : "Unknown";

export default function HarnessPicker({ value, onChange, disabled }: { value: Harness; onChange: (v: Harness) => void; disabled?: boolean }) {
  return <Segmented label="Agent" value={value} onChange={onChange} disabled={disabled} options={Object.entries(LABEL) as [Harness, string][]} />;
}

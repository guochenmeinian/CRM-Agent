import type { Harness } from "@/lib/api";
import { Segmented } from "./Motion";

const LABEL: Record<Harness, string> = { "crm-pi": "Pi Agent", "crmarena-react": "ReAct 基线" };

// Preserve the identity of historical runs without offering retired presets.
const history: Record<string, string> = { ...LABEL, "crm-core": "LangGraph", "crm-agent": "CRM Business" };
export const harnessLabel = (harness?: string) => harness ? history[harness] ?? harness : "未知";

export default function HarnessPicker({ value, onChange, disabled }: { value: Harness; onChange: (v: Harness) => void; disabled?: boolean }) {
  return <Segmented label="方案" value={value} onChange={onChange} disabled={disabled} options={Object.entries(LABEL) as [Harness, string][]} />;
}

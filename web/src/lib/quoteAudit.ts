// Review notes for Salesforce/CRMArenaPro 8c055f5. Recheck with
// agent/scripts/audit_quote_limits.py when updating the benchmark.
const conflicts: Record<string, string> = {
  "0613": "CloudLink Designer （20 件，上限 15）",
  "0630": "AIOptics Vision （30 件，上限 20）",
  "0674": "AI DesignShift （10 件，上限 7）",
};

export function quoteConflict(taskId: string) {
  const match = /^b2b_(?:interactive_)?(\d{4})$/.exec(taskId);
  return match ? conflicts[match[1]] : undefined;
}

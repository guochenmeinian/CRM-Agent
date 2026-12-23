/** Observable symptoms only. An earlier failed query can be followed by a valid one. */
export function reviewSignals(r: Record<string, unknown>): string[] {
  if (r.free || typeof r.score !== "number" || r.score >= 1) return [];
  const flags: string[] = [];
  const error = String(r.error || "");
  if (/LLM HTTP 429/i.test(error)) flags.push("Model HTTP 429");
  else if (/LLM HTTP \d+/i.test(error)) flags.push("Model HTTP error");
  else if (/timed? ?out|timeout/i.test(error)) flags.push("Timeout");
  else if (error === "Invalid action") flags.push("Invalid action");
  else if (error === "Max turns reached") flags.push("Turn limit");
  else if (error) flags.push("Execution error");
  if (Number(r.query_errors) > 0) flags.push("Query error observed");
  if (!r.completed) flags.push("No submission");
  else if (r.score > 0) flags.push("Partial credit");
  else if (r.reward_metric === "privacy_rejection") flags.push("Privacy check failed");
  else flags.push("Submitted · zero credit");
  return flags;
}

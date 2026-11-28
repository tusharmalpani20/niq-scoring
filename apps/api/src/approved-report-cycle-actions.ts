import { approvedLine, type RuleRow, type SourceText } from "./approved-report-source-lines";

type MatchedClass = { classId: string; panels: readonly { heading: string; guidance: string }[] };
type PhaseAction = SourceText & { phase: string; label: string };

export function buildCycleActions(
  phases: readonly { label: string }[],
  classes: readonly MatchedClass[],
  rows: readonly RuleRow[],
  cycleReferenceIds: string[],
) {
  const actions: PhaseAction[] = [];
  const add = (phase: string, label: string, source: SourceText | undefined) => {
    if (source && phases.some(item => item.label === phase)) actions.push({ phase, label, ...source });
  };
  const watching = (phase: string, pattern: RegExp) => classes.filter(({ panels }) =>
    panels.some(({ heading, guidance }) => heading.startsWith(phase) && pattern.test(guidance)));
  const matched = (phase: string, watch: RegExp, effect: RegExp) => {
    const classIds = new Set(watching(phase, watch).map(item => item.classId));
    return rows.filter(row => effect.test(row.effect) && (row.classId === null ? classIds.size > 0 : classIds.has(row.classId)));
  };

  const nausea = matched("Hot zone", /\bnausea\b/iu, /^nausea\b/iu);
  add("Pre-cycle", "Nausea prevention", approvedLine(nausea, "intervention",
    /^(?:Guideline-based antiemetic prophylaxis by emetic risk is|Antiemetic prophylaxis follows emetic risk and is) prescribed by the oncologist\.$/iu));
  if (watching("Pre-cycle", /(?:^|[:;,\n])\s*hydration status\s*\.?(?=[;,\n]|$)/iu).length) {
    add("Pre-cycle", "Hydration", { text: "Review hydration status before the cycle.", referenceIds: cycleReferenceIds });
  }
  const glucose = matched("Pre-cycle", /\bsteroid-premedication hyperglycaemia\b/iu, /^steroid-premedication hyperglycaemia$/iu);
  add("Pre-cycle", "Steroid premedication", approvedLine(glucose, "intervention",
    /^Glucose monitoring and any glucose-lowering treatment as directed by the oncologist\.$/iu));

  add("Hot zone", "If nausea occurs", approvedLine(nausea, "intervention", /^Small, frequent, bland meals\.$/iu));
  add("Hot zone", "Food odours", approvedLine(nausea, "intervention", /^Avoid strong food odours\.$/iu));
  add("Hot zone", "When to call", approvedLine(nausea, "intervention",
    /^Persistent vomiting, diarrhoea or signs of dehydration: contact the oncologist\.$/iu));

  const neutropenia = matched("Nadir", /\bneutropenia\b/iu, /^neutropenia\b/iu);
  add("Nadir", "Food safety", approvedLine(neutropenia, "intervention",
    /^Follow standard food-safety practice \(hand hygiene, thoroughly cooked food, safe storage\)\.$/iu));
  const mucositis = matched("Nadir", /\bmucositis\b/iu, /\bmucositis\b/iu);
  add("Nadir", "If mouth soreness occurs", approvedLine(mucositis, "intervention",
    /^Mucositis: soft, moist, non-spicy foods\b.+\.$/iu));
  const fever = approvedLine(neutropenia, "escalation", /^RED FLAG: Fever .+ (?:immediately|same day).+\.$/iu);
  add("Nadir", "Fever at any time", fever && { ...fever, text: fever.text.replace(/^RED FLAG:\s*/iu, "") });

  const recovery = matched("Recovery", /\btaste change\b/iu, /^taste change$/iu);
  add("Recovery", "Follow-up", approvedLine(recovery, "intervention", /^Dietitian review each cycle\.$/iu));
  if (watching("Recovery", /(?:^|[;\n])\s*monitor persistent toxicities\.?$/iu).length) {
    add("Recovery", "Persistent symptoms", { text: "Monitor persistent toxicities.", referenceIds: cycleReferenceIds });
  }
  return actions;
}

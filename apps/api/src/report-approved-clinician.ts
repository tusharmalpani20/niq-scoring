import type { ReportEvidence } from "./report-content";

export type ClinicianSourceRow = { id: string; effect: string; intervention: string };
export type ClinicianManagementSummary = { rowId: string; lines: string[] };
export const maxEditedClinicianRows = 16;
const maxLineLength = 260;
const nutritionTarget = /\b(?:kcal\s*\/\s*kg|g(?:\s+protein)?\s*\/\s*kg|mL\s*\/\s*kg)\b/iu;

/** Give the reviewer the whole matched source and keep each selectable ID
 * tied to its original line. The model never writes management language. */
export function clinicianManagementSources(rows: readonly ClinicianSourceRow[], evidence: ReportEvidence[]) {
  const known = new Set(evidence.map(row => row.id));
  return rows.flatMap(({ id, effect, intervention }) => {
    if (!known.has(`possible:toxicity:${id}`)) return [];
    const candidates = intervention.split(/\r?\n/u).flatMap((source, index) => {
      const text = source.trim().replace(/^•\s*/u, "").trim().replace(/\s+([.!?])$/u, "$1");
      return text.length <= maxLineLength && /[.!?]$/u.test(text) && !nutritionTarget.test(text)
        ? [{ id: `${id}:${index + 1}`, text }] : [];
    });
    return candidates.length ? [{ rowId: id, effect, intervention, candidates }] : [];
  });
}

type Sources = ReturnType<typeof clinicianManagementSources>;

export function selectClinicianManagement(value: unknown, sources: Sources): ClinicianManagementSummary[] {
  const selected = new Set<string>(Array.isArray(value) && value.length <= maxEditedClinicianRows * 2
    && value.every(id => typeof id === "string") ? value : []);
  return sources.flatMap(source => {
    const { rowId, candidates } = source;
    // The reviewer sees the full bundle, even if the writer chose only a
    // supporting line from it or suggested an unrelated action.
    const compact = completeBundle(source);
    if (compact) return [compact];
    if (fallbackActions.some(([label]) => label.test(source.effect))) return [];
    const lines = candidates.filter(line => selected.has(line.id)).map(line => line.text);
    return lines.length >= 1 && lines.length <= 2 ? [{ rowId, lines }] : [];
  });
}

// A bounded fallback for recognizable worksheet instructions. Each pattern
// identifies a whole applicable line with required modifiers, never fragments.
const fallbackActions: ReadonlyArray<readonly [RegExp, ...RegExp[]]> = [
  [/^Peripheral neuropathy$/iu, /^Avoid routine high-dose .* supplementation for neuropathy prevention\.$/iu,
    /^Correct only laboratory-confirmed deficiencies under medical supervision\.$/iu],
  [/^Fluid retention$/iu, /^Daily morning weight on the same scale\.$/iu,
    /^Sodium and fluid advice is individualised and set with the oncologist or cardiologist\.$/iu],
  [/hyperglycaemia/iu, /^Consistent carbohydrate portions at each meal\.$/iu,
    /^Glucose monitoring and any glucose-lowering treatment as directed by the oncologist\.$/iu],
  [/^Mucositis\s*·\s*diarrhoea$/iu, /^Mucositis: soft, moist, non-spicy foods\b/iu, /^Diarrhoea: oral rehydration solution\.$/iu],
  [/^Taste changes?$/iu, /^Room-temperature foods, tart or herb flavours as tolerated, plastic cutlery if a metallic taste is reported\.$/iu,
    /^Oral hygiene before meals\.$/iu],
  [/^Nausea\s*·\s*vomiting$/iu, /^(?:Guideline-based )?antiemetic prophylaxis .*\bprescribed by the oncologist\.$/iu,
    /^Small, frequent, bland meals\.$/iu],
  [/^Hypomagnesaemia\b/iu, /^Replacement is guided by laboratory results and prescribed by the oncologist\.$/iu, /^Diet is supportive only\.$/iu],
  [/^Nephrotoxicity$/iu, /^Pre- and post-infusion hydration per protocol, set by the oncologist\.$/iu,
    /^Maintain oral fluids unless restricted\.$/iu],
  [/^Cold dysaesthesia\b/iu, /^Avoid cold drinks, ice and cold foods\.$/iu, /^Take water and food at room temperature or warm\.$/iu],
  [/^Neutropenia\b/iu, /^Follow standard food-safety practice \([^)]*\)\.$/iu, /^A restrictive neutropenic diet is not supported by evidence\.$/iu],
  [/^Reduced intake\s*·\s*weight loss$/iu,
    /^Stepwise: dietary counselling and an enriched diet, then medical nutrition, then enteral nutrition if oral intake remains inadequate\.$/iu,
    /^Energy-restricting diets and fasting around chemotherapy are not recommended\.$/iu],
];

const coupledActions: ReadonlyArray<readonly [RegExp, ...RegExp[]]> = [
  [/^Fluid retention$/iu, /^Keep protein adequate rather than restricting it\.$/iu],
  [/hyperglycaemia/iu, /^Do not reduce overall energy and protein to control glucose\.$/iu],
  [/^Mucositis\s*·\s*diarrhoea$/iu, /^Mucositis: basic oral care \([^)]*\)\.$/iu],
  [/^Nausea\s*·\s*vomiting$/iu,
    /^In moderately malnourished: Plan nutrient-dense small meals around the delayed-nausea days \(about D2–5\)\.$/iu],
  [/^Nephrotoxicity$/iu, /^Kidney issues \(CKD\/AKI\): no fixed numeric nutrition targets\.$/iu,
    /^Avoid NSAIDs and unprescribed herbal products unless approved by the oncologist\.$/iu],
  [/^Cold dysaesthesia\b/iu, /^Serve warm, soft, moist foods if swallowing discomfort occurs\.$/iu],
];

function completeBundle({ rowId, effect, candidates }: Sources[number]): ClinicianManagementSummary | undefined {
  const action = fallbackActions.find(([label]) => label.test(effect));
  if (!action) return undefined;
  const find = (pattern: RegExp) => candidates.find(line => pattern.test(line.text))?.text;
  const lines = action.slice(1).map(find);
  if (!lines.every((line): line is string => Boolean(line))) return undefined;
  const extras = (coupledActions.find(([label]) => label.test(effect)) ?? []).slice(1).map(find);
  return { rowId, lines: [...lines, ...extras.filter((line): line is string => Boolean(line))] };
}

export function defaultClinicianManagement(sources: Sources): ClinicianManagementSummary[] {
  return sources.flatMap(source => {
    const compact = completeBundle(source);
    return compact ? [compact] : [];
  });
}

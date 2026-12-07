import { RADIOTHERAPY_TREATMENT_ID, type NutritionalStatus } from "@niq-scoring/contracts/care-plan-guidance";
import type { MatchedCarePlan } from "@niq-scoring/contracts/care-plan-resolver";
import type { RuleRow, SourceText } from "./approved-report-source-lines";

export type MonitoringRuleRow = RuleRow & { id: string; classLabel: string; actionOwner: string };

type TreatmentCheck = {
  id: string;
  treatmentLabel: string;
  effect?: string;
  checks: string[];
  escalations: string[];
  referenceIds?: string[];
};

const nutritionLabel: Record<NutritionalStatus, string> = {
  well_nourished: "well nourished",
  moderately_nourished: "moderately malnourished",
  severely_malnourished: "malnourished",
};
const statusPrefix = /^In (well nourished|moderately malnourished|(?:severely )?malnourished):\s*/iu;
const ownerPrefix = /^(?:ONCOLOGIST|DIETITIAN):\s*/iu;
const checkStart = /^(?:monitor|check|assess|review|measure|track|record|screen|reassess|counselling)\s+\S/iu;
const monitoringTerms = /\b(?:monitor|monitoring|monitored|checks|checked|follow-up|dietitian (?:review|reassessment)|(?:daily|weekly|monthly|regular)\b[^.;]*\breview)\b/iu;

function ruleLines(text: string): string[] {
  return text.split(/\r?\n/u).map(line => line.trim().replace(/^[•>]\s*/u, "")).filter(Boolean);
}

function isCheck(line: string, status: NutritionalStatus | null, underTreatment: boolean): boolean {
  const qualifier = statusPrefix.exec(line)?.[1]?.toLowerCase().replace(/^severely /u, "");
  if (qualifier && status && qualifier !== nutritionLabel[status]) return false;
  const instruction = line.replace(statusPrefix, "").replace(ownerPrefix, "");
  return checkStart.test(instruction) || monitoringTerms.test(instruction)
    || (underTreatment && /^evaluate\s+\S/iu.test(instruction));
}

export function drugClassMonitoringChecks(rows: readonly MonitoringRuleRow[], status: NutritionalStatus | null,
  displayedInPathway: readonly (SourceText | undefined)[], underTreatment: boolean): TreatmentCheck[] {
  const pathwayLines = new Set(displayedInPathway.flatMap(item => item ? [item.text] : []));
  return rows.flatMap(row => {
    const alreadyShown = (line: string) => row.classId === null && /^reduced intake · weight loss$/iu.test(row.effect)
      && pathwayLines.has(line.replace(/\s+([.!?])$/u, "$1"));
    const checks = [...new Set(ruleLines(row.intervention).concat(ruleLines(row.actionOwner)))]
      .filter(line => isCheck(line, status, underTreatment) && !alreadyShown(line));
    const escalations = [...new Set(ruleLines(row.escalation))].filter(line => !alreadyShown(line));
    return checks.length || escalations.length ? [{
      id: row.id, treatmentLabel: row.classLabel, effect: row.effect, checks, escalations, referenceIds: row.referenceIds,
    }] : [];
  });
}

export function radiationMonitoring(guidance: MatchedCarePlan["treatmentGuidance"]) {
  const treatmentChecks: TreatmentCheck[] = [];
  let oral: SourceText | undefined;
  let enteral: SourceText | undefined;
  for (const row of guidance.filter(item => item.treatmentTypeId === RADIOTHERAPY_TREATMENT_ID)) {
    const source = ruleLines(row.guidance);
    const start = source.findIndex(line => /^Monitoring and red-flag notes\s*:?$/iu.test(line));
    if (start < 0) continue;
    const items = source.slice(start + 1);
    const checks = items.filter(line => /^Monitor\b/iu.test(line));
    const tubeFeeding = items.find(line => /^If intake remains inadequate .+ assess promptly for enteral nutrition\.?$/iu.test(line));
    const oralSupplements = source.find(line => /^Provide regular meals .+add ONS if intake is insufficient\.?$/iu.test(line));
    if (tubeFeeding) enteral ??= { text: tubeFeeding, referenceIds: [] };
    if (oralSupplements) oral ??= { text: oralSupplements, referenceIds: [] };
    const escalations = items.filter(line => !checks.includes(line));
    if (checks.length || escalations.length) {
      treatmentChecks.push({ id: row.id, treatmentLabel: "Radiation therapy", checks, escalations });
    }
  }
  return { treatmentChecks, oral, enteral };
}

import { hasMatchedKidneyCondition, type ReportEvidence, type ReportNarrative } from "./report-content";
import { clinicianManagementSources, defaultClinicianManagement, type ClinicianManagementSummary } from "./report-approved-clinician";
import type { ApprovedFoodGuide } from "./report-approved-food";

export const APPROVED_REPORT_AGENT_POLICY = `Write for the approved NIQ report. At a Glance is rendered from recorded facts and matched rules. The agent does not write, select, rank or assign owners to its priorities. Assess owns numeric nutrition targets, GLIM BMI, the cachexia scale and the weight chart, including any projection. Vital IQ comes from the recorded scan. Anticipate shows the selected cycle guide and the source toxicity table for clinicians. Act shows supported food and symptom actions in plain language, with the selected product plan shown as a separate table. Monitor owns routine follow-up and escalation. Evidence shows references supplied with the selected rules. The report renders measurements, day ranges, targets and product quantities from structured data. Never calculate or reinterpret them and never insert a missing value. Keep existing numeric care instructions and warning thresholds when their applicable source supports them. Keep clinician-facing and patient-facing language distinct. No formatting or drafting of cover content, citations, diagrams or internal evaluation notes is needed. Do not add a sample menu, lab result or treatment schedule. Glossary entries clarify terminology only. Their definitions do not assert that a condition applies to this patient or support additional care.`;

type Classification = { id: string; label: string };
type Priority = { title: string; why: string; action: string; evidenceIds: string[] };
type ClassPrioritySource = {
  id: string; effect: string; riskDots: number | null; intervention: string; rationale: string; actionOwner: string; escalation?: string;
};
type HandoutEntry = { text: string; evidenceIds: string[] };
export type ApprovedPatientPlan = { habits: HandoutEntry[]; symptoms: Array<HandoutEntry & { title: string }> };
type EditorialInput = {
  classification: Classification; evidence: ReportEvidence[]; narrative: ReportNarrative;
  drugClassRows?: readonly ClassPrioritySource[];
  patientPlan?: ApprovedPatientPlan;
  clinicianManagement?: ClinicianManagementSummary[];
  foodGuide?: ApprovedFoodGuide;
};
export type ApprovedReportEditorial = { headline: string; priorities: Priority[]; patientPlan: ApprovedPatientPlan;
  clinicianManagement?: ClinicianManagementSummary[]; foodGuide?: ApprovedFoodGuide };

const presentationText = (text: string) => text.replaceAll("**", "").trim();

const symptomGroups = [
  ["Swallowing difficulty", /\b(?:dysphagia|swallowing (?:problems?|difficult\w*)|problems? while swallowing)\b/iu],
  ["Nausea or vomiting", /\b(?:nausea|vomit\w*)\b/iu],
  ["Sore or dry mouth", /\b(?:mucositis|mouth (?:ulcers?|sores?)|dry mouth|pain while eating)\b/iu],
  ["Taste or smell changes", /\b(?:taste|dysgeusia|smells?)\b/iu],
  ["Bloating or feeling full", /\b(?:bloat\w*|early satiety|feel(?:ing)? full quickly|reflux|acidity)\b/iu],
  ["Loose stools or constipation", /\b(?:diarrh(?:oea|ea)|loose stools?|constipation)\b/iu],
  ["Reduced appetite", /\b(?:no appetite|poor appetite|loss of appetite|decreased appetite)\b/iu],
] as const;

function recordedSymptoms(evidence: ReportEvidence[]) {
  const facts = evidence.flatMap(({ id, text }) => {
    if (!/^fact:(?:assessment_(?:gastrointestinal_symptoms|dietary_symptoms|appetite_status)_|clinician_toxicity_)/u.test(id)) return [];
    const label = /^Assessment records [^:]+: (.+?)\. This does not establish a treatment cause\.$/u.exec(text)?.[1]
      ?? /^Clinician explicitly confirmed (.+?)\. This confirmation does not select or require a guidance row\.$/u.exec(text)?.[1];
    return label ? [{ id, label }] : [];
  });
  return symptomGroups.flatMap(([title, pattern]) => {
    const matched = facts.filter(fact => pattern.test(fact.label)).slice(0, 8);
    if (!matched.length) return [];
    const labels = [...new Map(matched.map(({ label }) => [label.toLocaleLowerCase(), label])).values()];
    return [{ title, labels, evidenceIds: matched.map(row => row.id) }];
  });
}

function completeLines(text: string) {
  return presentationText(text).split(/\r?\n/u).map(line => line.trim()).filter(line => /[.!?]$/u.test(line));
}

function guidanceLines(text: string) {
  return completeLines(text).map(line => line.replace(/^\s*•\s*/u, "").replace(/\s+([.!?])$/u, "$1"));
}

function supportedSymptomFood(title: string, rows: readonly ClassPrioritySource[], known: ReadonlySet<string>) {
  const strategy = title === "Nausea or vomiting"
    ? { effect: /\bnausea\b/iu, action: /^small, frequent, bland meals\.$/iu, title: "Nausea",
      format: (line: string) => `Try ${line[0]!.toLocaleLowerCase()}${line.slice(1)}` }
    : title === "Taste or smell changes"
      ? { effect: /\btaste changes?\b/iu,
        action: /^room-temperature foods, tart or herb flavours as tolerated, plastic cutlery if a metallic taste is reported\.$/iu,
        title: "Taste changes", format: () => "Try room-temperature foods with tart flavours or herbs as tolerated. Use plastic cutlery if you notice a metallic taste." }
    : title === "Swallowing difficulty"
      ? { effect: /\b(?:cold dysaesthesia|swallow\w*)\b/iu,
        action: /^serve warm, soft, moist foods if swallowing discomfort occurs\.$/iu,
        title, format: () => "If swallowing feels uncomfortable, choose warm, soft, moist foods." }
      : undefined;
  if (!strategy) return undefined;
  for (const row of rows) {
    const id = `possible:toxicity:${row.id}`;
    if (!known.has(id) || !strategy.effect.test(row.effect)) continue;
    const line = guidanceLines(row.intervention).find(text => strategy.action.test(text));
    if (!line) continue;
    // The complete matched intake example supplies its own qualifiers. The
    // workbook's medication, monitoring and escalation rows remain separate.
    return { title: strategy.title, text: strategy.format(line), id };
  }
  return undefined;
}

function classMealHabits(rows: readonly ClassPrioritySource[], known: ReadonlySet<string>): HandoutEntry[] {
  // These standalone actions also apply before symptoms occur. The numeric
  // targets and food examples in the same passage belong to their own sections.
  const guides = [
    { pattern: /\bwith a protein source at each meal(?: \([^)]+\))?\.$/iu, text: "Include a protein source at each meal." },
    { pattern: /^energy-restricting diets and fasting around chemotherapy are not recommended\.$/iu,
      text: "Avoid energy-restricting diets and fasting around chemotherapy." },
  ];
  return guides.flatMap(({ pattern, text }) => {
    const row = rows.find(row => known.has(`possible:toxicity:${row.id}`) &&
      /^reduced intake · weight loss$/iu.test(row.effect.trim()) &&
      completeLines(row.intervention).some(line => pattern.test(line.replace(/^\s*•\s*/u, ""))));
    return row ? [{ text, evidenceIds: [`possible:toxicity:${row.id}`] }] : [];
  });
}

function patientHandout({ evidence, narrative, drugClassRows = [], patientPlan }: EditorialInput): ApprovedPatientPlan {
  const known = new Set(evidence.map(row => row.id));
  const renal = hasMatchedKidneyCondition(evidence);
  const nutritionIds = narrative.nutritionAdvice?.evidenceIds.filter(id =>
    id.startsWith("rule:nutrition:") && known.has(id)) ?? [];
  const daily = completeLines(narrative.nutritionAdvice?.text ?? "").filter(text => text.length <= 200 &&
    /^(?:Eat|Choose|Include|Aim to meet|Maintain adequate|Have|Take small)\b/u.test(text));
  const product = evidence.find(row => row.id.startsWith("rule:product:"));
  // On renal plans the complete nutrition passage carries the team qualification.
  // Do not detach a single action from that qualification for the handout.
  const baselineHabits = !renal && nutritionIds.length && nutritionIds.length <= 8
    ? [...new Set(daily)].map(text => ({ text, evidenceIds: nutritionIds })) : [];
  const reviewedHabits = (patientPlan?.habits ?? []).filter(entry => !product ||
    !entry.evidenceIds.every(id => id.startsWith("rule:product:")));
  const habits = [...new Map([...(!renal ? classMealHabits(drugClassRows, known) : []), ...reviewedHabits, ...baselineHabits]
    .map(entry => [entry.text.toLocaleLowerCase().replace(/[.!?]$/u, ""), entry])).values()].slice(0, product ? 4 : 5);
  if (product) habits.push({ text: "Follow the supplement plan in the Supplements section.", evidenceIds: [product.id] });
  const reviewedSymptoms = patientPlan?.symptoms ?? [];
  const used = new Set<ApprovedPatientPlan["symptoms"][number]>();
  const symptoms = recordedSymptoms(evidence).slice(0, 6).map(({ title, labels, evidenceIds }) => {
    const present = title === "Nausea or vomiting" ? labels.some(label => /\bnausea\b/iu.test(label))
      : title === "Taste or smell changes" ? labels.some(label => /\b(?:taste|dysgeusia)\b/iu.test(label)) : title === "Swallowing difficulty";
    const supported = !renal && present ? supportedSymptomFood(title, drugClassRows, known) : undefined;
    const groupPattern = symptomGroups.find(([heading]) => heading === title)?.[1];
    const reviewed = reviewedSymptoms.filter(entry => groupPattern?.test(entry.title) ||
      entry.evidenceIds.some(id => evidenceIds.includes(id)));
    reviewed.forEach(entry => used.add(entry));
    if (supported) return { title: supported.title, text: supported.text, evidenceIds: [...evidenceIds.slice(0, 7), supported.id] };
    if (reviewed[0]) return reviewed[0];
    const label = labels[0]!.toLocaleLowerCase().replace(/\s*\([^)]*\)\s*$/u, "");
    const symptom = label === "dysphagia" ? "swallowing difficulties" : label;
    const heading = labels.length === 1 && /^bloating$/iu.test(label) ? "Bloating" : title;
    return { title: heading, text: symptom.length <= 180 ? `Tell your care team about ${symptom}.` : "Tell your care team about this symptom.", evidenceIds };
  });
  return { habits, symptoms: [...symptoms, ...reviewedSymptoms.filter(entry => !used.has(entry))].slice(0, 6) };
}

function rulePriorities({ drugClassRows = [], evidence }: EditorialInput): Priority[] {
  const known = new Set(evidence.map(row => row.id));
  return drugClassRows.flatMap(({ id, effect, rationale, actionOwner }) => {
    const evidenceId = `possible:toxicity:${id}`;
    if (!known.has(evidenceId) || !effect.trim() || !rationale.trim() || !actionOwner.trim()) return [];
    // Keep the workbook's role and action together, including any qualifications.
    return [{ title: effect, why: rationale, action: actionOwner, evidenceIds: [evidenceId] }];
  }).slice(0, 5);
}

export function buildApprovedReportEditorial(input: EditorialInput): ApprovedReportEditorial {
  const label = input.classification.label.trim();
  const headline = /\bnutrition risk\b/i.test(label) ? label : /\brisk$/i.test(label)
    ? label.replace(/\brisk$/i, "nutrition risk") : `Nutrition risk: ${label}`;
  const planned = input.evidence.some(({ id }) => id === "fact:planned_treatment_start");
  const newDiagnosis = input.evidence.some(({ id, text }) => id === "fact:treatment_status" &&
    /^Recorded treatment status: Newly Diagnosed\.$/iu.test(text));
  const weightLoss = input.evidence.some(({ id, text }) => id === "fact:weight_direction" && /^Recorded weight loss:/u.test(text));
  const context = planned ? " before planned treatment" : newDiagnosis ? " at diagnosis" : weightLoss ? " with recorded weight loss" : "";
  const clinical = input.clinicianManagement ??
    defaultClinicianManagement(clinicianManagementSources(input.drugClassRows ?? [], input.evidence));
  return {
    headline: `${headline}${context}`,
    priorities: rulePriorities(input),
    patientPlan: patientHandout(input),
    ...(clinical.length ? { clinicianManagement: clinical } : {}),
    ...(input.foodGuide ? { foodGuide: input.foodGuide } : {}),
  };
}

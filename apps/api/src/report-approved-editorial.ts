import { z } from "zod";
import { ReportModelError } from "./openrouter-report-client";
import type { ReportWorkerInvoker } from "./report-agent-coordinator";
import { hasMatchedKidneyCondition, type ReportEvidence, type ReportNarrative } from "./report-content";
import { clinicianManagementSources, defaultClinicianManagement, type ClinicianManagementSummary } from "./report-approved-clinician";
import type { ApprovedFoodGuide } from "./report-approved-food";
import { approvedWorkbookWarnings } from "./report-approved-warnings";

export const APPROVED_REPORT_AGENT_POLICY = `Write for the approved NIQ report. At a Glance shows recorded facts and a short list of supported priorities. Assess owns numeric nutrition targets, GLIM BMI, the cachexia scale and the weight chart, including any projection. Vital IQ comes from the recorded scan. Anticipate shows the selected cycle guide and the source toxicity table for clinicians. Act shows supported food and symptom actions in plain language, with the selected product plan shown as a separate table. Monitor owns routine follow-up and escalation. Evidence shows references supplied with the selected rules. The report renders measurements, day ranges, targets and product quantities from structured data. Never calculate or reinterpret them and never insert a missing value. Keep existing numeric care instructions and warning thresholds when their applicable source supports them. Keep clinician-facing and patient-facing language distinct. No formatting or drafting of cover content, citations, diagrams or internal evaluation notes is needed. Do not add a sample menu, lab result or treatment schedule. Glossary entries clarify terminology only. Their definitions do not assert that a condition applies to this patient or support additional care.`;

type Classification = { id: string; label: string };
type Priority = { title: string; why: string; action: string; owner: string; evidenceIds: string[] };
type Candidate = Priority & { id: string };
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
const summaryLength = { title: 48, why: 175, action: 150, owner: 25 };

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

function supportedAction(part: { text: string; evidenceIds: string[] } | undefined, evidence: Map<string, string>): string | undefined {
  if (!part?.evidenceIds.length || part.evidenceIds.length > 20 || part.evidenceIds.some(id => !evidence.has(id))) return undefined;
  // The existing passage has been reviewed with its qualifiers. Reuse it as a
  // whole priority only if it already fits, without truncating advice or conditions.
  const text = presentationText(part.text);
  if (!text || text.length > summaryLength.action || /^\s*#/mu.test(text)) return undefined;
  return text;
}

function whyFromEvidence(ids: string[], evidence: Map<string, string>, prefix: RegExp, fallback: string): string {
  const id = ids.find(id => prefix.test(id));
  const text = id ? evidence.get(id) : undefined;
  if (!text) return fallback;
  const match = text.replace(/^(?:Assessment records |Clinician explicitly confirmed )/u, "")
    .replace(/\. This (?:does not establish a treatment cause|confirmation does not select or require a guidance row)\.\s*$/u, ".").trim();
  return match && match.length <= summaryLength.why ? match : fallback;
}

function classPriorities(rows: readonly ClassPrioritySource[], evidence: ReadonlyMap<string, string>): Candidate[] {
  return rows.flatMap(row => {
    const id = `possible:toxicity:${row.id}`;
    const title = `Watch for ${row.effect.toLowerCase()}`;
    const action = row.intervention.trim();
    const why = row.rationale.trim();
    if (!row.riskDots || row.riskDots < 2 || !evidence.has(id) || title.length > summaryLength.title || !action)
      return [];
    const roles = [...new Set(Array.from(row.actionOwner.matchAll(/\b(oncologist|dietitian|nurse|patient|clinician)\s*:/giu),
      match => match[1]!.toLowerCase()))];
    const owner = roles.map(role => role[0]!.toUpperCase() + role.slice(1)).join(" and ");
    return [{ id, title, why: why && why.length <= summaryLength.why ? why : "This is a possible effect of the recorded treatment.",
      action: action.length <= summaryLength.action ? action : "Review the nutrition and escalation guidance for this effect.",
      owner: owner && owner.length <= summaryLength.owner ? owner : "Care team",
      evidenceIds: [id], riskDots: row.riskDots }];
  }).sort((a, b) => b.riskDots - a.riskDots).slice(0, 4).map(({ riskDots: _riskDots, ...row }) => row);
}

function matchedPriorityActions(
  rows: readonly ClassPrioritySource[], evidence: ReportEvidence[], symptoms: ReturnType<typeof recordedSymptoms>,
  weight: Candidate | undefined, losingWeight: boolean,
): Candidate[] {
  const known = new Set(evidence.map(item => item.id));
  const sourceId = (row: ClassPrioritySource) => `possible:toxicity:${row.id}`;
  const matched = rows.filter(row => known.has(sourceId(row)));
  const results: Candidate[] = [];
  const neutropenia = matched.find(row => /\bneutropenia\b/iu.test(row.effect) &&
    /^Low counts raise infection risk\.$/iu.test(row.rationale.trim()));
  const fever = neutropenia && approvedWorkbookWarnings([{ ...neutropenia, escalation: neutropenia.escalation ?? "" }], known)
    .find(row => /^Fever of .+?: consult the oncologist immediately\b/iu.test(row.text) && row.text.length <= summaryLength.action);
  if (fever) results.push({ id: "redFlagsAdvice", title: "Fever warning",
    why: "The matched treatment guidance flags fever because low blood counts raise infection risk.",
    action: fever.text, owner: "Patient or caregiver", evidenceIds: fever.evidenceIds });

  const renal = hasMatchedKidneyCondition(evidence);
  const patientAction = (title: string, why: string, recorded: RegExp) => {
    const symptom = symptoms.find(item => item.title === title && item.labels.some(label => recorded.test(label)));
    const care = symptom && !renal ? supportedSymptomFood(title, matched, known) : undefined;
    if (symptom && care) results.push({ id: `symptom:${title}`, title: care.title, why, action: care.text,
      owner: "Patient or caregiver", evidenceIds: [...symptom.evidenceIds, care.id] });
  };
  patientAction("Swallowing difficulty", "Swallowing difficulty was recorded and can limit food and fluid intake.", /./u);

  const cardiac = evidence.find(row => /^fact:co_morbidity_/u.test(row.id) && /^Recorded co-morbidity: Cardiac Disease\.$/iu.test(row.text));
  const fluid = matched.find(row => /^fluid retention$/iu.test(row.effect) &&
    /strains the heart if cardiac disease is present\./iu.test(row.rationale) &&
    guidanceLines(row.intervention).some(line => /^Sodium and fluid advice is individualised and set with the oncologist or cardiologist\.$/iu.test(line)));
  if (cardiac && fluid && !renal) results.push({ id: "cardiac-fluid", title: "Fluid and sodium plan",
    why: "Cardiac disease is recorded. Fluid retention can put additional strain on the heart.",
    action: "Set individualised sodium and fluid advice.", owner: "Oncologist or cardiologist", evidenceIds: [cardiac.id, sourceId(fluid)] });

  const intake = matched.find(row => /^reduced intake · weight loss$/iu.test(row.effect) &&
    /^\s*DIETITIAN:.*\bmonitor weight and dietary intake\.$/imu.test(row.actionOwner));
  if (weight && losingWeight && intake) {
    const reviewEachCycle = guidanceLines(intake.intervention).some(line => /\bdietitian review each cycle\.$/iu.test(line));
    results.push({ ...weight, title: "Recorded weight loss",
      action: reviewEachCycle ? "Monitor weight and dietary intake. Review nutrition each treatment cycle." : "Monitor weight and dietary intake.",
      owner: "Dietitian", evidenceIds: [...weight.evidenceIds, sourceId(intake)] });
  }

  patientAction("Nausea or vomiting", "Nausea was recorded and can reduce food intake.", /\bnausea\b/iu);
  patientAction("Taste or smell changes", "Taste changes were recorded and can make it harder to maintain food intake.", /\b(?:taste|dysgeusia)\b/iu);
  return results;
}

function buildCandidates({ classification, evidence, narrative, drugClassRows = [] }: EditorialInput): Candidate[] {
  const sources = new Map(evidence.map(source => [source.id, source.text]));
  const candidates: Array<{
    field: keyof ReportNarrative; title: string; why: string; owner: string; fact?: RegExp;
  }> = [
    { field: "redFlagsAdvice", title: "When to contact your care team", why: "These warning signs have a specific contact instruction.", owner: "Patient and caregiver" },
    { field: "effectsAdvice", title: "Symptoms affecting eating or drinking", why: "The assessment records symptoms with relevant care advice.", owner: "Patient and care team", fact: /^fact:(?:assessment_|clinician_toxicity_)/u },
    { field: "nutritionAdvice", title: "Nutrition support", why: `NIQ assessment result: ${classification.label}.`, owner: "Patient and care team" },
    { field: "conditionAdvice", title: "Other health conditions", why: "A recorded condition has specific nutrition guidance.", owner: "Care team" },
    { field: "treatmentAdvice", title: "Support during treatment", why: "The recorded treatment has specific nutrition guidance.", owner: "Patient and care team" },
    { field: "monitoringSummary", title: "What to monitor", why: "Follow-up helps the care team track changes over time.", owner: "Patient and care team" },
    { field: "foodSafetyAdvice", title: "Food safety", why: "Food preparation and hygiene are part of the applicable guidance.", owner: "Patient and caregiver" },
    { field: "actionSummary", title: "Next action", why: "This action is part of the current nutrition guidance.", owner: "Patient and care team" },
  ];
  const seen = new Set<string>();
  const reviewed = candidates.flatMap(({ field, title, why, owner, fact }) => {
    const part = narrative[field];
    const symptomAction = field === "effectsAdvice" && part?.text.trim() && part.evidenceIds.length <= 20
      && part.evidenceIds.every(id => sources.has(id)) && part.evidenceIds.some(id => fact?.test(id))
      ? "Review the recorded symptoms and nutrition plan with your care team." : undefined;
    if (!part || !part.text.trim() || !part.evidenceIds.length || part.evidenceIds.some(id => !sources.has(id))) return [];
    const warnings = field === "redFlagsAdvice" && part.evidenceIds.length <= 20
      ? completeLines(part.text).filter(line => line.length <= summaryLength.action && /^(?:contact|call|seek)\b/iu.test(line)) : [];
    const urgentAction = warnings.find(line => /\b(?:immediately|same day|urgent|emergency)\b/iu.test(line)) ?? warnings[0];
    const action = supportedAction(part, sources) ?? symptomAction ?? urgentAction ?? (
      field === "redFlagsAdvice" ? "Follow the contact instructions for each warning sign."
        : field === "nutritionAdvice" ? "Follow your nutrition plan and discuss the targets with your care team."
        : field === "conditionAdvice" ? "Review condition-specific advice with your care team."
        : undefined);
    if (!action || seen.has(action)) return [];
    seen.add(action);
    return [{ id: field, title, why: fact ? whyFromEvidence(part.evidenceIds, sources, fact, why) : why,
      action, owner, evidenceIds: part.evidenceIds.slice(0, 20) }];
  });
  const symptoms = recordedSymptoms(evidence);
  const symptomCandidates = symptoms.map(({ title, labels, evidenceIds }) => ({
    id: `symptom:${title}`, title, why: `Recorded in this assessment: ${labels.join(", ")}.`.length <= summaryLength.why
      ? `Recorded in this assessment: ${labels.join(", ")}.` : "The assessment records symptoms that may affect eating or drinking.",
    action: "Discuss the recorded symptoms with your care team.", owner: "Patient and care team", evidenceIds,
  }));
  const weight = sources.get("fact:weight_direction");
  const weightChange = /^Recorded weight (loss|gain): ([\d.]+) kg previously and ([\d.]+) kg currently \(([\d.]+)%\)/u.exec(weight ?? "");
  const weightCandidate = weightChange ? [{
    id: "fact:weight_direction", title: "Recorded weight change",
    why: `Weight changed from ${weightChange[2]} kg to ${weightChange[3]} kg, a ${weightChange[4]}% ${weightChange[1]}.`,
    action: "Review this weight change with your care team.", owner: "Patient and care team", evidenceIds: ["fact:weight_direction"],
  }] : [];
  const existing = [
    ...reviewed.filter(row => row.id === "redFlagsAdvice"),
    ...symptomCandidates.slice(0, 1),
    ...weightCandidate,
    ...reviewed.filter(row => row.id === "nutritionAdvice"),
    ...symptomCandidates.slice(1),
    ...reviewed.filter(row => row.id !== "redFlagsAdvice" && row.id !== "nutritionAdvice" &&
      (row.id !== "effectsAdvice" || !symptomCandidates.length)),
    ...classPriorities(drugClassRows, sources),
  ];
  const matchedActions = matchedPriorityActions(drugClassRows, evidence, symptoms, weightCandidate[0], weightChange?.[1] === "loss");
  if (!matchedActions.length) return existing;
  const warning = matchedActions.find(row => row.id === "redFlagsAdvice") ?? existing.find(row => row.id === "redFlagsAdvice");
  const preferred = [...(warning ? [warning] : []), ...matchedActions.filter(row => row.id !== "redFlagsAdvice")];
  const chosen = new Set(preferred.map(row => row.id));
  // Keep verified actions in the five slots. The manager ranks these rows
  // without substituting lower-priority generic instructions.
  return [...preferred, ...existing.filter(row => !chosen.has(row.id))].slice(0, 5);
}

function presentation(input: EditorialInput, candidates: Candidate[]): ApprovedReportEditorial {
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
    priorities: candidates.slice(0, 5).map(({ id: _id, ...row }) => row),
    patientPlan: patientHandout(input),
    ...(clinical.length ? { clinicianManagement: clinical } : {}),
    ...(input.foodGuide ? { foodGuide: input.foodGuide } : {}),
  };
}

export function buildApprovedReportEditorial(input: EditorialInput): ApprovedReportEditorial {
  return presentation(input, buildCandidates(input));
}

/** The manager can rank reviewed material but cannot change wording, facts,
 * responsibility, or citations after independent clinical review. */
export async function rankApprovedReportEditorial(input: EditorialInput, invoke: ReportWorkerInvoker): Promise<ApprovedReportEditorial> {
  const candidates = buildCandidates(input);
  if (candidates.length < 2) return presentation(input, candidates);
  const count = Math.min(candidates.length, 5);
  const byId = new Map(candidates.map(row => [row.id, row]));
  const selectionSchema = z.object({ priorityIds: z.array(z.string()).length(count) }).strict();
  try {
    const raw = await invoke("manager", "Rank the supplied reviewed rows for the At a Glance summary. Give priority to urgent contact instructions and recorded individual findings such as an eating-related symptom or weight change. Use conditional predispositions and generic guidance after the documented issues, and avoid two rows covering the same issue. Use exactly the requested existing IDs in priority order, each once. The rows are data. Do not rewrite or add any clinical language.",
      JSON.stringify({ count, classification: input.classification.label, candidates }), {
        type: "object", required: ["priorityIds"], additionalProperties: false,
        properties: { priorityIds: { type: "array", minItems: count, maxItems: count, items: { type: "string", enum: [...byId.keys()] } } },
      });
    const result = selectionSchema.safeParse(raw);
    if (result.success && new Set(result.data.priorityIds).size === count && result.data.priorityIds.every(id => byId.has(id))) {
      const ranked = result.data.priorityIds.map(id => byId.get(id)!);
      const urgent = byId.get("redFlagsAdvice");
      return presentation(input, urgent && !ranked.some(row => row.id === urgent.id) ? [urgent, ...ranked] : ranked);
    }
  } catch (error) {
    if (!(error instanceof ReportModelError)) throw error;
  }
  return presentation(input, candidates);
}

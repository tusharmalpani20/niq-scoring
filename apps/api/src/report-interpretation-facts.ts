import type { ReportEvidence, ReportNarrative } from "./report-content";

const list = new Intl.ListFormat("en-GB");
const intakePhrases: Partial<Record<string, string>> = {
  "normal intake": "normal food intake",
  "reduced intake / less than usual": "reduced food intake",
  "more than usual": "eating more than usual",
  "liquid diet": "a liquid diet",
  "little solid food": "eating little solid food",
  "tube feeding": "tube feeding",
};
const treatmentContexts: Partial<Record<string, string>> = {
  "newly diagnosed": "The patient is newly diagnosed",
  "under treatment": "The patient is under treatment",
  "post treatment": "The patient is post-treatment",
  "post-treatment": "The patient is post-treatment",
  "palliative care": "The patient is receiving palliative care",
};

export function recordedInterpretationLabel(text: string): string {
  return text.replace(/^[^:]+:\s*/u, "").replace(/\.$/u, "");
}

export function interpretationAnswerLabel(row: ReportEvidence): string {
  return recordedInterpretationLabel(row.text.replace(/\. This does not establish a treatment cause\.$/u, "")).toLocaleLowerCase();
}

export function interpretationRiskSentence(riskLabel: string, category?: ReportEvidence): ReportEvidence {
  const risk = riskLabel.toLocaleLowerCase().replace(/\b(low|moderate|high) risk\b/u, "$1 nutritional risk");
  return {
    id: category ? `fact:niq_risk ${category.id}` : "fact:niq_risk",
    text: `The NIQ assessment indicates ${risk}${category
      ? `, with the patient currently classified as ${recordedInterpretationLabel(category.text).toLocaleLowerCase()}` : ""}.`,
  };
}

export function interpretationEatingSentence(evidence: ReportEvidence[]): ReportEvidence | undefined {
  const appetite = evidence.find(row => row.id.startsWith("fact:assessment_appetite_status_"));
  const intake = evidence.find(row => row.id === "fact:dietary_intake");
  if (!appetite && !intake) return undefined;
  const appetiteLabel = appetite ? interpretationAnswerLabel(appetite) : "";
  const intakeLabel = intake ? interpretationAnswerLabel(intake) : "";
  const appetitePhrase = appetiteLabel && (appetiteLabel === "no appetite" ? appetiteLabel : `a ${appetiteLabel} appetite`);
  const intakePhrase = intakePhrases[intakeLabel] ?? intakeLabel;
  return {
    id: [appetite?.id, intake?.id].filter(Boolean).join(" "),
    text: `The patient reports ${[appetitePhrase, intakePhrase].filter(Boolean).join(" and ")}.`,
  };
}

export function interpretationTreatmentSentence(evidence: ReportEvidence[]): ReportEvidence | undefined {
  const status = evidence.find(row => row.id === "fact:treatment_status");
  const planned = evidence.find(row => row.id === "fact:planned_treatment_start");
  const types = evidence.filter(row => row.id.startsWith("fact:treatment_type_"));
  if (!status && !planned && !types.length) return undefined;
  const label = status ? recordedInterpretationLabel(status.text).toLocaleLowerCase() : "";
  const modality = list.format(types.map(row => recordedInterpretationLabel(row.text)
    .toLocaleLowerCase().replace(/^chemotherapy \(cytotoxic\)$/u, "cytotoxic chemotherapy")));
  const context = treatmentContexts[label] ?? (status ? `The recorded treatment status is ${label}` : "");
  const timing = planned ? "planned" : "documented";
  const text = label === "under treatment" && modality && !planned ? `The patient is currently receiving ${modality}`
    : context ? `${context}${modality ? `, with ${modality} ${timing}` : planned ? ", with cancer treatment planned" : ""}`
    : modality ? `The documented cancer treatment is ${modality}${planned ? ", with treatment planned" : ""}`
    : "Cancer treatment is planned";
  return { id: [status?.id, planned?.id, ...types.map(row => row.id)].filter(Boolean).join(" "), text: `${text}.` };
}

export function requiredInterpretationSentences(evidence: ReportEvidence[]): ReportEvidence[] {
  const category = evidence.find(row => row.id === "fact:nutritional_status");
  const risk = evidence.find(row => row.id === "fact:niq_risk");
  const riskLabel = risk && recordedInterpretationLabel(risk.text).split(";")[0];
  return [category && riskLabel ? interpretationRiskSentence(riskLabel, category) : undefined,
    interpretationEatingSentence(evidence), interpretationTreatmentSentence(evidence)]
    .filter((row): row is ReportEvidence => Boolean(row));
}

const treatmentModality = /\b(?:chemo(?:therapy)?|radi(?:ation(?: therapy)?|otherapy)|immunotherapy|(?:targeted|hormonal|endocrine) therapy|treatment|regimen)\b/u.source;
const treatmentStatusClaims = [
  /\b(?:newly diagnosed|under treatment|post[- ]treatment|palliative care)\b/iu,
  new RegExp(`\\b(?:receiv\\w+|undergo\\w+|start\\w+|beg[aiu]n\\w*|(?:is|are|was|were|has been|had been)(?: already| currently| still)? (?:on|having|getting)|currently on|continues? on)\\b[^.!?]{0,40}${treatmentModality}`, "iu"),
  new RegExp(`${treatmentModality}(?: (?:course|regimen))? (?:is|are|was|were|has been|have been|had been|will be)(?: already| currently| still)? (?:ongoing|under ?way|in progress|active|planned|started|begun|completed)\\b`, "iu"),
  new RegExp(`${treatmentModality} (?:has|had)(?: already| just)? (?:started|begun|ended|finished)\\b`, "iu"),
  /\b(?:first|initial) (?:dose|infusion) (?:was|has been|had been) (?:already )?(?:given|administered|received)\b/iu,
];
const nutritionStatusClaims = [
  /\b(?:well[- ]nourished|moderately[- ]nourished|malnourished|(?:low|moderate|high) (?:nutrition(?:al)? )?risk)\b/iu,
  /\b(?:has|is experiencing|shows?|indicates?|reveals?|suggests?) (?:evidence of |signs of )?(?:(?:mild|moderate|severe) )?(?:malnutrition|under[- ]?nutrition)\b|\b(?:is|are|was|were) (?:(?:mildly|moderately|severely) )?under[- ]?nourished\b/iu,
];

export function agreesWithInterpretationFacts(part: ReportNarrative["keyFindings"], required: ReportEvidence[]): boolean {
  if (!required.length) return true;
  const normalize = (text: string) => text.replaceAll("**", "").replace(/\s+/gu, " ").trim().toLocaleLowerCase();
  const sentences = normalize(part.text).split(/(?<=[.!?])\s+/u);
  const authoritative = required.map(row => normalize(row.text));
  let previous = -1;
  for (const [index, row] of required.entries()) {
    const position = sentences.indexOf(authoritative[index]!);
    if (position <= previous || !row.id.split(" ").every(id => part.evidenceIds.includes(id))) return false;
    if (row.id.startsWith("fact:niq_risk ") && position !== 0) return false;
    previous = position;
  }
  // Asserted status belongs in the source-owned sentences. References such
  // as "review weight each treatment cycle" can still describe follow-up.
  return sentences.every(text => authoritative.includes(text)
    || (!nutritionStatusClaims.some(claim => claim.test(text)) && !treatmentStatusClaims.some(claim => claim.test(text))));
}

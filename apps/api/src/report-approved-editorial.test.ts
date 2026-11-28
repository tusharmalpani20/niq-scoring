import { expect, test } from "bun:test";
import { buildApprovedReportEditorial, rankApprovedReportEditorial } from "./report-approved-editorial";
import type { ReportNarrative } from "./report-content";

const empty = { text: "", evidenceIds: [] };
const warning = "If swallowing gets worse, contact your care team before changing what you eat.";
const narrative: ReportNarrative = {
  overview: empty, keyFindings: empty, actionSummary: empty, monitoringSummary: empty, overallSummary: empty,
  nutritionAdvice: { text: "Maintain **regular meals** as discussed with your dietitian.", evidenceIds: ["rule:nutrition:example"] },
  treatmentAdvice: empty, conditionAdvice: empty,
  effectsAdvice: { text: "Discuss symptoms with your care team.", evidenceIds: ["unknown-source"] },
  foodSafetyAdvice: empty,
  redFlagsAdvice: { text: warning, evidenceIds: ["rule:treatment:example"] },
};
const input = {
  classification: { id: "moderate", label: "Moderate Risk" },
  evidence: [{ id: "rule:treatment:example", text: warning }, { id: "rule:nutrition:example", text: "Maintain regular meals." }],
  narrative,
};

test("At a Glance reuses complete reviewed actions and excludes unsupported rows", () => {
  const result = buildApprovedReportEditorial(input);
  expect(result.headline).toBe("Moderate nutrition risk");
  expect(result.priorities.map(({ action, evidenceIds }) => ({ action, evidenceIds }))).toEqual([
    { action: warning, evidenceIds: ["rule:treatment:example"] },
    { action: "Maintain regular meals as discussed with your dietitian.", evidenceIds: ["rule:nutrition:example"] },
  ]);
});

test("the manager can reorder eligible priorities without editing clinical wording", async () => {
  const result = await rankApprovedReportEditorial(input, async (step, _system, user) => {
    expect(step).toBe("manager");
    const payload = JSON.parse(user);
    expect(payload.candidates.map((row: { id: string }) => row.id)).toEqual(["redFlagsAdvice", "nutritionAdvice"]);
    return { priorityIds: ["nutritionAdvice", "redFlagsAdvice"] };
  });
  expect(result.priorities.map(row => row.title)).toEqual(["Nutrition support", "When to contact your care team"]);
  expect(result.priorities.at(-1)?.action).toBe(warning);
});

test("unrecognized or duplicate rankings keep the safe deterministic order", async () => {
  for (const ids of [["nutritionAdvice", "unrecorded"], ["nutritionAdvice", "nutritionAdvice"]]) {
    expect(await rankApprovedReportEditorial(input, async () => ({ priorityIds: ids }))).toEqual(buildApprovedReportEditorial(input));
  }
});

test("applicable class risks remain conditional and retain source responsibility", () => {
  const classRow = {
    id: "workbook_1", effect: "Mouth discomfort", riskDots: 3,
    intervention: "Use soft foods if eating becomes uncomfortable.", rationale: "Mouth discomfort can affect food intake.",
    actionOwner: "DIETITIAN: Advise on tolerated food textures.",
  };
  const effectEvidence = { id: "possible:toxicity:workbook_1", text: classRow.intervention };
  const { priorities } = buildApprovedReportEditorial({
    ...input, evidence: [...input.evidence, effectEvidence], drugClassRows: [classRow, { ...classRow, id: "unmatched" }],
  });
  expect(priorities.at(-1)).toMatchObject({
    title: "Watch for mouth discomfort", action: classRow.intervention, owner: "Dietitian", evidenceIds: [effectEvidence.id],
  });
  expect(priorities).toHaveLength(3);
});

test("a long supported symptom action keeps its full instructions in the report body", () => {
  const factId = "fact:assessment_nausea";
  const result = buildApprovedReportEditorial({
    ...input, evidence: [...input.evidence, { id: factId, text: "Assessment records gastrointestinal symptoms: Nausea." }],
    narrative: { ...narrative, effectsAdvice: { text: "Supported advice in the report. ".repeat(8), evidenceIds: [factId] } },
  });
  expect(result.priorities.find(row => row.evidenceIds.includes(factId))).toMatchObject({
    why: "gastrointestinal symptoms: Nausea.",
    action: "Review the recorded symptoms and nutrition plan with your care team.",
  });
});

test("documented planned treatment, swallowing difficulties and weight loss produce focused priorities", () => {
  const swallow = { id: "fact:assessment_gastrointestinal_symptoms_dysphagia",
    text: "Assessment records Gastrointestinal symptoms: Dysphagia. This does not establish a treatment cause." };
  const loss = { id: "fact:weight_direction", text: "Recorded weight loss: 62 kg previously and 60 kg currently (3.2%). The previous weight was reported for 1 month ago." };
  const urgent = "Contact your oncology team immediately if the documented warning sign occurs.";
  const result = buildApprovedReportEditorial({
    ...input,
    evidence: [...input.evidence, swallow, loss, { id: "fact:planned_treatment_start", text: "Treatment is planned to start on 2026-10-20." }],
    narrative: { ...narrative,
      redFlagsAdvice: { text: `${warning}\n${urgent}`, evidenceIds: ["rule:treatment:example"] },
      nutritionAdvice: { text: `Eat regular meals.\n${"Keep the nutrition plan discussed with your care team. ".repeat(4)}`, evidenceIds: ["rule:nutrition:example"] },
    },
  });
  expect(result.headline).toBe("Moderate nutrition risk before planned treatment");
  expect(result.priorities.map(row => row.title)).toEqual([
    "When to contact your care team", "Swallowing difficulty", "Recorded weight change", "Nutrition support",
  ]);
  expect(result.priorities[0]?.action).toBe(urgent);
  expect(result.priorities[2]).toMatchObject({ why: "Weight changed from 62 kg to 60 kg, a 3.2% loss.", evidenceIds: [loss.id] });
  expect(result.patientPlan).toEqual({
    habits: [{ text: "Eat regular meals.", evidenceIds: ["rule:nutrition:example"] }],
    symptoms: [{ title: "Swallowing difficulty", text: "Tell your care team about swallowing difficulties.", evidenceIds: [swallow.id] }],
  });
});

test("At a Glance uses matched actions and owners for recorded findings before generic rows", async () => {
  const recorded = [
    { id: "fact:assessment_gastrointestinal_symptoms_dysphagia", text: "Assessment records Gastrointestinal symptoms: Dysphagia. This does not establish a treatment cause." },
    { id: "fact:assessment_gastrointestinal_symptoms_nausea", text: "Assessment records Gastrointestinal symptoms: Nausea. This does not establish a treatment cause." },
    { id: "fact:co_morbidity_co_morbidities_cardiac_disease", text: "Recorded co-morbidity: Cardiac Disease." },
    { id: "fact:weight_direction", text: "Recorded weight loss: 62 kg previously and 60 kg currently (3.2%). The previous weight was reported for 1 month ago." },
  ];
  const rows = [
    { id: "neutropenia", effect: "Neutropenia · febrile neutropenia", actionOwner: "",
      intervention: "Follow standard food-safety practice.", rationale: "Low counts raise infection risk.",
      escalation: "• RED FLAG: Fever of 100°F or above: consult the oncologist immediately for treatment." },
    { id: "swallowing", effect: "Cold dysaesthesia · neuropathy", actionOwner: "",
      intervention: "• Serve warm, soft, moist foods if swallowing discomfort occurs ." },
    { id: "fluid", effect: "Fluid retention", actionOwner: "",
      intervention: "• Sodium and fluid advice is individualised and set with the oncologist or cardiologist .",
      rationale: "Masks true weight loss and strains the heart if cardiac disease is present." },
    { id: "intake", effect: "Reduced intake · weight loss", actionOwner: "DIETITIAN: Assess nutritional status; monitor weight and dietary intake.",
      intervention: "• In moderately malnourished: Active intervention from the start: enrichment, symptom control and dietitian review each cycle." },
    { id: "nausea", effect: "Nausea · vomiting", actionOwner: "", intervention: "• Small, frequent, bland meals.",
      rationale: "Nausea and vomiting can reduce food intake." },
  ].map(row => ({ riskDots: 2 as const, rationale: "", ...row }));
  const context = {
    ...input, drugClassRows: rows, evidence: [...input.evidence, ...recorded,
      ...rows.map(row => ({ id: `possible:toxicity:${row.id}`, text: row.intervention }))],
  };
  const result = await rankApprovedReportEditorial(context, async (_step, _system, payload) => {
    const candidates = JSON.parse(payload).candidates;
    expect(candidates).toHaveLength(5);
    return { priorityIds: candidates.map((row: { id: string }) => row.id) };
  });
  expect(result.priorities.map(({ title, action, owner }) => ({ title, action, owner }))).toEqual([
    { title: "Fever warning", action: "Fever of 100°F or above: consult the oncologist immediately for treatment.", owner: "Patient or caregiver" },
    { title: "Swallowing difficulty", action: "If swallowing feels uncomfortable, choose warm, soft, moist foods.", owner: "Patient or caregiver" },
    { title: "Fluid and sodium plan", action: "Set individualised sodium and fluid advice.", owner: "Oncologist or cardiologist" },
    { title: "Recorded weight loss", action: "Monitor weight and dietary intake. Review nutrition each treatment cycle.", owner: "Dietitian" },
    { title: "Nausea", action: "Try small, frequent, bland meals.", owner: "Patient or caregiver" },
  ]);
  expect(result.priorities[2]?.evidenceIds).toEqual([recorded[2]!.id, "possible:toxicity:fluid"]);
  expect(buildApprovedReportEditorial({ ...context, evidence: context.evidence.filter(row => row.id !== recorded[2]!.id) })
    .priorities.some(row => row.title === "Fluid and sodium plan")).toBe(false);
});

test("the fallback handout selects complete workbook food advice only for corresponding recorded symptoms", () => {
  const nausea = { id: "fact:assessment_gastrointestinal_symptoms_nausea",
    text: "Assessment records Gastrointestinal symptoms: Nausea. This does not establish a treatment cause." };
  const taste = { id: "fact:assessment_gastrointestinal_symptoms_taste_changes",
    text: "Assessment records Gastrointestinal symptoms: Taste Changes (Dysgeusia). This does not establish a treatment cause." };
  const row = { riskDots: null, rationale: "", actionOwner: "" };
  const drugClassRows = [
    { ...row, id: "workbook_10", effect: "Nausea · vomiting", intervention: "• Small, frequent, bland meals.\n• Dry foods (toast, khichdi, murmura)." },
    { ...row, id: "workbook_9", effect: "Taste change",
      intervention: "• Room-temperature foods, tart or herb flavours as tolerated, plastic cutlery if a metallic taste is reported ." },
  ];
  const references = drugClassRows.map(row => ({ id: `possible:toxicity:${row.id}`, text: row.intervention }));
  const result = buildApprovedReportEditorial({ ...input, evidence: [...input.evidence, nausea, taste, ...references], drugClassRows });
  expect(result.patientPlan.symptoms).toEqual([
    { title: "Nausea", text: "Try small, frequent, bland meals.", evidenceIds: [nausea.id, references[0]!.id] },
    { title: "Taste changes", text: "Try room-temperature foods with tart flavours or herbs as tolerated. Use plastic cutlery if you notice a metallic taste.",
      evidenceIds: [taste.id, references[1]!.id] },
  ]);
  const noSymptoms = buildApprovedReportEditorial({ ...input, evidence: [...input.evidence, ...references], drugClassRows });
  expect(noSymptoms.patientPlan.symptoms).toEqual([]);
  const renal = buildApprovedReportEditorial({ ...input, evidence: [...input.evidence, nausea, taste, ...references,
    { id: "rule:comorbidity:kidney_disease", text: "Kidney disease: Ask your care team to individualise nutrition." }], drugClassRows });
  expect(renal.patientPlan.symptoms.every(entry => entry.text.startsWith("Tell your care team"))).toBe(true);
});

test("clinician fallback keeps a complete source pair and respects explicit reviewer rejection", () => {
  const source = {
    id: "workbook_14", effect: "Nephrotoxicity", riskDots: null, rationale: "", actionOwner: "",
    intervention: "• Pre- and post-infusion hydration per protocol, set by the oncologist.\n• Maintain oral fluids unless restricted.\n• Assess intake.",
  };
  const context = { ...input, drugClassRows: [source],
    evidence: [...input.evidence, { id: "possible:toxicity:workbook_14", text: source.intervention }] };
  expect(buildApprovedReportEditorial(context).clinicianManagement).toEqual([{ rowId: source.id, lines: [
    "Pre- and post-infusion hydration per protocol, set by the oncologist.",
    "Maintain oral fluids unless restricted.",
  ] }]);
  expect(buildApprovedReportEditorial({ ...context, clinicianManagement: [] }).clinicianManagement).toBeUndefined();
});

test("a sparse reviewed handout retains applicable practical actions and covers recorded bloating", () => {
  const nausea = { id: "fact:assessment_gastrointestinal_symptoms_nausea",
    text: "Assessment records Gastrointestinal symptoms: Nausea. This does not establish a treatment cause." };
  const bloating = { id: "fact:assessment_gastrointestinal_symptoms_bloating",
    text: "Assessment records Gastrointestinal symptoms: Bloating. This does not establish a treatment cause." };
  const rows = [
    { id: "nausea", effect: "Nausea · vomiting", intervention: "• Small, frequent, bland meals.\n• Dry foods (toast)." },
    { id: "intake", effect: "Reduced intake · weight loss", intervention: "• Meet the agreed targets, with a protein source at each meal (eggs, dal, paneer).\n• Energy-restricting diets and fasting around chemotherapy are not recommended." },
  ].map(row => ({ ...row, riskDots: null, rationale: "", actionOwner: "" }));
  const evidence = [...input.evidence, nausea, bloating, { id: "rule:product:plan", text: "Selected product plan." },
    ...rows.map(row => ({ id: `possible:toxicity:${row.id}`, text: row.intervention }))];
  const result = buildApprovedReportEditorial({ ...input, evidence, drugClassRows: rows, patientPlan: {
    habits: [],
    symptoms: [
      { title: "Nausea", text: "Contact your dietitian if intake falls.", evidenceIds: [nausea.id, "possible:toxicity:nausea"] },
      { title: "Nausea", text: "If you feel nauseated, try bland meals.", evidenceIds: ["possible:toxicity:nausea"] },
    ],
  } });
  expect(result.patientPlan.habits).toContainEqual({ text: "Include a protein source at each meal.", evidenceIds: ["possible:toxicity:intake"] });
  expect(result.patientPlan.habits).toContainEqual({ text: "Avoid energy-restricting diets and fasting around chemotherapy.", evidenceIds: ["possible:toxicity:intake"] });
  expect(result.patientPlan.habits.filter(entry => entry.text.includes("Supplements"))).toHaveLength(1);
  expect(result.patientPlan.symptoms).toEqual([
    { title: "Nausea", text: "Try small, frequent, bland meals.", evidenceIds: [nausea.id, "possible:toxicity:nausea"] },
    { title: "Bloating", text: "Tell your care team about bloating.", evidenceIds: [bloating.id] },
  ]);
});

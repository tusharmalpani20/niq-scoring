import { expect, test } from "bun:test";
import { buildApprovedReportEditorial } from "./report-approved-editorial";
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

test("At a Glance shows only matched saved rules in order with their exact actions and owners", () => {
  const original = {
    id: "first", effect: "Mouth discomfort", riskDots: 1,
    intervention: "Use soft foods if eating becomes uncomfortable.",
    rationale: "Mouth discomfort can affect food intake.",
    actionOwner: "PATIENT: Record tolerated foods.\nDIETITIAN: Advise on tolerated food textures.",
  };
  const severe = { ...original, id: "second", effect: "Nausea · vomiting", riskDots: 3 };
  const noOwner = { ...original, id: "no-owner", actionOwner: " " };
  const noRationale = { ...original, id: "no-rationale", rationale: "" };
  const rows = [noOwner, original, noRationale, { ...original, id: "unmatched" }, severe];
  const evidence = [...input.evidence, ...rows.filter(row => row.id !== "unmatched")
    .map(row => ({ id: `possible:toxicity:${row.id}`, text: row.intervention }))];
  const result = buildApprovedReportEditorial({ ...input, evidence, drugClassRows: rows });
  expect(result.priorities).toEqual([original, severe].map(row => ({
    title: row.effect, why: row.rationale, action: row.actionOwner, evidenceIds: [`possible:toxicity:${row.id}`],
  })));
});

test("recorded facts still inform the headline and handout without creating priorities", () => {
  const swallow = { id: "fact:assessment_gastrointestinal_symptoms_dysphagia",
    text: "Assessment records Gastrointestinal symptoms: Dysphagia. This does not establish a treatment cause." };
  const result = buildApprovedReportEditorial({
    ...input,
    evidence: [...input.evidence, swallow, { id: "fact:planned_treatment_start", text: "Treatment is planned to start on 2026-10-20." }],
    narrative: { ...narrative, nutritionAdvice: { text: "Eat regular meals.", evidenceIds: ["rule:nutrition:example"] } },
  });
  expect(result.headline).toBe("Moderate nutrition risk before planned treatment");
  expect(result.priorities).toEqual([]);
  expect(result.patientPlan).toEqual({
    habits: [{ text: "Eat regular meals.", evidenceIds: ["rule:nutrition:example"] }],
    symptoms: [{ title: "Swallowing difficulty", text: "Tell your care team about swallowing difficulties.", evidenceIds: [swallow.id] }],
  });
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

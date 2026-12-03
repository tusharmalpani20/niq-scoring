import { closingReportSummary } from "./report-closing-summary";
import { hasMatchedKidneyCondition, narrativeSchema, reportSymptomTerms, type ReportContentRequest, type ReportEvidence, type ReportNarrative, type CompleteReportNarrative, matchedReportPacket } from "./report-content";
import { productExceptionActionText } from "@niq-scoring/contracts/product-guidance";
import { markFallbackHighlight, selectActionHighlight } from "./report-highlights";
import { countInterpretationWords, MAX_NUTRITION_INTERPRETATION_WORDS } from "./report-language-policy";
import { approvedWorkbookWarnings } from "./report-approved-warnings";

type Packet = ReturnType<typeof matchedReportPacket>;
type Classification = { id: string; label: string };

export class ReportFallbackError extends Error {
  constructor(readonly code: "FALLBACK_SOURCE_INCOMPLETE" | "FALLBACK_CONTENT_TOO_LARGE") {
    super(code);
  }
}

/**
 * The fallback is a direct presentation of pinned, matched rules. It does not
 * interpret new medical facts or silently shorten a rule when a model fails.
 * Its evidence IDs make omissions detectable without another model call.
 */
export function buildDeterministicReportFallback(input: {
  facts: ReportContentRequest["facts"];
  classification: Classification;
  guidance: Packet;
  evidence: ReportEvidence[];
}): { narrative: ReportNarrative; guidance: Omit<Packet, "possibleToxicities"> & { possibleToxicities: Array<Packet["possibleToxicities"][number] & { summary: string }> } } {
  const { facts, guidance, evidence } = input;
  const evidenceIds = new Set(evidence.map(item => item.id));
  const requireSource = (id: string, value: string) => {
    if (!evidenceIds.has(id) || !value.trim()) throw new ReportFallbackError("FALLBACK_SOURCE_INCOMPLETE");
    return value.trim();
  };
  const part = (rows: Array<{ id: string; text: string }>) => ({
    text: [...new Map(rows.filter(row => row.text.trim()).map(row => {
      const text = patientLanguage(row.text.trim());
      return [text.toLocaleLowerCase().replace(/\s+/g, " ").replace(/[.!]+$/, ""), text] as const;
    })).values()].join("\n"),
    evidenceIds: [...new Set(rows.filter(row => row.text.trim()).flatMap(row => row.id.split(" ")))],
  });
  function patientLanguage(text: string): string {
    return text.replace(/;\s*/g, ", ")
      .replace(/\bORS\b/g, "oral rehydration solution")
      .replace(/\bCBC\b/g, "complete blood count")
      .replace(/\bBP\b/g, "blood pressure")
      .replace(/\bONS\b/g, "oral nutrition supplement")
      .replace(/\bDM\b/g, "diabetes mellitus")
      .replace(/\bTSH\b/g, "thyroid-stimulating hormone")
      .replace(/\bLFTs?\b/g, "liver function tests")
      .replace(/\blow-GI\b/gi, "low glycemic index")
      .replace(/\bkcal\/kg\/day\b/gi, "kilocalories per kilogram of body weight per day")
      .replace(/\bg\/kg\/day\b/gi, "grams per kilogram of body weight per day")
      .replace(/\bL fluids\/day\b/gi, "liters of fluid per day")
      .replace(/\bL\/day\b/gi, "liters per day")
      .replace(/≥/g, "at least ").replace(/≤/g, "at most ");
  }

  // The model is the primary partitioner. This conservative sentence-level
  // fallback keeps safety clauses in the dedicated sections without losing
  // the original source evidence ID.
  const partition = (rows: Array<{ id: string; text: string }>) => {
    const advice: typeof rows = [], foodSafety: typeof rows = [], redFlags: typeof rows = [], monitoring: typeof rows = [];
    for (const row of rows) {
      let sourceSection: "advice" | "food" | "red" | "monitor" = "advice";
      const sentences = row.text.split(/\n|•\s*|(?<=[!?])\s+|(?<!\d)\.(?!\d)\s+/u).map(text => text.trim()).filter(Boolean);
      for (const text of sentences) {
        if (/^(?:red[- ]flag notes?|red flags?)\s*:?$/i.test(text)) { sourceSection = "red"; continue; }
        if (/^(?:monitor(?:ing)?(?: and escalation)?|follow[- ]?up)\s*:?$/i.test(text)) { sourceSection = "monitor"; continue; }
        if (/^(?:symptom[- ]wise management|food safety|food hygiene)\s*:?$/i.test(text)) {
          sourceSection = /food/i.test(text) ? "food" : "advice"; continue;
        }
        if (/^(?:energy and protein|nutrition(?:al)? advice|actions?)\s*:?$/i.test(text)) { sourceSection = "advice"; continue; }
        if (/^#{1,3}\s+\S/.test(text)) { advice.push({ id: row.id, text }); sourceSection = "advice"; continue; }
        if (sourceSection === "monitor" && /^(?:prevent|adapt|maintain|achieve|introduce|use|avoid|include|choose)\b/i.test(text)) sourceSection = "advice";
        const item = { id: row.id, text };
        const target = sourceSection === "red" || /\b(?:seek urgent(?: medical)? (?:care|help)|medical emergency|call (?:your )?(?:doctor|oncologist) immediately|contact (?:your )?(?:doctor|oncologist) immediately|(?:fever|chills).{0,100}immediately|\d+ or more stools.{0,100}immediately|(?:contact|call) (?:the |your )?(?:doctor|oncologist|care team) if|call if|call for|(?:blood pressure medicines|BP tablets) can cause very low (?:BP|blood pressure))\b/i.test(text)
          ? redFlags
          : sourceSection === "monitor" ? monitoring
          : sourceSection === "food" || /\b(?:food safety|freshly cooked|washed and peeled|washed\/peeled|boiled water|unpasteuri[sz]ed|raw sprouts|street food|leftovers?|food hygiene)\b/i.test(text) ? foodSafety
          : /\b(?:check|monitor|record|track|review)\b/i.test(text) && /\b(?:weight|blood pressure|CBC|cycle|visit|intake|reading|symptoms?)\b/i.test(text) ? monitoring
          : advice;
        target.push({ ...item, text: makeReadable(text, sourceSection) });
      }
    }
    return { advice, foodSafety, redFlags, monitoring };
  };

  function makeReadable(text: string, sourceSection: "advice" | "food" | "red" | "monitor"): string {
    let readable = text.replace(/^\s*[•-]\s*/u, "").replace(/\s+/g, " ").trim()
      .replace(/^Achieve energy:/i, "Daily energy target:")
      .replace(/^Achieve protein:/i, "Daily protein target:")
      .replace(/^Moderate risk[;,]\s*intake may drop with (.+)$/i, "Your intake may drop with $1")
      .replace(/^Maintain oral intake/i, "Aim to maintain oral intake")
      .replace(/^(?:Maintain|Aim to maintain) oral intake (?:≥|at least )?75%/i, "Aim to meet at least 75% of your nutrition needs through oral intake")
      .replace(/^Introduce ONS if intake is suboptimal/i, "Implement the prescribed nutrition support plan to meet nutritional requirements and support treatment tolerance")
      .replace(/^Energy (.+?) kcal\/kg\/day;\s*protein (.+?) g\/kg\/day/i,
        "Daily energy target: $1 kilocalories per kilogram of body weight per day, and protein target: $2 grams per kilogram of body weight per day")
      .replace(/^Sodium under 2 g\/day,?\s*/i, "Choose lower-sodium foods, ")
      .replace(/^Strict food safety \((.+)\)$/i, "For food safety, use $1")
      .replace(/\bDASH approach-?/i, "DASH-style eating: ")
      .replace(/\bBP tablets\b/gi, "blood pressure medicines")
      .replace(/\bBP\b/g, "blood pressure")
      .replace(/\bCKD\b/g, "chronic kidney disease")
      .replace(/\bGI\b/g, "glycemic index")
      .replace(/\bTSH\b/g, "thyroid-stimulating hormone")
      .replace(/\bLFT\b/g, "liver function test")
      .replace(/\s+–\s+/g, ", ").replace(/\s*&\s*/g, " and ");
    readable = readable.replace(/^For food safety, use freshly cooked food[;,]\s*washed\/peeled fruit[;,]\s*boiled or filtered water[;,]\s*no street food or leftovers older than 24 h\.?$/i,
      "For food safety, eat freshly cooked food, wash and peel fruit, use boiled or filtered water, and avoid street food or leftovers older than 24 hours.")
      .replace(/^Adequate protein and energy\.?$/i, "Maintain adequate protein and energy intake.")
      .replace(/^ORS and fluids to replace losses\.?$/i, "Replace fluid losses with oral rehydration solution and other fluids.")
      .replace(/^Low-residue soft foods/i, "Choose low-residue soft foods")
      .replace(/^Small frequent meals\.?$/i, "Eat small, frequent meals.")
      .replace(/^Small, frequent, bland, cool meals/i, "Eat small, frequent, bland, cool meals")
      .replace(/^Antiemetics on schedule\.?$/i, "Take your prescribed anti-nausea medicines on schedule.")
      .replace(/^Ginger in modest amounts\.?$/i, "Use ginger in modest amounts.")
      .replace(/^ORS sips if vomiting\.?$/i, "If vomiting occurs, take small sips of oral rehydration solution.")
      .replace(/^Soft, moist, lukewarm or cool foods/i, "Choose soft, moist, lukewarm or cool foods")
      .replace(/^Soft moist foods \((.+)\), mouth rinses, a fluid target\.?$/i, "Choose soft, moist foods ($1), rinse your mouth, and follow your fluid target.")
      .replace(/^Bland salt–soda rinse after meals\.?$/i, "Use a mild salt and baking soda rinse after meals.")
      .replace(/^Soft toothbrush\.?$/i, "Use a soft toothbrush.")
      .replace(/^Diarrhea plan ready at home: (.+)\.?$/i, "Keep a diarrhea plan ready at home with $1.")
      .replace(/^Call if (.+)$/i, "Contact your care team if $1")
      .replace(/^Call for gain over (\d+(?:\.\d+)?) kg in a day or breathlessness\.?$/i, "Contact your care team if you gain over $1 kg in a day or become breathless.")
      .replace(/^Prevent muscle loss and fatigue\.?$/i, "Take steps to prevent muscle loss and fatigue.")
      .replace(/^Adapt nutrition to treatment-related symptoms\.?$/i, "Adjust your nutrition to manage symptoms related to treatment.")
      .replace(/\(hyper\)/gi, "when the thyroid is overactive")
      .replace(/\(hypo\)/gi, "when the thyroid is underactive");
    if (/^MODERATE\s*\(At Risk\)/i.test(readable)) readable = readable.replace(/^MODERATE\s*\(At Risk\)\s*/i, "");
    if (sourceSection === "monitor") readable = readable.replace(/^Weight trends$/i, "Monitor weight trends")
      .replace(/^Intake decline$/i, "Monitor for a decline in food intake")
      .replace(/^Early symptoms$/i, "Watch for early symptoms");
    if (/^Check and record blood pressure/i.test(readable)) readable = readable.replace(/^Check and record blood pressure/, "Check and record your blood pressure");
    readable = readable.replace(/^Contact the doctor if:/i, "Contact your doctor if")
      .replace(/^Drugs and dehydration:\s*with (.+), blood pressure medicines can cause very low blood pressure\.?$/i,
        "Contact your doctor early if $1 occurs while you take blood pressure medicines. They can cause very low blood pressure.")
      .replace(/^Inform the doctor early, and the patient should not stop tablets alone\.?$/i, "Do not stop your blood pressure medicines on your own.");
    if (readable && !/[.!?]$/.test(readable) && !/^#{1,3}\s/.test(readable)) readable += ".";
    return readable;
  }

  function sanitizeCondition(conditionId: string, source: string): string {
    if (conditionId !== "co_morbidities_hypertension") return source;
    return source.split("\n").map(line => {
      if (/^•?\s*Sodium:/i.test(line))
        return "Keep sodium below 2 g per day (about 5 g of salt). If you are malnourished, keep sodium below 2.3 g per day, and do not let this restriction reduce your food intake.";
      if (/^•?\s*Diet:/i.test(line))
        return "Use a DASH-style eating pattern and include one fruit each day. Include potassium-rich foods only if your kidney guidance allows them. Avoid alcohol and smoking, and limit pickles, papad, chutneys, sauces, and packaged foods, which can be high in sodium.";
      return line;
    }).join("\n");
  }

  function groupReportedSymptoms(rows: ReportEvidence[]): Array<{ id: string; text: string }> {
    const recorded = rows.flatMap(row => {
      if (row.id.endsWith("dietary_symptoms_no_problem")) return [];
      const match = /^fact:assessment_(?:gastrointestinal_symptoms|dietary_symptoms)_/.test(row.id)
        ? row.text.match(/^Assessment records [^:]+:\s*(.*?)\. This does not establish a treatment cause\.$/i)
        : null;
      if (!match?.[1]) return [];
      const label = match[1].toLocaleLowerCase();
      return [{ id: row.id, label: /mouth sores?|mouth ulcers?|mucositis/i.test(label) ? "mouth sores"
        : label.replace(/difficulty swallowing \(dysphagia\)|\bdysphagia\b/gi, "difficulty swallowing")
          .replace(/taste changes \(dysgeusia\)/gi, "taste changes") }];
    });
    const labels = [...new Set(recorded.map(row => row.label))];
    const confirmed = rows.filter(row => row.id.startsWith("fact:clinician_toxicity_"))
      .map(row => ({ ...row, text: row.text.replace(/^Clinician explicitly confirmed /, "Your clinician confirmed ")
        .replace(/ This confirmation does not select or require a guidance row\.$/, "") }));
    return [
      ...(labels.length ? [{ id: recorded.map(row => row.id).join(" "),
        text: `You reported ${new Intl.ListFormat("en-GB").format(labels)}.` }] : []),
      ...confirmed,
    ];
  }

  function consolidateRedFlags(rows: Array<{ id: string; text: string }>): Array<{ id: string; text: string }> {
    const bloodInStool = /\b(?:blood in (?:the |your )?(?:stools?|diarrh(?:ea|oea))|bloody (?:stools?|diarrh(?:ea|oea)))\b/i;
    const diarrheaWithFever = /\bdiarrh(?:ea|oea)\b.*\bfever\b/i;
    const groups = {
      // Merge only matching urgent rules. Glucose, blood pressure, thyroid,
      // and other contact thresholds keep their source urgency and wording.
      fever: rows.filter(row => /\b(?:temperature|fever|chills)\b/i.test(row.text)),
      diarrhea: rows.filter(row => /\b\d+ or more (?:loose )?stools?\b/i.test(row.text)
        || bloodInStool.test(row.text) || diarrheaWithFever.test(row.text)),
      dizziness: rows.filter(row => /\bdizz(?:y|iness)\b/i.test(row.text) && /\b(?:diarrhea|loose stools?|\d+ or more stools?)\b/i.test(row.text)),
      intake: rows.filter(row => /\b(?:unable to eat or drink|unable to eat|unable to drink|white patches)\b/i.test(row.text)),
      dehydration: rows.filter(row => /\b(?:blood pressure medicines can cause very low blood pressure|contact your doctor early if .*blood pressure medicines)\b/i.test(row.text)),
      // A duration or count distinguishes the dedicated vomiting rule from
      // other contact rules that happen to mention vomiting.
      vomiting: rows.filter(row => /\b(?:more than \d+ (?:vomits|episodes of vomiting)|unable to keep fluids down for \d+\s*(?:hours?|h))\b/i.test(row.text)),
    };
    const consumed = new Set(Object.values(groups).flat());
    const result = rows.filter(row => !consumed.has(row));
    const add = (items: typeof rows, text: string) => { if (items.length) result.push({ id: items.map(item => item.id).join(" "), text }); };
    if (groups.fever.length) {
      const temperature = groups.fever.map(item => item.text.match(/(\d+(?:\.\d+)?)\s*°\s*F(?:\s*\((\d+(?:\.\d+)?)\s*°\s*C\))?/i)).find(Boolean);
      const trigger = temperature ? `a temperature of ${temperature[1]}°F${temperature[2] ? ` (${temperature[2]}°C)` : ""} or higher, chills, or feeling unwell` : "fever, chills, or feeling unwell";
      add(groups.fever, `Contact your oncologist immediately for ${trigger}.`);
    }
    if (groups.diarrhea.length) {
      const sources = groups.diarrhea.map(item => item.text).join(" ");
      const threshold = sources.match(/\b(\d+) or more (?:loose )?stools?(?: above (?:your )?(?:usual )?baseline)?\b/i)?.[1];
      const triggers = [threshold ? `${threshold} or more loose stools above your usual baseline` : "",
        bloodInStool.test(sources) ? "blood in the stool" : "",
        diarrheaWithFever.test(sources) ? "diarrhea with fever" : ""].filter(Boolean);
      add(groups.diarrhea, `Contact your oncologist immediately for ${triggers.join(", or ")}.`);
    }
    const dizzinessOnly = groups.dizziness.filter(row => !/\b(?:oncologist|oncology) immediately\b/i.test(row.text));
    if (dizzinessOnly.length) add(dizzinessOnly, "Contact your care team if diarrhea occurs with dizziness.");
    if (groups.intake.length) add(groups.intake, "Contact your care team if you are unable to eat or drink, or notice white patches in your mouth.");
    if (groups.dehydration.length) add(groups.dehydration,
      "Contact your doctor early if diarrhea, vomiting, or poor fluid intake occurs while taking blood pressure medicines, as they can cause very low blood pressure.");
    if (groups.vomiting.length) {
      const sources = groups.vomiting.map(item => item.text).join(" ");
      const count = sources.match(/more than (\d+) (?:vomits|episodes of vomiting)\s*(?:\/|per)\s*day/i)?.[1];
      const duration = sources.match(/(?:unable to keep fluids down|cannot keep fluids down) for (\d+)\s*(hours?|h)\b/i)?.[1];
      const trigger = [count ? `more than ${count} episodes of vomiting in a day` : /vomit/i.test(sources) ? "vomiting" : "",
        duration ? `being unable to keep fluids down for ${duration} hours` : /keep fluids down/i.test(sources) ? "being unable to keep fluids down" : ""].filter(Boolean).join(" or ");
      add(groups.vomiting, `Contact your care team if ${trigger || "vomiting occurs"}.`);
    }
    const unique = new Map<string, { id: string; text: string }>();
    for (const row of result) {
      const key = row.text.toLocaleLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
      const previous = unique.get(key);
      unique.set(key, previous ? { id: `${previous.id} ${row.id}`, text: previous.text } : row);
    }
    return [...unique.values()];
  }

  function reportedFactsFor(row: Packet["possibleToxicities"][number]) {
    const effectTerms = reportSymptomTerms(row.expectedToxicity);
    return evidence.filter(item => {
      if (item.id === `fact:clinician_toxicity_${row.id}`) return true;
      if (!/^fact:assessment_(?:gastrointestinal|dietary)_symptoms_/i.test(item.id)) return false;
      const label = item.text.match(/^Assessment records [^:]+:\s*(.*?)\. This does not establish a treatment cause\.$/i)?.[1];
      return Boolean(label && reportSymptomTerms(label).some(term => effectTerms.includes(term)));
    });
  }
  // A possible class-and-treatment effect is not a symptom reported by this
  // patient. Keep each matched intervention intact in its own conditional card.
  const possibleSafety = partition(guidance.possibleToxicities.map(row => ({
    id: `possible:toxicity:${row.id}`, text: row.nutritionalInterventions,
  })));
  const possibleToxicities = guidance.possibleToxicities.map(row => {
    const id = `possible:toxicity:${row.id}`;
    requireSource(id, row.nutritionalInterventions);
    if (!row.expectedToxicity.trim()) throw new ReportFallbackError("FALLBACK_SOURCE_INCOMPLETE");
    const intervention = [...possibleSafety.advice, ...possibleSafety.foodSafety, ...possibleSafety.redFlags, ...possibleSafety.monitoring]
      .filter(item => item.id === id).map(item => item.text).join(" ");
    // Shared sections do not replace the care needed to understand this card.
    const care = intervention || makeReadable(row.nutritionalInterventions, "advice");
    const summary = patientLanguage(!guidance.approvedSections && reportedFactsFor(row).length ? care : `If this effect occurs, follow this guidance. ${care}`);
    // Prefer an action from the matched recommendation itself. The conditional
    // lead is only the fallback when the approved source has no action verb.
    const highlight = selectActionHighlight(intervention) ?? selectActionHighlight(summary);
    return { ...row, summary: highlight ? summary.replace(highlight, `**${highlight}**`) : summary };
  });

  const nutritionRows = guidance.nutritionInterventions.map(row => ({
    id: `rule:nutrition:${row.id}`,
    text: requireSource(`rule:nutrition:${row.id}`, `${row.coreStrategy}\n${row.clinicalActions}`),
  }));
  const treatmentRows = [
    ...guidance.classGuidance.map(row => ({ id: `rule:class:${row.id}`,
      text: `${row.label}. ${requireSource(`rule:class:${row.id}`, row.guidance)}` })),
    ...guidance.carePlan.treatmentGuidance.map(row => ({ id: `rule:treatment:${row.id}`,
      text: requireSource(`rule:treatment:${row.id}`, row.guidance) })),
    ...guidance.carePlan.products.notes.filter(row => row.action?.type !== "remove").map(row => ({ id: `rule:exception:${row.id}`,
      text: `${row.label}. ${requireSource(`rule:exception:${row.id}`, [
        row.action ? productExceptionActionText(row.action) : "", row.guidance,
      ].filter(Boolean).join(" Explanation: "))}` })),
  ];
  const conditionRows = guidance.carePlan.coMorbidities.map(row => ({ id: `rule:comorbidity:${row.id}`,
    text: `### ${row.label}\n${requireSource(`rule:comorbidity:${row.id}`, sanitizeCondition(row.conditionId, row.guidance))}`
      .replace(/Energy and protein: use the targets for the patient's nutritional status\./i,
        "Use the energy and protein targets for your nutritional status.") }));
  const reportedEffectRows = guidance.toxicityInterventions.map(row => ({ id: `rule:toxicity:${row.id}`,
    text: `${facts.confirmedToxicityIds.includes(row.id) ? "Clinician-confirmed effect" : "Reported effect"}: ${row.expectedToxicity}. ${requireSource(`rule:toxicity:${row.id}`, row.nutritionalInterventions)}` }));
  const reportedCandidateRows = guidance.possibleToxicities.flatMap(row => {
    const reported = reportedFactsFor(row);
    if (!reported.length) return [];
    const id = `possible:toxicity:${row.id}`;
    const reportedTerms = new Set(reported.flatMap(item => reportSymptomTerms(item.text)));
    const unreportedTerms = new Set(reportSymptomTerms(row.expectedToxicity).filter(term => !reportedTerms.has(term)));
    const text = possibleSafety.advice.filter(item => {
      if (item.id !== id) return false;
      const terms = reportSymptomTerms(item.text);
      return !terms.some(term => unreportedTerms.has(term)) || terms.some(term => reportedTerms.has(term));
    }).map(item => item.text).join(" ");
    return [{ id: [id, ...reported.map(item => item.id)].join(" "), text }];
  });
  const partitions = partition([...nutritionRows, ...treatmentRows, ...conditionRows, ...reportedEffectRows,
    ...guidance.possibleToxicities.map(row => ({ id: `possible:toxicity:${row.id}`, text: row.nutritionalInterventions }))]);
  const workbookRows = guidance.approvedSections?.drugClassRows ?? [];
  const workbookWarningSources = new Set(workbookRows.map(row => `possible:toxicity:${row.id}`));
  const workbookWarnings = approvedWorkbookWarnings(workbookRows, evidenceIds);
  const otherWarnings = part(consolidateRedFlags(partitions.redFlags.filter(row => !workbookWarningSources.has(row.id))));
  const warningText = [otherWarnings.text, ...workbookWarnings.map(row => row.text)].filter(Boolean).join("\n");
  const warningEvidenceIds = [...new Set([...otherWarnings.evidenceIds, ...workbookWarnings.flatMap(row => row.evidenceIds)])];
  const nutritionContent = partition(nutritionRows).advice;
  const treatmentContent = partition(treatmentRows).advice;
  const conditionContent = partition(conditionRows).advice.filter(row => !/choose a diabetes-appropriate supplement/i.test(row.text));
  const effectContent = partition([...reportedEffectRows, ...reportedCandidateRows]).advice;
  const reportedSymptoms = groupReportedSymptoms(evidence.filter(row => row.id.startsWith("fact:assessment_") || row.id.startsWith("fact:clinician_toxicity_")));
  const nutritionTargets = nutritionContent.flatMap(row => row.text.split(/\n/u).map(text => text.trim()));
  const nutritionHasEnergyAndProtein = nutritionTargets.some(text => /^Daily energy target:/i.test(text))
    && nutritionTargets.some(text => /^Daily protein target:/i.test(text));
  const deduplicatedTreatmentContent = treatmentContent.filter(row =>
    (!nutritionHasEnergyAndProtein || !/^Daily energy target:/i.test(row.text))
    && !(reportedCandidateRows.length && /^(?:Choose soft, moist foods|Your intake may drop with mouth sores)/i.test(row.text)));
  const conditionMonitoringText = new Set([...conditionContent, ...partitions.monitoring].flatMap(row => row.text.split(/\n/u)
    .map(text => text.trim().toLocaleLowerCase())
    .filter(text => /^(?:check|monitor|track|record|watch)\b/i.test(text))));
  const deduplicatedConditionContent: typeof conditionContent = [];
  let pendingConditionHeading: (typeof conditionContent)[number] | null = null;
  for (const row of conditionContent) {
    for (const text of row.text.split(/\n/u).map(value => value.trim()).filter(Boolean)) {
      const item = { ...row, text };
      if (/^#{1,3}\s+/.test(text)) { pendingConditionHeading = item; continue; }
      if (conditionMonitoringText.has(text.toLocaleLowerCase())) continue;
      if (pendingConditionHeading) { deduplicatedConditionContent.push(pendingConditionHeading); pendingConditionHeading = null; }
      deduplicatedConditionContent.push(item);
    }
  }
  const actionLines = [...nutritionContent, ...treatmentContent].flatMap(row => row.text.split(/\n/u)
    .map(text => ({ id: row.id, text: text.trim().replace(/^[•-]\s*/u, "") }))
    .filter(item => /^(?:if\b.{0,120}\b(?:contact|call|tell|discuss|check)|contact|call|tell|discuss|seek)\b/i.test(item.text)));
  const monitoringLines = [...nutritionContent, ...treatmentContent, ...conditionContent, ...partitions.monitoring].flatMap(row => row.text.split(/\n/u)
    .map(text => ({ id: row.id, text: text.trim().replace(/^[•-]\s*/u, "") }))
    .filter(item => /^(?:monitor|track|check|record|keep track|watch)\b/i.test(item.text)
      && /\b(?:weight|blood pressure|thyroid-stimulating hormone|thyroid|CBC|cycle|visit|intake|reading|symptoms?)\b/i.test(item.text)
      && !/:\s*$/.test(item.text)));
  const action = actionLines[0];
  const monitoring = monitoringLines.filter(line => line.text !== action?.text);
  const summary = closingReportSummary({
    riskLabel: input.classification.label,
    evidence,
    nutrition: [...nutritionContent, ...treatmentContent, ...effectContent],
    monitoring,
    products: guidance.carePlan.products.status === "selected"
      ? guidance.carePlan.products.plans.map(row => ({ id: `rule:product:${row.id}`, text: row.products })) : [],
  });
  // Build complete sentences from pinned facts, rather than joining raw labels.
  // Qualify the effect on eating only when the matched guidance supports it.
  const sentence = (text: string) => /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;
  const recordedLabel = (text: string) => text.replace(/^[^:]+:\s*/u, "").replace(/\.$/u, "");
  const nutritionalStatus = evidence.find(row => row.id === "fact:nutritional_status");
  const treatmentStatus = evidence.find(row => row.id === "fact:treatment_status");
  const treatmentTypes = evidence.filter(row => row.id.startsWith("fact:treatment_type_"));
  const risk = input.classification.label.toLocaleLowerCase().replace(/\b(low|moderate|high) risk\b/u, "$1 nutritional risk");
  const interpretationRows = [{
    id: nutritionalStatus ? `fact:niq_risk ${nutritionalStatus.id}` : "fact:niq_risk",
    text: `The NIQ assessment indicates ${risk}${nutritionalStatus
      ? `, with the patient currently classified as ${recordedLabel(nutritionalStatus.text).toLocaleLowerCase()}` : ""}.`,
  }];
  const appetite = evidence.find(row => row.id.startsWith("fact:assessment_appetite_status_"));
  const activity = evidence.find(row => row.id.startsWith("fact:assessment_functional_capacity_"));
  const answerLabel = (row: ReportEvidence) => recordedLabel(row.text.replace(/\. This does not establish a treatment cause\.$/u, "")).toLocaleLowerCase();
  const symptom = reportedSymptoms.find(row => row.text.startsWith("You reported "));
  const appetiteLabel = appetite ? answerLabel(appetite) : "";
  const activityAndAppetite = new Intl.ListFormat("en-GB").format([
    ...(appetiteLabel ? [appetiteLabel === "no appetite" ? appetiteLabel : `a ${appetiteLabel} appetite`] : []),
    ...(activity ? [answerLabel(activity)] : []),
  ]);
  const symptoms = symptom?.text.replace(/^You reported |\.$/gu, "").replace(/\bacidity\s*\/\s*reflux\b/giu, "acid reflux");
  const findings = [symptoms, activityAndAppetite].filter(Boolean).join(", with ");
  const symptomImpacts: typeof interpretationRows = [];
  if (findings) {
    interpretationRows.push({
      id: [appetite?.id, activity?.id, symptom?.id].filter(Boolean).join(" "),
      text: `The patient reports ${findings}.`,
    });
    if (symptom) {
      const impacts = evidence.filter(row => row.id.startsWith("interpretation:impact:")).flatMap(row => {
        const match = /^Reported symptom match: ([^.]+)\. Approved rationale for [^:]+:\s*([\s\S]+)$/u.exec(row.text);
        return match ? [{ id: row.id, terms: reportSymptomTerms(match[1]!), rationale: match[2]! }] : [];
      });
      // Use only direct, recognisable rationales from the matched workbook rows.
      const supported = [
        { term: "nausea", rationale: /^Nausea(?: and vomiting)? can reduce food\b/iu, text: "If nausea persists, it may reduce food intake." },
        { term: "mucositis", rationale: /^(?:MUCOSITIS · SORE MOUTH\s+)?Painful eating\b|^Oral inflammation and painful sores can make chewing\b|^Painful mouth limits chewing\b/iu, text: "If mouth sores persist, they may make eating painful." },
        { term: "taste_changes", rationale: /^Altered taste can reduce food enjoyment\b/iu, text: "If taste changes persist, they may make food less enjoyable." },
      ];
      for (const { term, rationale, text } of supported) {
        const impact = impacts.find(row => row.terms.includes(term) && rationale.test(row.rationale));
        if (impact) symptomImpacts.push({ id: `${symptom.id} ${impact.id}`, text });
      }
    }
  } else {
    const weight = evidence.find(row => row.id === "fact:weight_direction");
    const change = weight?.text.match(/^Recorded weight (gain|loss): ([\d.]+) kg previously and ([\d.]+) kg currently \(([\d.]+)%\)\./u);
    if (weight && change) {
      interpretationRows.push({ id: weight.id, text: `Recorded weight changed from ${change[2]} to ${change[3]} kg, a ${change[4]}% ${change[1]}.` });
    }
  }
  const treatmentList = new Intl.ListFormat("en-GB").format(treatmentTypes.map(row =>
    recordedLabel(row.text).toLocaleLowerCase().replace(/^chemotherapy \(cytotoxic\)$/u, "cytotoxic chemotherapy")));
  const followUpCandidate = evidence.find(row => row.id.startsWith("interpretation:follow-up:")) ?? monitoring.find(row => row.id.startsWith("rule:nutrition:")
    && /\b(?:weight|appetite|intake|symptoms?)\b/iu.test(row.text)
    && /\b(?:daily|weekly|every|each|before|after|during|at the next)\b/iu.test(row.text)
    && !/[;—\n]/u.test(row.text));
  const nutritionFollowUp = followUpCandidate && countInterpretationWords(part([...interpretationRows, ...symptomImpacts, followUpCandidate]).text)
    <= MAX_NUTRITION_INTERPRETATION_WORDS ? followUpCandidate : undefined;
  if (nutritionFollowUp) interpretationRows.push(...symptomImpacts);
  if (treatmentStatus || treatmentList) {
    const status = treatmentStatus ? recordedLabel(treatmentStatus.text) : "";
    const context = status === "Newly Diagnosed" ? "The patient is newly diagnosed"
      : status === "Under Treatment" ? "The patient is under treatment"
      : status === "Post Treatment" || status === "Post-Treatment" ? "The patient is post-treatment" : "";
    const planned = evidence.find(row => row.id === "fact:planned_treatment_start");
    interpretationRows.push({
      id: [treatmentStatus?.id, planned?.id, ...treatmentTypes.map(row => row.id)].filter(Boolean).join(" "),
      text: status === "Under Treatment" && treatmentList && !planned ? sentence(`The patient is currently receiving ${treatmentList}`) : context
        ? sentence(`${context}${treatmentList ? `, with ${treatmentList} ${planned ? "planned" : "documented"}` : ""}`)
        : treatmentList ? sentence(`${treatmentList} is ${planned ? "planned" : "documented"}`)
          : sentence(`The recorded treatment status is ${status.toLocaleLowerCase()}`),
    });
  }
  if (!nutritionFollowUp) interpretationRows.push(...symptomImpacts);
  // Keep complete sentences and their citations. The chart and care sections retain the underlying detail.
  const conciseInterpretation: typeof interpretationRows = [];
  for (const row of interpretationRows) {
    const candidate = [...conciseInterpretation, row, ...(nutritionFollowUp ? [nutritionFollowUp] : [])];
    if (countInterpretationWords(part(candidate).text) <= MAX_NUTRITION_INTERPRETATION_WORDS) conciseInterpretation.push(row);
  }
  if (nutritionFollowUp) conciseInterpretation.push({ ...nutritionFollowUp, text: sentence(nutritionFollowUp.text) });
  const interpretation = part(conciseInterpretation.map(row => ({ ...row, text: row.text.replace(/\s*[;—]\s*/gu, ", ") })));
  const narrative: CompleteReportNarrative = {
    // Clinical facts already have their own cards; interpretation stays brief.
    overview: part([]),
    keyFindings: { ...interpretation, text: interpretation.text.replace(/\n+/g, " ") },
    actionSummary: part(action ? [action] : []),
    monitoringSummary: part(monitoring),
    overallSummary: summary,
    nutritionAdvice: part(nutritionContent),
    treatmentAdvice: part(deduplicatedTreatmentContent),
    conditionAdvice: part(deduplicatedConditionContent),
    effectsAdvice: part(effectContent),
    foodSafetyAdvice: part(partitions.foodSafety),
    redFlagsAdvice: { text: warningText, evidenceIds: warningEvidenceIds },
  };
  for (const field of Object.keys(narrative) as Array<keyof CompleteReportNarrative>)
    narrative[field].text = markFallbackHighlight(field, narrative[field].text);
  const sectionFor = (id: string): keyof ReportNarrative | "possible" | null => {
    if (id.startsWith("rule:nutrition:")) return "nutritionAdvice";
    if (["rule:class:", "rule:treatment:", "rule:exception:"].some(prefix => id.startsWith(prefix))) return "treatmentAdvice";
    if (id.startsWith("rule:comorbidity:")) return "conditionAdvice";
    if (id.startsWith("rule:toxicity:")) return "effectsAdvice";
    // The selected product plan has its own structured UI card.
    if (id.startsWith("rule:product:")) return null;
    if (id.startsWith("possible:toxicity:")) return "possible";
    return null;
  };
  const possibleIds = new Set(possibleToxicities.map(row => `possible:toxicity:${row.id}`));
  for (const row of evidence) {
    const section = sectionFor(row.id);
    if (section === "possible" ? !possibleIds.has(row.id)
    : section && !Object.values(narrative).some(part => part.evidenceIds.includes(row.id)))
      throw new ReportFallbackError("FALLBACK_SOURCE_INCOMPLETE");
  }
  // The approved rules are the fallback authority. Preserve their general
  // guidance alongside the matched kidney qualification rather than vetoing
  // the whole report or choosing an unsupported replacement target.
  const kidneyRows = conditionRows.filter(row => hasMatchedKidneyCondition(evidence.filter(source => source.id === row.id)));
  if (kidneyRows.length) {
    const qualification = part(kidneyRows);
    for (const field of ["nutritionAdvice", "treatmentAdvice"] as const) {
      if (!narrative[field].text.trim()) continue;
      narrative[field] = {
        text: `${qualification.text}\n\nDiscuss these nutrition recommendations with your treating team:\n${narrative[field].text}`,
        evidenceIds: [...new Set([...qualification.evidenceIds, ...narrative[field].evidenceIds])],
      };
    }
  }
  if (Object.values(narrative).some(row => row.text.length > 4000 || row.evidenceIds.length > 100) ||
    possibleToxicities.some(row => row.summary.length > 12000) || !narrativeSchema.safeParse(narrative).success)
    throw new ReportFallbackError("FALLBACK_CONTENT_TOO_LARGE");
  return { narrative, guidance: { ...guidance, possibleToxicities } };
}

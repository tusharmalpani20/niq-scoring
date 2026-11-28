type WarningRule = { id: string; escalation: string; intervention: string };
type Warning = { text: string; evidenceIds: string[] };

const labThreshold = /\b(?:ANC|WBC|creatinine|platelets?|electrolytes?|laboratory|lab results?)\b/iu;
const patientTrigger = /^(?:rapid weight gain|new (?:or worsening )?(?:breathlessness|swelling|numbness|diarrh(?:oea|ea))|any new diarrh(?:oea|ea)|(?:\d+ or more|more than \d+) vomiting episodes|persistent vomiting|unable to maintain (?:oral )?fluid(?:s| intake)|(?:mucositis )?pain interfering with oral intake|diarrh(?:oea|ea) of \d+ or more stools|\d+ or more stools per day|throat tightness|persistent numbness|reduced urine output)\b/iu;
const symptomsAfterCreatinine = /^serum creatinine rise\b[^\r\n]+?,\s*(reduced urine output or new oedema[.!?]?)$/iu;
const sharedReferral = /^(?:Report this to the oncologists['’]? team for appropriate treatment|Report to the oncology team (?:within \d+ hours?|the same day|immediately))\.?$/iu;
const inlineTiming = /\s+\(report (the same day|immediately|within \d+ hours?)\)[.!]?$/iu;
const completeUrgentWarning = /\b(?:contact|call|consult|seek|report|notify|visit|go to)\b/iu;
const urgentTiming = /\b(?:immediately|same[- ]day|urgent(?:ly)?|emergency|at once)\b/iu;
const recognizableTrigger = /\b(?:if|when|fever|temperature|chills|breathless\w*|diarrh(?:ea|oea)|vomit\w*|dehydration|unable|pain|bleeding|jaundice|palpitations?)\b/iu;
const capitalize = (line: string) => line.replace(/^./u, letter => letter.toLocaleUpperCase());
const finish = (line: string) => /[.!?]$/u.test(line) ? line : `${line}.`;
const tidy = (line: string) => line.trim().replace(/\s+([.!?])$/u, "$1");
const plainTrigger = (text: string) => text
  .replace(/\bmucositis pain interfering with oral intake\b/iu, "mouth soreness that makes it hard to eat")
  .replace(/\borthopnoea\b/iu, "shortness of breath when lying down")
  .replace(/\boedema\b/iu, "swelling")
  .replace(/\bbreakthrough vomiting despite prophylaxis\b/iu, "vomiting despite preventive treatment");

export function approvedWorkbookWarnings(rows: readonly WarningRule[], knownEvidence: ReadonlySet<string>): Warning[] {
  const explicit: Warning[] = [];
  const combined: Array<{ trigger: string; action: string; id: string }> = [];
  for (const row of rows) {
    const id = `possible:toxicity:${row.id}`;
    if (!knownEvidence.has(id)) continue;
    const escalation = row.escalation.split(/\r?\n/u).map(tidy).filter(Boolean);
    const lines = [...escalation, ...row.intervention.split(/\r?\n/u)];
    for (const raw of lines) {
      const text = tidy(raw.replace(/^\s*[•-]\s*/u, "").replace(/^RED FLAG:\s*/iu, ""));
      if (completeUrgentWarning.test(text) && urgentTiming.test(text) && recognizableTrigger.test(text) &&
        !labThreshold.test(text) && !inlineTiming.test(text)) explicit.push({ text, evidenceIds: [id] });
    }

    // A trailing reporting note applies to the trigger bullets in this row.
    // A trigger's own timing takes priority over that shared note.
    const footer = escalation.at(-1)?.replace(/^(?:Notify)?\s*:\s*/iu, "") ?? "";
    if (!sharedReferral.test(footer)) continue;
    const contact = /^report this/iu.test(footer) ? "report this to your oncology team" : footer.toLocaleLowerCase().replace(/[.!?]$/u, "");
    for (const raw of escalation.slice(0, -1)) {
      if (!/^[•-]\s*/u.test(raw)) continue;
      const sourceTrigger = raw.replace(/^[•-]\s*/u, "");
      // The separate lab threshold stays in the clinician reckoner.
      const trigger = symptomsAfterCreatinine.exec(sourceTrigger)?.[1] ?? sourceTrigger;
      if (!patientTrigger.test(trigger) || labThreshold.test(trigger) ||
        (completeUrgentWarning.test(trigger) && !inlineTiming.test(trigger))) continue;
      const timing = inlineTiming.exec(trigger);
      const action = timing ? `report this to your oncology team ${timing[1]!.toLocaleLowerCase()}` : contact;
      const description = capitalize(plainTrigger(trigger.replace(inlineTiming, "").replace(/[.!?]$/u, "")));
      combined.push({ trigger: description, action, id });
    }
  }
  // If the same contact instruction has a longer version of the exact
  // trigger, show it once and retain both source IDs.
  const covers = (longer: typeof combined[number], shorter: typeof combined[number]) =>
    longer.action === shorter.action && longer.trigger.startsWith(`${shorter.trigger}, or `);
  const paired = combined.filter(row => !combined.some(other => covers(other, row))).map(row => ({
    text: finish(`${row.trigger}: ${row.action}`),
    evidenceIds: [row.id, ...combined.filter(other => covers(row, other)).map(other => other.id)],
  }));
  const unique = new Map<string, Warning>();
  for (const warning of [...explicit, ...paired]) {
    const key = warning.text.toLocaleLowerCase().replace(/[.!?]$/u, "");
    const previous = unique.get(key);
    if (previous) previous.evidenceIds.push(...warning.evidenceIds);
    else unique.set(key, warning);
  }
  return [...unique.values()];
}

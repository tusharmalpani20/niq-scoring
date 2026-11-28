export type RuleRow = {
  classId: string | null;
  effect: string;
  intervention: string;
  escalation: string;
  referenceIds: string[];
};

export type SourceText = { text: string; referenceIds: string[] };

export function approvedLine(rows: readonly RuleRow[], field: "intervention" | "escalation", pattern: RegExp): SourceText | undefined {
  for (const row of rows) {
    const line = row[field].split(/\r?\n/u)
      .map(line => line.trim().replace(/^•\s*/u, "").replace(/\s+([.!?])$/u, "$1"))
      .find(line => pattern.test(line));
    if (line) return { text: line, referenceIds: row.referenceIds };
  }
  return undefined;
}

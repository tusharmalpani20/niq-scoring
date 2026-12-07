type ProteinRange = { min: number; max: number };
type ProteinTarget = { perKg: ProteinRange; perDay: ProteinRange };

// Match daily or weight-based amounts, keeping their units and nearby clinical wording.
const proteinAmount = /(?<![\w.])(?:(?:at least|above|more than|greater than|up to|[≥>])[ \t]*)?\d+(?:\.\d+)?(?:[ \t]*(?:[–—-]|to|up to)[ \t]*\d+(?:\.\d+)?)?[ \t]*(g(?:rams?)?(?:[ \t]+(?:of[ \t]+)?protein)?)([ \t]*(?:\/[ \t]*kg|per[ \t]+kilogram(?:[ \t]+of[ \t]+body[ \t]+weight)?))?([ \t]*(?:\/[ \t]*d(?:ay)?|per[ \t]+day))?\b/giu;

export function useCalculatedProtein(text: string, target: ProteinTarget | undefined): string {
  if (!target) return text;
  return text.split("\n").map(line => line.replace(proteinAmount, (match, unit: string, weight: string | undefined, day: string | undefined, offset: number) => {
    // Portions, non-protein doses and thresholds for escalation are separate from targets.
    if (!weight && !day) return match;
    const clause = line.slice(0, offset).split(/[.!?;,]\s+/u).at(-1) ?? "";
    if (/\b(?:if|when)\b|(?:\b(?:below|less than|under)|[<≤])\s*$/iu.test(clause)) return match;
    const following = line.slice(offset + match.length);
    if (!/\bprotein\b/iu.test(`${clause} ${unit}`) && !/^\s+(?:of\s+)?protein\b/iu.test(following)) return match;
    const { min, max } = weight ? target.perKg : target.perDay;
    const amount = min === max ? String(min) : `${min}–${max}`;
    return `${amount} ${unit}${weight ?? ""}${day ?? (/\bper\b/iu.test(weight ?? "") ? " per day" : "/day")}`;
  })).join("\n");
}

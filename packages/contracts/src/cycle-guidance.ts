import { z } from "zod";
import { ruleIdSchema } from "./rule-definition";

const sourceText = (limit: number) => z.string().max(limit).refine(text => text.trim().length > 0, "Enter text.");
const day = z.number().int().min(1).max(28);
const phaseSchema = z.object({
  label: z.enum(["Hot zone", "Nadir", "Recovery", "Pre-cycle"]),
  startDay: day,
  endDay: day,
}).strict();
const panelSchema = z.object({ heading: sourceText(300), guidance: sourceText(12000) }).strict();

const guideSchema = z.object({
  days: z.literal([14, 21, 28]),
  overview: sourceText(12000),
  phases: z.array(phaseSchema).min(1).max(4),
  sections: z.array(z.object({
    id: ruleIdSchema,
    title: sourceText(300),
    note: z.string().max(12000).optional(),
    panels: z.array(panelSchema).min(1).max(5),
  }).strict()).min(1).max(100),
}).strict().superRefine((guide, context) => {
  const phaseLabels = new Set<string>();
  let lastDay = 0;
  guide.phases.forEach(({ label, startDay, endDay }, index) => {
    if (startDay <= lastDay || endDay < startDay || endDay > guide.days) {
      context.addIssue({ code: "custom", path: ["phases", index], message: `Enter ordered phase windows without overlaps, ending by Day ${guide.days}.` });
    }
    if (phaseLabels.has(label)) context.addIssue({ code: "custom", path: ["phases", index, "label"], message: "Each phase can appear only once." });
    phaseLabels.add(label);
    lastDay = endDay;
  });
  if (new Set(guide.sections.map(section => section.id)).size !== guide.sections.length) {
    context.addIssue({ code: "custom", path: ["sections"], message: "Class guidance sections must have unique IDs within this cycle." });
  }
});

/** Versioned cycle guides. Source groups and dosing notes retain their own scope. */
export const cycleGuidanceSchema = z.object({
  guides: z.array(guideSchema).min(1).max(3).refine(guides => new Set(guides.map(guide => guide.days)).size === guides.length, "Save one guide per cycle length."),
  references: z.array(z.object({ id: z.string().regex(/^(?:[1-9]\d{0,2}|P)$/), text: sourceText(4000) }).strict())
    .max(100).refine(references => new Set(references.map(reference => reference.id)).size === references.length, "Cycle reference IDs must be unique."),
}).strict();

export type CycleGuidance = z.infer<typeof cycleGuidanceSchema>;

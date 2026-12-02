import { useState } from "react";
import { foodRestrictionConfigSchema, foodRestrictionOptionId, type FinalAssessmentDefinition } from "@niq-scoring/contracts/final-assessment";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";

type FoodRestrictionConfig = NonNullable<FinalAssessmentDefinition["foodRestrictionConfig"]>;

const starterChoices: FoodRestrictionConfig["options"] = [
  { id: "lactose", label: "Lactose intolerance" },
  { id: "gluten", label: "Gluten sensitivity" },
];

export function FoodRestrictionEditor({ value, disabled, onChange }: {
  value: FoodRestrictionConfig | undefined;
  disabled: boolean;
  onChange: (next: FoodRestrictionConfig | undefined) => void;
}) {
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");

  function addChoice() {
    if (!value) return;
    const label = choice.trim();
    const id = starterChoices.find(option => option.label === label)?.id ?? foodRestrictionOptionId(label);
    const next = foodRestrictionConfigSchema.safeParse({ options: [...value.options, { id, label }] });
    if (!next.success) {
      setError(next.error.issues[0]?.message ?? "Enter a valid choice.");
      return;
    }
    onChange(next.data);
    setChoice("");
    setError("");
  }

  return <section className="space-y-4 rounded-xl border bg-card p-4" aria-labelledby="food-restriction-title">
    <div className="space-y-1">
      <h3 id="food-restriction-title" className="text-base font-medium">Food allergies and intolerances</h3>
      <p className="text-sm text-muted-foreground">Appears after Stool frequency in the assessment. Answers guide food suggestions and carry no points.</p>
    </div>
    <label className="flex w-fit items-center gap-2 text-sm font-medium">
      <input className="size-4 accent-primary" type="checkbox" checked={Boolean(value)} disabled={disabled} onChange={event => {
        setChoice("");
        setError("");
        onChange(event.target.checked ? { options: starterChoices.map(option => ({ ...option })) } : undefined);
      }} />
      Enable food allergy and intolerance questions
    </label>
    {value && <div className="space-y-3">
      <p className="text-sm text-muted-foreground">The assessment asks Yes, No, or Not sure. With Yes, staff can select multiple choices or enter other allergies and intolerances separately.</p>
      {value.options.length > 0 && <ul className="divide-y rounded-lg border" aria-label="Food restriction choices">
        {value.options.map(option => <li key={option.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <span className="min-w-0 break-words">{option.label}</span>
          {!disabled && <Button type="button" variant="outline" size="sm" aria-label={`Remove ${option.label}`} onClick={() => onChange({ options: value.options.filter(item => item.id !== option.id) })}>Remove</Button>}
        </li>)}
      </ul>}
      {!disabled && <div className="space-y-1">
        <label className="text-sm font-medium" htmlFor="new-food-restriction">New choice</label>
        <div className="flex flex-wrap gap-2">
          <Input id="new-food-restriction" className="w-full sm:max-w-xs" maxLength={100} value={choice} aria-invalid={Boolean(error)} aria-describedby={error ? "food-restriction-error" : undefined} onChange={event => { setChoice(event.target.value); setError(""); }} />
          <Button type="button" variant="outline" disabled={!choice.trim() || value.options.length >= 50} onClick={addChoice}>Add choice</Button>
        </div>
        {error && <p id="food-restriction-error" role="alert" className="text-sm text-destructive">{error}</p>}
      </div>}
    </div>}
  </section>;
}

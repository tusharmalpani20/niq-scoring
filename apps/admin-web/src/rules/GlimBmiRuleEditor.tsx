import { useState } from "react";
import { glimBmiRuleSchema, type GlimBmiRule } from "@niq-scoring/contracts/care-plan-guidance";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

type Props = { value: GlimBmiRule | undefined; disabled: boolean; onChange: (value: GlimBmiRule) => void };
const ageBands = [["underAgeCutoff", "Below the age cutoff"], ["atOrAboveAgeCutoff", "At or above the age cutoff"]] as const;
const bmiFields = [["severeBelow", "Severe below"], ["normalFrom", "Normal from"]] as const;
const bmiText = (value: number) => Number.isInteger(value) ? value.toFixed(1) : String(value);

export function GlimBmiRuleEditor({ value, disabled, onChange }: Props) {
  const [editing, setEditing] = useState<GlimBmiRule | null>(null);
  const [error, setError] = useState("");

  const open = () => {
    setError("");
    setEditing(value ?? {
      population: "global", requiresSixMonthWeight: true, ageCutoffYears: 0,
      underAgeCutoff: { severeBelow: 0, normalFrom: 0 },
      atOrAboveAgeCutoff: { severeBelow: 0, normalFrom: 0 },
    });
  };
  const save = () => {
    const result = glimBmiRuleSchema.safeParse(editing);
    if (!result.success) {
      const message = result.error.issues.find(issue => issue.code === "custom")?.message;
      setError(message ?? "Enter an age cutoff in whole years and positive BMI cutoffs for both age groups.");
      return;
    }
    onChange(result.data);
    setEditing(null);
  };

  return <div className="space-y-3" aria-label="Global GLIM BMI rule">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-medium">Global GLIM BMI</h3>
        <p className="mt-1 text-sm text-muted-foreground">Requires a recorded weight from six months ago. BMI is in kg/m².</p>
      </div>
      {!disabled && <Button type="button" variant="outline" size="sm" onClick={open}>{value ? "Edit GLIM BMI" : "Add GLIM BMI"}</Button>}
    </div>
    {value ? <div className="rounded-lg border">
      <Table className="min-w-[32rem]" aria-label="Global GLIM BMI thresholds">
        <TableHeader><TableRow className="bg-primary/5">
          <TableHead>Age group</TableHead><TableHead>Severe low BMI</TableHead><TableHead>Moderate low BMI</TableHead><TableHead>Normal / not low</TableHead>
        </TableRow></TableHeader>
        <TableBody>{ageBands.map(([key]) => {
          const { severeBelow, normalFrom } = value[key];
          const age = key === "underAgeCutoff" ? `Under ${value.ageCutoffYears} years` : `${value.ageCutoffYears} years or older`;
          return <TableRow key={key}>
            <TableCell className="font-medium">{age}</TableCell><TableCell>{`< ${bmiText(severeBelow)}`}</TableCell>
            <TableCell>{`${bmiText(severeBelow)} to < ${bmiText(normalFrom)}`}</TableCell><TableCell>{`≥ ${bmiText(normalFrom)}`}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
    </div> : <p className="rounded-lg border p-3 text-sm text-muted-foreground">This version has no saved GLIM BMI rule.</p>}

    <Dialog open={editing !== null} onOpenChange={open => { if (!open) setEditing(null); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{value ? "Edit GLIM BMI" : "Add GLIM BMI"}</DialogTitle>
          <DialogDescription>The rule requires six-month weight for both age groups.</DialogDescription>
        </DialogHeader>
        {editing && <div className="space-y-3">
          <label className="block space-y-1 text-sm font-medium">
            <span>Age cutoff (years)</span>
            <Input type="number" min={1} step={1} value={editing.ageCutoffYears || ""} onChange={event => setEditing({ ...editing, ageCutoffYears: Number(event.target.value) })} />
          </label>
          {ageBands.map(([key, label]) => <fieldset key={key} className="grid grid-cols-2 gap-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{label}</legend>
            {bmiFields.map(([field, label]) => <label key={field} className="block space-y-1 text-sm font-medium">
              <span>{label}</span>
              <Input type="number" min={0} step="any" value={editing[key][field] || ""} onChange={event => {
                setEditing({ ...editing, [key]: { ...editing[key], [field]: Number(event.target.value) } });
              }} />
            </label>)}
          </fieldset>)}
        </div>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="button" disabled={disabled} onClick={save}>Save rule</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}

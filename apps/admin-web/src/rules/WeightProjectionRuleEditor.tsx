import { useState } from "react";
import { WEIGHT_PROJECTION_TRIGGERS, weightProjectionRuleSchema, type WeightProjectionRule } from "@niq-scoring/contracts/care-plan-guidance";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

type Props = { value: WeightProjectionRule | undefined; disabled: boolean; onChange: (value: WeightProjectionRule) => void };
const editableOutcomes = [["oneFlagLossPercent", "Loss with one flag (%)"], ["multipleFlagsLossPercent", "Loss with two or three flags (%)"]] as const;

export function WeightProjectionRuleEditor({ value, disabled, onChange }: Props) {
  const [editing, setEditing] = useState<WeightProjectionRule | null>(null);
  const [error, setError] = useState("");
  const open = () => {
    setError("");
    setEditing(value ?? { requiresCompleteInputs: true, horizonDays: 14,
      triggers: { ...WEIGHT_PROJECTION_TRIGGERS, appetiteIds: [...WEIGHT_PROJECTION_TRIGGERS.appetiteIds] },
      noFlagsLossPercent: 0, oneFlagLossPercent: 0, multipleFlagsLossPercent: 0 });
  };
  const save = () => {
    const result = weightProjectionRuleSchema.safeParse(editing);
    if (!result.success) {
      const message = result.error.issues.find(issue => issue.code === "custom")?.message;
      setError(message ?? "Enter projected losses greater than 0% and no higher than 100%.");
      return;
    }
    onChange(result.data);
    setEditing(null);
  };

  return <section aria-label="Weight projection rule" className="space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-medium">Weight projection</h3>
        <p className="mt-1 text-sm text-muted-foreground">Uses recorded weight, tumour type, appetite and current treatments. For newly diagnosed patients with no active treatment, the treatment count is zero.</p>
      </div>
      {!disabled && <Button type="button" variant="outline" size="sm" onClick={open}>{value ? "Edit weight projection" : "Add weight projection"}</Button>}
    </div>
    {value ? <>
      <dl aria-label="Weight projection flags" className="grid gap-2 text-sm sm:grid-cols-3">
        <div className="rounded-md bg-primary/5 px-3 py-2"><dt className="font-medium">Treatment</dt><dd>{value.triggers.minimumTreatments} or more concurrent treatments</dd></div>
        <div className="rounded-md bg-primary/5 px-3 py-2"><dt className="font-medium">Tumour type</dt><dd>Metastatic / secondary</dd></div>
        <div className="rounded-md bg-primary/5 px-3 py-2"><dt className="font-medium">Appetite</dt><dd>Reduced or no appetite</dd></div>
      </dl>
      <div className="rounded-lg border">
        <Table aria-label="Weight projection outcomes">
          <TableHeader><TableRow className="bg-primary/5">
            <TableHead>Flags</TableHead>
            <TableHead>{value.horizonDays ? `Projected weight reduction over ${value.horizonDays} days` : "Projected weight reduction"}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            <TableRow><TableCell>None</TableCell><TableCell>{value.noFlagsLossPercent}% (weight maintained)</TableCell></TableRow>
            <TableRow><TableCell>One</TableCell><TableCell>{value.oneFlagLossPercent}%</TableCell></TableRow>
            <TableRow><TableCell>Two or three</TableCell><TableCell>{value.multipleFlagsLossPercent}%</TableCell></TableRow>
          </TableBody>
        </Table>
      </div>
    </> : <p className="rounded-lg border p-3 text-sm text-muted-foreground">This version has no saved weight projection rule.</p>}

    <Dialog open={editing !== null} onOpenChange={open => { if (!open) setEditing(null); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{value ? "Edit weight projection" : "Add weight projection"}</DialogTitle>
          <DialogDescription>When the required inputs produce no flags, the projection keeps the recorded weight.</DialogDescription>
        </DialogHeader>
        {editing && <div className="space-y-3">{editableOutcomes.map(([key, label]) => <label key={key} className="block space-y-1 text-sm font-medium">
          <span>{label}</span>
          <Input type="number" min={0} max={100} step="any" value={editing[key] || ""} onChange={event => setEditing({ ...editing, [key]: Number(event.target.value) })} />
        </label>)}</div>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="button" disabled={disabled} onClick={save}>Save rule</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}

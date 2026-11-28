import { useState } from "react";
import { cachexiaRuleSchema, type CachexiaRule } from "@niq-scoring/contracts/care-plan-guidance";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";

type Props = { value: CachexiaRule | undefined; disabled: boolean; onChange: (value: CachexiaRule) => void };
const limits = [["cachexiaFromPercent", "Cachexia starts at (%)"], ["cachexiaThroughPercent", "Cachexia ends at (%)"]] as const;

export function CachexiaRuleEditor({ value, disabled, onChange }: Props) {
  const [editing, setEditing] = useState<CachexiaRule | null>(null);
  const [error, setError] = useState("");
  const open = () => {
    setError("");
    setEditing(value ?? { requiresSixMonthWeight: true, noLossBand: "at_risk", cachexiaFromPercent: 0, cachexiaThroughPercent: 0 });
  };
  const save = () => {
    const result = cachexiaRuleSchema.safeParse(editing);
    if (!result.success) {
      const message = result.error.issues.find(issue => issue.code === "custom")?.message;
      setError(message ?? "Enter two weight-loss cutoffs greater than 0% and no higher than 100%.");
      return;
    }
    onChange(result.data);
    setEditing(null);
  };
  const bands = value ? [
    ["At Risk", "Weight stayed the same or increased"],
    ["Pre-cachexia", `Weight loss greater than 0% and below ${value.cachexiaFromPercent}%`],
    ["Cachexia", `Weight loss of ${value.cachexiaFromPercent}% to ${value.cachexiaThroughPercent}%, inclusive`],
    ["Refractory", `Weight loss above ${value.cachexiaThroughPercent}%`],
  ] : [];

  return <section aria-label="Cachexia scale" className="space-y-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-medium">Cachexia</h3>
        <p className="mt-1 text-sm text-muted-foreground">Requires current weight and weight from six months ago.</p>
      </div>
      {!disabled && <Button type="button" variant="outline" size="sm" onClick={open}>{value ? "Edit cachexia" : "Add cachexia"}</Button>}
    </div>
    {value ? <div className="rounded-lg border">
      <Table className="min-w-[25rem]" aria-label="Six-month cachexia bands">
        <TableHeader><TableRow className="bg-primary/5">
          <TableHead>Band</TableHead><TableHead>Six-month weight change</TableHead>
        </TableRow></TableHeader>
        <TableBody>{bands.map(([label, rule]) => <TableRow key={label}>
          <TableCell className="font-medium">{label}</TableCell><TableCell>{rule}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </div> : <p className="rounded-lg border p-3 text-sm text-muted-foreground">This version has no saved cachexia rule.</p>}

    <Dialog open={editing !== null} onOpenChange={open => { if (!open) setEditing(null); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{value ? "Edit cachexia" : "Add cachexia"}</DialogTitle>
          <DialogDescription>Both cutoffs are included in the Cachexia band. Stable or increased weight is At Risk.</DialogDescription>
        </DialogHeader>
        {editing && <div className="grid gap-3 sm:grid-cols-2">{limits.map(([key, label]) => <label key={key} className="block space-y-1 text-sm font-medium">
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

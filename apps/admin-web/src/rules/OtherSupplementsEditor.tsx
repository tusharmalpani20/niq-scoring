import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { otherSupplementsSchema, type CarePlanGuidance } from "@niq-scoring/contracts/care-plan-guidance";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui/table";
import { Textarea } from "../components/ui/textarea";
import { newRuleId } from "./questionnaire-model";

type Supplements = NonNullable<CarePlanGuidance["otherSupplements"]>;
type Supplement = Supplements["entries"][number];
type Reference = Supplements["references"][number];
type EditorItem = { kind: "supplement"; item: Supplement } | { kind: "reference"; item: Reference };
type Props = { value: Supplements | undefined; disabled: boolean; onChange: (value: Supplements) => void };

const empty: Supplements = { entries: [], references: [] };
const fieldStyle = "grid gap-2 text-sm font-medium";
const cellStyle = "px-3 py-2.5 align-top whitespace-pre-wrap break-words";

function itemLabel(entry: EditorItem) {
  return entry.kind === "supplement" ? entry.item.nutrient : `reference ${entry.item.number}`;
}

export function OtherSupplementsEditor({ value = empty, disabled, onChange }: Props) {
  const [editing, setEditing] = useState<EditorItem | null>(null);
  const [deleting, setDeleting] = useState<EditorItem | null>(null);
  const [error, setError] = useState("");
  const linkedReferenceIds = new Set(value.entries.flatMap(entry => entry.referenceIds));
  const referencesById = new Map(value.references.map(reference => [reference.id, reference]));
  const isNew = editing && !(editing.kind === "supplement" ? value.entries : value.references).some(item => item.id === editing.item.id);

  function edit(item: EditorItem) {
    setError("");
    setEditing(item);
  }

  function patchSupplement(change: Partial<Supplement>) {
    setEditing(current => current?.kind === "supplement" ? { ...current, item: { ...current.item, ...change } } : current);
    setError("");
  }

  function patchReference(change: Partial<Reference>) {
    setEditing(current => current?.kind === "reference" ? { ...current, item: { ...current.item, ...change } } : current);
    setError("");
  }

  function save() {
    if (!editing || disabled) return;
    let next: Supplements;
    if (editing.kind === "supplement") {
      const { id, nutrient, reason, action, referenceIds } = editing.item;
      const item = { id, nutrient: nutrient.trim(), reason: reason?.trim() || undefined, action: action?.trim() || undefined, referenceIds };
      const entries = isNew ? [...value.entries, item] : value.entries.map(row => row.id === item.id ? item : row);
      next = { ...value, entries };
    } else {
      const item = editing.item;
      const references = isNew ? [...value.references, item] : value.references.map(row => row.id === item.id ? item : row);
      next = { ...value, references };
    }
    const parsed = otherSupplementsSchema.safeParse(next);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the supplement and its references.");
      return;
    }
    onChange(parsed.data);
    setEditing(null);
  }

  function remove() {
    if (!disabled && deleting) {
      const id = deleting.item.id;
      if (deleting.kind === "supplement") onChange({ ...value, entries: value.entries.filter(item => item.id !== id) });
      else if (!linkedReferenceIds.has(id)) onChange({ ...value, references: value.references.filter(item => item.id !== id) });
    }
    setDeleting(null);
  }

  function controls(entry: EditorItem) {
    const label = itemLabel(entry);
    const inUse = entry.kind === "reference" && linkedReferenceIds.has(entry.item.id);
    return <div className="flex shrink-0 justify-end gap-1">
      <Button type="button" variant="ghost" size="icon" aria-label={`Edit ${label}`} onClick={() => edit(entry)}><Pencil aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" size="icon" className="text-destructive" aria-label={`Delete ${label}`} disabled={inUse}
        title={inUse ? "Unlink this reference from its supplements before deleting it" : undefined} onClick={() => setDeleting(entry)}><Trash2 aria-hidden="true" /></Button>
    </div>;
  }

  return <section className="min-w-0 space-y-5" aria-label="Other supplements">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="font-medium">Other supplements</h3><p className="mt-1 text-sm text-muted-foreground">Test-guided guidance saved with this rule version.</p></div>
      {!disabled && <Button type="button" onClick={() => edit({ kind: "supplement", item: { id: newRuleId("supplement"), nutrient: "", referenceIds: [] } })}>
        <Plus aria-hidden="true" /> Add supplement
      </Button>}
    </div>
    {value.entries.length ? <div className="overflow-hidden rounded-lg border"><Table className="min-w-[40rem]" aria-label="Other supplements rules">
      <TableHeader><TableRow><TableHead scope="col" className="pl-3">Nutrient</TableHead><TableHead scope="col">Reason to check</TableHead><TableHead scope="col">Action</TableHead><TableHead scope="col">Ref</TableHead>{!disabled && <TableHead scope="col"><span className="sr-only">Actions</span></TableHead>}</TableRow></TableHeader>
      <TableBody>{value.entries.map(entry => <TableRow key={entry.id}>
        <th scope="row" className={cellStyle + " text-left font-medium"}>{entry.nutrient}</th>
        <TableCell className={cellStyle}>{entry.reason ?? "—"}</TableCell>
        <TableCell className={cellStyle}>{entry.action ?? "—"}</TableCell>
        <TableCell className={cellStyle}>{entry.referenceIds.map(id => referencesById.get(id)?.number ?? id).join(", ") || "—"}</TableCell>
        {!disabled && <TableCell className="align-top">{controls({ kind: "supplement", item: entry })}</TableCell>}
      </TableRow>)}</TableBody>
    </Table></div> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">No other supplements have been added.</p>}

    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="font-medium">Supplement references</h4>
        {!disabled && <Button type="button" variant="outline" onClick={() => edit({ kind: "reference", item: { id: newRuleId("supplement_reference"), number: "", text: "" } })}>
          <Plus aria-hidden="true" /> Add reference
        </Button>}
      </div>
      {value.references.length ? <ul className="divide-y rounded-lg border">{value.references.map(reference => <li key={reference.id} className="flex items-start gap-3 p-3 text-sm">
        <span className="shrink-0 rounded-md bg-muted px-2 py-1 font-medium">{reference.number}</span>
        <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{reference.text}</p>
        {!disabled && controls({ kind: "reference", item: reference })}
      </li>)}</ul> : <p className="text-sm text-muted-foreground">No supplement references have been added.</p>}
    </div>

    <Dialog open={editing !== null && !disabled} onOpenChange={open => { if (!open) setEditing(null); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{isNew ? "Add" : "Edit"} {editing?.kind ?? "supplement"}</DialogTitle>
          <DialogDescription className="sr-only">Update the supplement guidance or reference in this draft.</DialogDescription>
        </DialogHeader>
        {editing?.kind === "supplement" && <>
          <label className={fieldStyle}>Nutrient<Input autoFocus maxLength={180} value={editing.item.nutrient} onChange={event => patchSupplement({ nutrient: event.target.value })} /></label>
          <label className={fieldStyle}>Reason to check<Textarea rows={3} maxLength={2000} value={editing.item.reason ?? ""} onChange={event => patchSupplement({ reason: event.target.value })} /></label>
          <label className={fieldStyle}>Action<Textarea rows={3} maxLength={2000} value={editing.item.action ?? ""} onChange={event => patchSupplement({ action: event.target.value })} /></label>
          {value.references.length > 0 && <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">References</legend>
            {value.references.map(reference => <label key={reference.id} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={editing.item.referenceIds.includes(reference.id)}
                onChange={event => patchSupplement({ referenceIds: event.target.checked ? [...editing.item.referenceIds, reference.id] : editing.item.referenceIds.filter(id => id !== reference.id) })} />
              <span>{reference.number} · {reference.text}</span>
            </label>)}
          </fieldset>}
        </>}
        {editing?.kind === "reference" && <>
          <label className={fieldStyle}>Reference number<Input autoFocus maxLength={20} inputMode="numeric" value={editing.item.number} onChange={event => patchReference({ number: event.target.value })} /></label>
          <label className={fieldStyle}>Citation<Textarea rows={5} maxLength={2000} value={editing.item.text} onChange={event => patchReference({ text: event.target.value })} /></label>
        </>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="button" onClick={save}>{isNew ? `Add ${editing?.kind}` : "Apply changes"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={deleting !== null && !disabled} onOpenChange={open => { if (!open) setDeleting(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {deleting ? itemLabel(deleting) : "item"}?</AlertDialogTitle>
          <AlertDialogDescription>Save the draft to remove this item from the rule version.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={remove}>Delete</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}

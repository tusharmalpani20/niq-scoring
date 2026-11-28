import { useState } from "react";
import { Pencil, Plus, Search, Trash2 } from "lucide-react";
import { medicalGlossarySchema, type MedicalGlossaryEntry } from "@niq-scoring/contracts/final-assessment";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { newRuleId } from "./questionnaire-model";

type Props = {
  entries: MedicalGlossaryEntry[];
  disabled: boolean;
  onChange: (entries: MedicalGlossaryEntry[]) => void;
};

export function MedicalGlossaryEditor({ entries, disabled, onChange }: Props) {
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<MedicalGlossaryEntry | null>(null);
  const [deleting, setDeleting] = useState<MedicalGlossaryEntry | null>(null);
  const [error, setError] = useState("");
  const query = search.trim().toLowerCase();
  const visibleEntries = entries.filter(({ term, definition }) =>
    term.toLowerCase().includes(query) || definition.toLowerCase().includes(query),
  ).sort((a, b) => a.term.localeCompare(b.term));
  const isNew = editing !== null && !entries.some(entry => entry.id === editing.id);

  function openEditor(entry: MedicalGlossaryEntry) {
    setError("");
    setEditing(entry);
  }

  function saveEntry() {
    if (!editing || disabled) return;
    const next = isNew ? [...entries, editing] : entries.map(entry => entry.id === editing.id ? editing : entry);
    const result = medicalGlossarySchema.safeParse(next);
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Check the term and definition.");
      return;
    }
    onChange(result.data);
    if (isNew) setSearch("");
    setEditing(null);
  }

  function deleteEntry() {
    if (!disabled && deleting) onChange(entries.filter(entry => entry.id !== deleting.id));
    setDeleting(null);
  }

  return <section className="min-w-0 space-y-4 rounded-2xl bg-card p-4 shadow-sm sm:p-6" aria-label="Medical glossary">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-medium">Medical glossary</h2>
        <p className="mt-1 text-sm text-muted-foreground">{entries.length} {entries.length === 1 ? "term" : "terms"}</p>
      </div>
      {!disabled && <Button type="button" onClick={() => openEditor({ id: newRuleId("term"), term: "", definition: "" })}>
        <Plus aria-hidden="true" /> Add term
      </Button>}
    </div>
    <div className="relative max-w-sm">
      <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" aria-hidden="true" />
      <Input className="pl-9" aria-label="Search medical glossary" placeholder="Search terms or definitions…"
        value={search} onChange={event => setSearch(event.target.value)} />
    </div>
    {visibleEntries.length ? <ul className="divide-y overflow-hidden rounded-lg border">
      {visibleEntries.map(entry => <li key={entry.id} className="flex items-start gap-3 p-3">
        <div className="min-w-0 flex-1 space-y-1 text-sm">
          <h3 className="break-words font-medium">{entry.term}</h3>
          <p className="break-words whitespace-pre-wrap text-muted-foreground">{entry.definition}</p>
        </div>
        {!disabled && <div className="flex shrink-0 gap-1">
          <Button type="button" variant="ghost" size="icon" aria-label={`Edit ${entry.term}`} title="Edit term"
            onClick={() => openEditor(entry)}><Pencil aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${entry.term}`} title="Delete term"
            onClick={() => setDeleting(entry)}><Trash2 aria-hidden="true" /></Button>
        </div>}
      </li>)}
    </ul> : <p className="rounded-lg border p-4 text-sm text-muted-foreground">
      {query ? "No terms match your search." : "No medical terms have been added."}
    </p>}

    <Dialog open={editing !== null && !disabled} onOpenChange={open => { if (!open) setEditing(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isNew ? "Add medical term" : "Edit medical term"}</DialogTitle>
          <DialogDescription className="sr-only">Update the term and definition in this rule version.</DialogDescription>
        </DialogHeader>
        <label className="grid gap-2 text-sm font-medium">Term
          <Input autoFocus maxLength={200} value={editing?.term ?? ""}
            onChange={event => { setEditing(current => current && { ...current, term: event.target.value }); setError(""); }} />
        </label>
        <label className="grid gap-2 text-sm font-medium">Definition
          <Textarea rows={5} maxLength={4000} value={editing?.definition ?? ""}
            onChange={event => { setEditing(current => current && { ...current, definition: event.target.value }); setError(""); }} />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="button" disabled={!editing?.term.trim() || !editing.definition.trim()} onClick={saveEntry}>
            {isNew ? "Add term" : "Apply changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={deleting !== null && !disabled} onOpenChange={open => { if (!open) setDeleting(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {deleting?.term}?</AlertDialogTitle>
          <AlertDialogDescription>Save the draft to remove this definition from the rule version.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={deleteEntry}>Delete term</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}

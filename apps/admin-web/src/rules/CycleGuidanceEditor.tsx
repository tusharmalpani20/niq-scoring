import { useState, type ReactNode } from "react";
import { cycleGuidanceSchema, type CycleGuidance } from "@niq-scoring/contracts/care-plan-guidance";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { NativeSelect } from "../components/ui/native-select";
import { Textarea } from "../components/ui/textarea";

type Guide = CycleGuidance["guides"][number];
type ClassSection = Guide["sections"][number];
type Edit = { kind: "phase-map"; overview: string; phases: Guide["phases"] }
  | { kind: "class-guidance"; section: ClassSection };
type Props = { value: CycleGuidance | undefined; disabled: boolean; onChange: (value: CycleGuidance) => void };

const titleText = (title: string) => title.trim().replace(/^\d+\.\s*/, "");
const daysText = (start: number, end: number) => start === end ? `Day ${start}` : `Days ${start}–${end}`;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 space-y-1.5 text-sm">
    <span className="block font-medium">{label}</span>{children}
  </label>;
}

export function CycleGuidanceEditor({ value, disabled, onChange }: Props) {
  const [days, setDays] = useState<Guide["days"] | null>(null);
  const [sectionId, setSectionId] = useState("");
  const [editing, setEditing] = useState<Edit | null>(null);
  const [error, setError] = useState("");
  const guide = value?.guides.find(item => item.days === days) ?? value?.guides[0];
  if (!value || !guide) return <p className="rounded-lg border p-4 text-sm text-muted-foreground">This version has no saved cycle-day guidance.</p>;

  const section = guide.sections.find(item => item.id === sectionId) ?? guide.sections[0]!;
  const begin = (edit: Edit) => { setEditing(edit); setError(""); };
  const save = () => {
    if (!editing || disabled) return;
    const updated = editing.kind === "phase-map" ? { ...guide, overview: editing.overview, phases: editing.phases }
      : { ...guide, sections: guide.sections.map(item => item.id === editing.section.id ? editing.section : item) };
    const result = cycleGuidanceSchema.safeParse({ ...value, guides: value.guides.map(item => item.days === guide.days ? updated : item) });
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Check the guidance fields.");
      return;
    }
    onChange(result.data);
    setEditing(null);
  };

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-medium">Cycle-day guidance</h3>
      <div role="group" aria-label="Cycle length" className="flex flex-wrap gap-2">
        {value.guides.map(item => <Button key={item.days} type="button" variant={guide.days === item.days ? "default" : "outline"}
          aria-pressed={guide.days === item.days} onClick={() => { setDays(item.days); setSectionId(""); }}>{item.days} days</Button>)}
      </div>
    </div>

    <section aria-label={`${guide.days}-day phase map`} className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">Phase map</h4>
        {!disabled && <Button type="button" variant="outline" size="sm" onClick={() => begin({ kind: "phase-map", overview: guide.overview, phases: guide.phases })}>Edit phase map</Button>}
      </div>
      <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {guide.phases.map(({ label, startDay, endDay }) => <div key={label} className="rounded-md bg-primary/5 px-3 py-2">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="font-medium">{daysText(startDay, endDay)}</dd>
        </div>)}
      </dl>
      <p className="whitespace-pre-wrap text-sm text-muted-foreground">{guide.overview}</p>
    </section>

    <section aria-label="Class guidance" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Field label="Drug class or group"><NativeSelect value={section.id} onChange={event => setSectionId(event.target.value)}>
          {guide.sections.map(item => <option key={item.id} value={item.id}>{titleText(item.title)}</option>)}
        </NativeSelect></Field>
        {!disabled && <Button type="button" variant="outline" size="sm" onClick={() => begin({ kind: "class-guidance", section })}>Edit class guidance</Button>}
      </div>
      {section.note && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{section.note}</p>}
      <dl className="divide-y rounded-lg border">
        {section.panels.map(({ heading, guidance }, index) => <div key={index} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <dt className="whitespace-pre-wrap break-words text-sm font-medium">{heading}</dt>
          <dd className="whitespace-pre-wrap break-words text-sm">{guidance}</dd>
        </div>)}
      </dl>
    </section>

    {value.references.length > 0 && <details className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Cycle guide references</summary>
      <ul className="mt-2 space-y-2 text-muted-foreground">{value.references.map(({ id, text }) => <li key={id} className="whitespace-pre-wrap"><span className="font-medium text-foreground">[{id}]</span> {text}</li>)}</ul>
    </details>}

    <Dialog open={editing !== null} onOpenChange={open => { if (!open) setEditing(null); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing?.kind === "phase-map" ? "Edit phase map" : "Edit class guidance"}</DialogTitle>
          <DialogDescription>{guide.days}-day cycle{editing?.kind === "class-guidance" ? ` · ${titleText(section.title)}` : ""}</DialogDescription>
        </DialogHeader>
        {editing?.kind === "phase-map" && <div className="space-y-3">
          <Field label="Cycle overview"><Textarea rows={4} maxLength={12000} value={editing.overview} onChange={event => setEditing({ ...editing, overview: event.target.value })} /></Field>
          {editing.phases.map(({ label, startDay, endDay }) => <fieldset key={label} className="grid grid-cols-2 gap-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{label}</legend>
            {([["startDay", startDay, "Start day"], ["endDay", endDay, "End day"]] as const).map(([key, day, field]) =>
              <Field key={key} label={field}><Input type="number" min={1} max={guide.days} step={1} value={day || ""} onChange={event => {
                const nextDay = Number(event.target.value);
                setEditing({ ...editing, phases: editing.phases.map(phase => phase.label === label ? { ...phase, [key]: nextDay } : phase) });
              }} /></Field>)}
          </fieldset>)}
        </div>}
        {editing?.kind === "class-guidance" && <div className="space-y-3">
          <Field label="Class or group name"><Input maxLength={300} value={editing.section.title} onChange={event => setEditing({ ...editing, section: { ...editing.section, title: event.target.value } })} /></Field>
          <Field label="Class timing note"><Textarea rows={2} maxLength={12000} value={editing.section.note ?? ""} onChange={event => setEditing({ ...editing, section: { ...editing.section, note: event.target.value } })} /></Field>
          {editing.section.panels.map((panel, index) => <fieldset key={index} className="space-y-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{section.panels[index]?.heading.split("\n")[0]}</legend>
            {([["heading", "Phase and timing", 2, 300], ["guidance", "Guidance", 4, 12000]] as const).map(([key, label, rows, maxLength]) =>
              <Field key={key} label={label}><Textarea rows={rows} maxLength={maxLength} value={panel[key]} onChange={event => {
                const text = event.target.value;
                setEditing({ ...editing, section: { ...editing.section, panels: editing.section.panels.map((item, i) => i === index ? { ...item, [key]: text } : item) } });
              }} /></Field>)}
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

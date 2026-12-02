import { AI_CAPABILITIES, AI_CAPABILITY_LABELS } from "@krama/shared";

/** Fields of a Krama memory instruction: the text and the tasks it applies to (none ticked = all tasks). */
export function MemoryFields({ text = "", capabilities = [] }: { text?: string; capabilities?: string[] }) {
  return (
    <>
      <label className="f">Instruction<textarea name="text" className="input" rows={3} required minLength={5} maxLength={4000} defaultValue={text} placeholder="For example: Include positive, negative and edge-case scenarios in all test cases." /></label>
      <fieldset className="row small" style={{ gap: 10, border: 0, padding: 0, margin: 0, flexWrap: "wrap" }}>
        <legend className="tiny muted" style={{ marginBottom: 4 }}>Applies to (none ticked = every AI step)</legend>
        {AI_CAPABILITIES.map((c) => (
          <label key={c} className="row" style={{ gap: 4 }}><input type="checkbox" name="capabilities" value={c} defaultChecked={capabilities.includes(c)} /> {AI_CAPABILITY_LABELS[c].split(" (")[0]}</label>
        ))}
      </fieldset>
    </>
  );
}

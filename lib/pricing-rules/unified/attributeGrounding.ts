/**
 * The AI reads "a 3 HP motor" as attribute "Motor"; the product's attribute is "Motor Power". Before the Attribute Pricing
 * card's own (strict) validation runs, a condition's attribute name is replaced by the product's real attribute ONLY when
 * that is unambiguous from the org's data:
 *   - no attribute of the product has that exact name/label, and
 *   - exactly ONE attribute's name or label contains every word the AI used, and that attribute has the condition's value.
 * A value is grounded the same way: "Dual Boiler" → the attribute Boiler Type's value "Dual", only when the AI's extra words
 * all come from the attribute's own name and exactly one value fits.
 * Anything else is left as typed, so the card's validation still reports it (no guessing). Each replacement is returned as a
 * note so the preview shows it before anything is created.
 */
export interface GroundingAttribute { name: string; label: string; values: string[] }
export interface GroundingCondition { attribute: string; value: string }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s: string) => norm(s).split(" ").filter(Boolean);

export function groundAttributeConditions<C extends GroundingCondition>(conditions: C[], attributes: GroundingAttribute[]): { conditions: C[]; notes: string[] } {
  const notes: string[] = [];
  const out = conditions.map(c0 => {
    const c = groundValue(c0, attributes, notes);
    const n = norm(c.attribute);
    if (!n || attributes.some(a => norm(a.name) === n || norm(a.label) === n)) return c;
    const want = words(c.attribute);
    const hits = attributes.filter(a => {
      const have = new Set([...words(a.name), ...words(a.label)]);
      return want.every(w => have.has(w)) && valueOf(c.value, a) !== null;
    });
    if (hits.length !== 1) return c;
    const attr = hits[0].label || hits[0].name;
    notes.push(`"${c.attribute}" read as the product's attribute ${attr} (the only attribute with that name that has the value ${c.value}).`);
    const real = valueOf(c.value, hits[0])!;
    if (norm(real) !== norm(c.value)) notes.push(`"${c.value}" read as ${real}.`);
    return { ...c, attribute: hits[0].name, value: real };
  });
  return { conditions: out, notes };
}

/** The attribute's real value for what the AI wrote: exact, or the one value whose words plus words of the attribute's name make up the AI's text. */
function valueOf(written: string, a: GroundingAttribute): string | null {
  const exact = a.values.find(v => norm(v) === norm(written));
  if (exact) return exact;
  const said = words(written);
  const nameWords = new Set([...words(a.name), ...words(a.label)]);
  const fits = a.values.filter(v => {
    const vw = words(v);
    return vw.length > 0 && vw.every(w => said.includes(w)) && said.every(w => vw.includes(w) || nameWords.has(w));
  });
  return fits.length === 1 ? fits[0] : null;
}

/** When the attribute name already matches exactly, only the value may need grounding. */
function groundValue<C extends GroundingCondition>(c: C, attributes: GroundingAttribute[], notes: string[]): C {
  const a = attributes.find(x => norm(x.name) === norm(c.attribute) || norm(x.label) === norm(c.attribute));
  if (!a || a.values.some(v => norm(v) === norm(c.value))) return c;
  const real = valueOf(c.value, a);
  if (!real) return c;
  notes.push(`"${c.value}" read as ${a.label || a.name}'s value ${real}.`);
  return { ...c, value: real };
}

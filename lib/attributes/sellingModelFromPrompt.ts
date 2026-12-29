/**
 * Strict selling model for prompt-created products (Attribute Studio, attribute import).
 *
 * The product gets ONLY the selling model the prompt names. If the prompt names none, the result is "" (empty) and
 * nothing is created: no default "One Time", no extra selling model option, no ₹0 price book entry. This matters most
 * when attributes are added to a product that already exists — its own selling models and prices are left alone.
 *
 * The AI's answer is used only when the prompt itself says how the product is sold (it never invents one).
 */

type ModelType = "onetime" | "evergreen" | "termbased";
type Frequency = "Monthly" | "Quarterly" | "Semi-Annual" | "Yearly";

const clean = (s: string) => ` ${(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/** The selling-model type the text states, or null. Only explicit selling wording counts (not "long-term warranty"). */
export function statedModelType(text: string): ModelType | null {
  const s = clean(text);
  if (/ one ?time | onetime | perpetual | outright purchase /.test(s)) return "onetime";
  if (/ evergreen | subscription | recurring | auto ?renew/.test(s)) return "evergreen";
  if (/ term ?based | termed | term defined | fixed term | term contract | lease | contract term /.test(s)) return "termbased";
  return null;
}

/** The billing frequency the text states, or null. */
export function statedFrequency(text: string): Frequency | null {
  const s = clean(text);
  if (/ semi ?annual| bi ?annual| half ?year| every 6 months /.test(s)) return "Semi-Annual";
  if (/ quarter/.test(s)) return "Quarterly";
  if (/ month/.test(s) && !/ \d+ months? (warranty|guarantee)/.test(s)) return "Monthly";
  if (/ year| annual| annually /.test(s)) return "Yearly";
  return null;
}

function nameFor(type: ModelType, frequency: Frequency | null): string {
  if (type === "onetime") return "One Time";
  return `${type === "evergreen" ? "Evergreen" : "Term Based"} - ${frequency ?? "Monthly"}`;
}

/**
 * The one selling model to create, or "" when the prompt doesn't state one.
 * The prompt decides the type; the frequency comes from the prompt, else from the AI's answer, else Monthly.
 */
export function resolvePromptSellingModel(prompt: string, aiValue?: string | null): string {
  const type = statedModelType(prompt);
  if (!type) return "";
  if (type === "onetime") return "One Time";
  const ai = aiValue ?? "";
  const aiFrequency = statedModelType(ai) === type ? statedFrequency(ai) : null;
  return nameFor(type, statedFrequency(prompt) ?? aiFrequency);
}

/** SellingModelType for a selling model name ("" when none). */
export function sellingModelTypeOf(name: string): "OneTime" | "Evergreen" | "TermDefined" | "" {
  if (!name) return "";
  if (name.startsWith("Evergreen")) return "Evergreen";
  if (name.startsWith("Term")) return "TermDefined";
  return "OneTime";
}

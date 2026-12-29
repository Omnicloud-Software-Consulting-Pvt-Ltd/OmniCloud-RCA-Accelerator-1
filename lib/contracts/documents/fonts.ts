/**
 * Fonts and text styles offered in the Template Studio, with what each becomes in every output:
 *  - HTML preview: the CSS font stack;
 *  - PDF: the closest of the three fonts the PDF engine has built in (Helvetica, Times, Courier — no font files embedded);
 *  - DOCX: the real font name (Word substitutes if the reader doesn't have it).
 */
export type PdfBaseFont = "Helvetica" | "Times-Roman" | "Courier";
export type FontStyleChoice = "normal" | "bold" | "italic" | "bold-italic";

export interface FontOption { label: string; css: string; pdf: PdfBaseFont; docx: string }

export const FONT_OPTIONS: FontOption[] = [
  { label: "Helvetica / Arial (sans-serif)", css: "Helvetica, Arial, sans-serif", pdf: "Helvetica", docx: "Arial" },
  { label: "Calibri (sans-serif)", css: "Calibri, Carlito, Arial, sans-serif", pdf: "Helvetica", docx: "Calibri" },
  { label: "Verdana (sans-serif)", css: "Verdana, Geneva, sans-serif", pdf: "Helvetica", docx: "Verdana" },
  { label: "Segoe UI (sans-serif)", css: "'Segoe UI', Roboto, Arial, sans-serif", pdf: "Helvetica", docx: "Segoe UI" },
  { label: "Times New Roman (serif)", css: "'Times New Roman', Times, serif", pdf: "Times-Roman", docx: "Times New Roman" },
  { label: "Georgia (serif)", css: "Georgia, 'Times New Roman', serif", pdf: "Times-Roman", docx: "Georgia" },
  { label: "Garamond (serif)", css: "Garamond, 'EB Garamond', 'Times New Roman', serif", pdf: "Times-Roman", docx: "Garamond" },
  { label: "Cambria (serif)", css: "Cambria, Georgia, serif", pdf: "Times-Roman", docx: "Cambria" },
  { label: "Courier New (monospace)", css: "'Courier New', Courier, monospace", pdf: "Courier", docx: "Courier New" },
];

export const FONT_STYLE_OPTIONS: { value: FontStyleChoice; label: string }[] = [
  { value: "normal", label: "Regular" },
  { value: "bold", label: "Bold" },
  { value: "italic", label: "Italic" },
  { value: "bold-italic", label: "Bold Italic" },
];

/** The option for a stored CSS font stack (stored values may predate this list, so match by the first family name). */
export function fontOptionFor(css: string | null | undefined): FontOption {
  const v = (css ?? "").toLowerCase();
  const exact = FONT_OPTIONS.find(o => o.css.toLowerCase() === v);
  if (exact) return exact;
  const first = v.split(",")[0]?.replace(/["']/g, "").trim();
  const byName = FONT_OPTIONS.find(o => o.css.toLowerCase().split(",").some(f => f.replace(/["']/g, "").trim() === first));
  if (byName) return byName;
  if (/courier|mono/.test(v)) return FONT_OPTIONS.find(o => o.pdf === "Courier")!;
  if (/times|georgia|garamond|cambria|serif/.test(v.replace(/sans-serif/g, ""))) return FONT_OPTIONS.find(o => o.pdf === "Times-Roman")!;
  return FONT_OPTIONS[0];
}

export function styleFlags(style: FontStyleChoice | undefined, fallbackBold: boolean): { bold: boolean; italic: boolean } {
  if (!style) return { bold: fallbackBold, italic: false };
  return { bold: style === "bold" || style === "bold-italic", italic: style === "italic" || style === "bold-italic" };
}

export function cssFontStyle(style: FontStyleChoice | undefined, fallbackBold: boolean): string {
  const f = styleFlags(style, fallbackBold);
  return `font-weight: ${f.bold ? 700 : 400}; font-style: ${f.italic ? "italic" : "normal"};`;
}

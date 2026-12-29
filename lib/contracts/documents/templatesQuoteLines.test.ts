/**
 * Built-in contract templates: a short brief + Parties / Agreement Details / Quote Line Items / Signatures tables that render
 * the same in the HTML preview, PDF and DOCX, with the chosen fonts and spacing.
 * Run: `npx tsx --test lib/contracts/documents/templatesQuoteLines.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_TEMPLATES } from "./builtinTemplates";
import { buildMergeFieldValues, substituteMergeFields, extractMergeTokens } from "./mergeFields";
import { findUnrecognizedTags, parseHtmlToPdfBlocks } from "./pdfTagConverter";
import { SAMPLE_QUOTE, quoteLineItemsTableHtml, productsSummary, countLines } from "./quoteTable";
import { DEFAULT_BRANDING, renderBrandedHtml } from "./render";
import { fontOptionFor } from "./fonts";

const values = buildMergeFieldValues({
  accountName: "Acme Corp", contractNumber: "00000100", startDate: "2026-12-01", endDate: "2027-11-30", contractTerm: 12, status: "Draft",
  companySignedDate: null, customerSignedDate: null, description: "Enterprise rollout.", companyName: "OmniCloud Consulting", authorizedSigner: "Jane Doe",
  quote: SAMPLE_QUOTE, customerAddress: "100 Market St, San Francisco", companyAddress: "1 Innovation Way, Bengaluru",
});
const text = (b: ReturnType<typeof parseHtmlToPdfBlocks>[number]) => (b.kind === "table" ? b.rows.map(r => r.cells.map(c => c.flat().map(x => x.text).join("")).join(" | ")).join("\n") : "");

test("templates are concise: a short brief, then Parties, Agreement Details, Quote Line Items and Signatures", () => {
  assert.equal(BUILTIN_TEMPLATES.length, 10);
  const known = new Set(Object.keys(values));
  for (const t of BUILTIN_TEMPLATES) {
    for (const tok of extractMergeTokens(t.bodyHtml)) assert.ok(known.has(tok), `${t.key}: unknown token {{${tok}}}`);
    const brief = t.bodyHtml.match(/<h2>About this Agreement<\/h2><p>([\s\S]*?)<\/p>/)?.[1] ?? "";
    const sentences = brief.split(/(?<=\.)\s+/).filter(Boolean).length;
    assert.ok(sentences >= 3 && sentences <= 6, `${t.key}: brief has ${sentences} sentences`);
    for (const section of ["Parties", "Agreement Details", "Quote Line Items", "Signatures"]) assert.match(t.bodyHtml, new RegExp(`<h2>${section}</h2>`), `${t.key}: ${section}`);
    assert.equal((t.bodyHtml.match(/<h2>/g) ?? []).length, 5, `${t.key}: only the brief + 4 table sections`);
  }
});

test("merged templates render as real tables in every output: parties in separate columns, details, line items with discounts", () => {
  for (const t of BUILTIN_TEMPLATES) {
    const merged = substituteMergeFields(t.bodyHtml, values);
    assert.deepEqual(findUnrecognizedTags(merged), [], `${t.key} has unsupported tags`);
    assert.doesNotMatch(merged, /\{\{\w+\}\}/, `${t.key} left a token unmerged`);
    const tables = parseHtmlToPdfBlocks(merged).filter(b => b.kind === "table");
    assert.equal(tables.length, 4, `${t.key}: parties, details, line items, signatures`);
    const [partyT, detailT, linesT] = tables;
    assert.ok(partyT.kind === "table" && partyT.rows[1].cells.length === 4, `${t.key}: Party A row has 4 separate cells`);
    assert.match(text(partyT), /Party A \| OmniCloud Consulting \| 1 Innovation Way, Bengaluru \|/);
    assert.match(text(detailT), /Start Date \| 2026-12-01\nEnd Date \| 2027-11-30/);
    assert.ok(partyT.kind === "table" && partyT.widths && partyT.widths[2] > partyT.widths[0], "address column is wider than the party column");
    assert.ok(linesT.kind === "table" && linesT.rows[1].align?.[7] === "right" && linesT.rows[1].align?.[1] === "left", "amounts right-aligned, names left");
    // header + 4 lines (product, bundle, 2 components) + total before discount + total discount + subtotal + tax + total
    assert.equal(linesT.kind === "table" && linesT.rows.length, 10, `${t.key}: line-item rows`);
  }
});

test("line-item table shows amounts with and without discount; bundle components numbered and Included", () => {
  const html = quoteLineItemsTableHtml(SAMPLE_QUOTE);
  assert.match(html, /<td>1<\/td><td><strong>Enterprise Platform License<\/strong><\/td><td class="num">50<\/td><td class="num">\$320\.00<\/td><td class="num">\$16,000\.00<\/td><td class="num">6\.25% \(−\$1,000\.00\)<\/td><td class="num">\$300\.00<\/td><td class="num">\$15,000\.00<\/td>/);
  assert.match(html, /<td>2\.1<\/td><td>↳ Premium Support \(24x7\)<\/td><td class="num">1<\/td><td class="num">Included<\/td>/);
  assert.match(html, /Total Before Discount<\/td>.*\$28,000\.00/);
  assert.match(html, /Total Discount<\/td>.*−\$1,600\.00/);
  assert.match(html, /Total Contract Value<\/strong><\/td>(<td><\/td>){5}<td class="num"><strong>\$28,776\.00/);
  assert.equal(countLines(SAMPLE_QUOTE.lines), 4);
  assert.match(productsSummary(SAMPLE_QUOTE.lines), /^Enterprise Platform License \(50\), Customer Success Bundle \(1: /);
  assert.match(quoteLineItemsTableHtml({ ...SAMPLE_QUOTE, currency: "INR", grandTotal: 5549 }), /₹5,549\.00/);
});

test("no linked quote: a clear note instead of a table", () => {
  const none = buildMergeFieldValues({ accountName: "Acme", contractNumber: "1", startDate: null, endDate: null, contractTerm: null, status: null, companySignedDate: null, customerSignedDate: null, description: null });
  assert.match(none.QuoteLineItems, /Link a quote to this contract/);
  assert.equal(none.QuoteLineItemCount, "0");
});

test("{{QuoteLineItems}} inserted inside a paragraph by the editor still becomes a top-level table", () => {
  const merged = substituteMergeFields("<p>Intro</p><p>{{QuoteLineItems}}</p><p>After</p>", values);
  assert.doesNotMatch(merged, /<p><table>/);
  assert.equal(parseHtmlToPdfBlocks(merged).filter(b => b.kind === "table").length, 1);
});

test("preview applies the chosen heading/paragraph fonts, styles, spacing and table cell padding", () => {
  const html = renderBrandedHtml("<h2>Parties</h2><p>x</p><table><tr><th>A</th></tr></table>", {
    ...DEFAULT_BRANDING, headingFont: "Georgia, 'Times New Roman', serif", headingFontStyle: "bold-italic", paragraphFont: "'Courier New', Courier, monospace",
    paragraphSpacing: 12, sectionSpacing: 30, tableCellPadding: 10,
  }, values);
  assert.match(html, /\.ocdoc h1, \.ocdoc h2, \.ocdoc h3 \{ font-family: Georgia, 'Times New Roman', serif; font-weight: 700; font-style: italic;/);
  assert.match(html, /\.ocdoc p \{ margin: 0 0 12px; \}/);
  assert.match(html, /\.ocdoc h2 \{ font-size: 1\.2em; margin: 30px 0 12px;/);
  assert.match(html, /padding: 10px 16px;/);
  assert.match(html, /class="ocdoc" style="font-family: 'Courier New', Courier, monospace;/, "no double quotes inside the style attribute");
  assert.equal(fontOptionFor("Georgia, 'Times New Roman', serif").pdf, "Times-Roman");
  assert.equal(fontOptionFor("\"Courier New\", Courier, monospace").docx, "Courier New");
  assert.equal(fontOptionFor("Helvetica, Arial, sans-serif").pdf, "Helvetica");
});

test("PDF output replaces symbols the built-in PDF fonts can't print (₹, ↳)", async () => {
  const { pdfSafeText } = await import("./pdf");
  assert.equal(pdfSafeText("<td>↳ Hub Licence</td><td>₹5,549.00</td>"), "<td>- Hub Licence</td><td>INR 5,549.00</td>");
});

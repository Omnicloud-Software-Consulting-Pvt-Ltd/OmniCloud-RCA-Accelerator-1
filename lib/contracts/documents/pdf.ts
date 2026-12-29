import React from "react";
import { Document, Page, Text, View, Image, StyleSheet, renderToBuffer } from "@react-pdf/renderer";
import type { BrandingConfig, MergeFieldValues } from "@/lib/contracts/types";
import { substituteMergeFields } from "@/lib/contracts/documents/mergeFields";
import { parseHtmlToPdfBlocks, type PdfBlock, type PdfTextRun } from "@/lib/contracts/documents/pdfTagConverter";
import { companyDetailLines, renderFooterElements } from "@/lib/contracts/documents/render";
import { fontOptionFor, styleFlags } from "@/lib/contracts/documents/fonts";

/**
 * PDF generation via @react-pdf/renderer (§4.3) — NOT an HTML renderer.
 * Consumes only the block set lib/contracts/documents/pdfTagConverter.ts
 * extracts (headings/paragraphs/lists/tables/images/page breaks); applies
 * the SAME BrandingConfig the HTML preview uses (render.ts) so the two can
 * never drift. Plain React.createElement (not JSX) so this stays a .ts file,
 * matching the rest of lib/'s convention.
 */

const PAGE_SIZE_MAP: Record<BrandingConfig["pageSize"], "A4" | "LETTER" | "LEGAL"> = { A4: "A4", Letter: "LETTER", Legal: "LEGAL" };

function styles(branding: BrandingConfig) {
  const m = branding.pageMargins;
  // Heading / paragraph fonts map to the closest built-in PDF font; the chosen style sets weight and slant.
  const hf = fontOptionFor(branding.headingFont || branding.fontFamily).pdf;
  const pf = fontOptionFor(branding.paragraphFont || branding.fontFamily).pdf;
  const hs = styleFlags(branding.headingFontStyle, true);
  const ps = styleFlags(branding.paragraphFontStyle, false);
  const heading = { fontFamily: hf, fontWeight: hs.bold ? 700 : 400, fontStyle: hs.italic ? "italic" : "normal", color: branding.primaryColor } as const;
  const pSp = branding.paragraphSpacing ?? 8;
  const secSp = branding.sectionSpacing ?? 18;
  const pad = branding.tableCellPadding ?? 7;
  return StyleSheet.create({
    page: { paddingTop: m.top, paddingRight: m.right, paddingBottom: m.bottom, paddingLeft: m.left, fontSize: branding.fontSize, lineHeight: branding.lineHeight, color: branding.textColor, backgroundColor: branding.pageBackground, fontFamily: pf, fontWeight: ps.bold ? 700 : 400, fontStyle: ps.italic ? "italic" : "normal" },
    h1: { ...heading, fontSize: branding.fontSize + 9, marginBottom: pSp + 2 },
    h2: { ...heading, fontSize: branding.fontSize + 3, marginTop: secSp, marginBottom: pSp, paddingBottom: 3, borderBottomWidth: 0.75, borderBottomColor: "#e3e7ee" },
    h3: { ...heading, fontSize: branding.fontSize + 1, marginTop: Math.round(secSp * 0.7), marginBottom: Math.round(pSp * 0.75) },
    p: { marginBottom: pSp },
    listItem: { flexDirection: "row", marginBottom: 4 },
    bullet: { width: 14 },
    table: { marginTop: 2, marginBottom: pSp + 6, borderWidth: 0.75, borderColor: "#c9d0db" },
    tableRow: { flexDirection: "row" },
    tableCell: { paddingVertical: pad * 0.7, paddingHorizontal: pad, borderWidth: 0.5, borderColor: "#c9d0db", fontSize: branding.fontSize - 1, fontWeight: 400, fontStyle: "normal" },
    tableHeaderCell: { paddingVertical: pad * 0.7, paddingHorizontal: pad, borderWidth: 0.5, borderColor: "#c9d0db", fontSize: branding.fontSize - 1, fontFamily: hf, fontWeight: 700, fontStyle: "normal", backgroundColor: "#eef1f5" },
    image: { marginBottom: 10, maxWidth: "100%" },
    headerBar: { borderBottomWidth: 2, marginBottom: 16, paddingBottom: 10, flexDirection: "row", alignItems: "center" },
    headerText: { fontSize: 14, fontWeight: 700 },
    footer: { position: "absolute", bottom: 30, left: m.left, right: m.right, fontSize: 9, color: "#666", borderTopWidth: 1, borderTopColor: "#ddd", paddingTop: 8, flexDirection: "row", flexWrap: "wrap", gap: 10 },
  });
}

function runStyle(run: PdfTextRun) {
  if (run.bold && run.italic) return { fontWeight: 700 as const, fontStyle: "italic" as const };
  if (run.bold) return { fontWeight: 700 as const };
  if (run.italic) return { fontStyle: "italic" as const };
  return undefined;
}

/** Each run becomes its own nested <Text> so bold/italic apply per-run within one visual line — react-pdf composes nested Text elements' styles independently. */
function runsText(lines: PdfTextRun[][], key: string) {
  const children: React.ReactNode[] = [];
  lines.forEach((line, li) => {
    line.forEach((run, ri) => {
      children.push(React.createElement(Text, { key: `${key}-${li}-${ri}`, style: runStyle(run) }, run.text));
    });
    if (li < lines.length - 1) children.push(React.createElement(Text, { key: `${key}-${li}-br` }, "\n"));
  });
  return children;
}

function renderBlock(block: PdfBlock, index: number, s: ReturnType<typeof styles>): React.ReactNode {
  const key = `block-${index}`;
  switch (block.kind) {
    case "heading":
      return React.createElement(Text, { key, style: block.level === 1 ? s.h1 : block.level === 2 ? s.h2 : s.h3 }, runsText(block.lines, key));
    case "paragraph":
      return React.createElement(Text, { key, style: s.p }, runsText(block.lines, key));
    case "list":
      return React.createElement(
        View, { key, style: { marginBottom: 8 } },
        block.items.map((item, i) => React.createElement(
          View, { key: `${key}-item-${i}`, style: s.listItem },
          React.createElement(Text, { style: s.bullet }, block.ordered ? `${i + 1}.` : "•"),
          React.createElement(Text, { style: { flex: 1 } }, runsText(item, `${key}-${i}`)),
        )),
      );
    case "table":
      return React.createElement(
        View, { key, style: s.table },
        block.rows.map((row, ri) => React.createElement(
          View, { key: `${key}-row-${ri}`, style: s.tableRow, wrap: false },
          row.cells.map((cell, ci) => React.createElement(
            Text, {
              key: `${key}-cell-${ri}-${ci}`,
              // Relative column widths (data-w) so long names get room; amounts right-aligned (class="num").
              style: [row.header ? s.tableHeaderCell : s.tableCell, { flex: block.widths?.[ci] ?? 1, textAlign: row.align?.[ci] === "right" ? "right" : "left" }],
            }, runsText(cell, `${key}-${ri}-${ci}`),
          )),
        )),
      );
    case "image":
      return React.createElement(Image, { key, src: block.src, style: s.image });
    case "pagebreak":
      return React.createElement(View, { key, break: true });
    default:
      return null;
  }
}

/**
 * The PDF uses the built-in Helvetica/Times/Courier fonts, which only cover the Windows-1252 character set: ₹, ↳ and other
 * symbols would print as blanks or garbage. Replace them with readable equivalents (PDF only — HTML and DOCX keep them).
 */
export function pdfSafeText(html: string): string {
  return html
    .replace(/₹\s?/g, "INR ")
    .replace(/↳\s?/g, "- ")
    .replace(/[≥]/g, ">=").replace(/[≤]/g, "<=")
    .replace(/[←-⇿]/g, "->")
    .replace(/[ ]/g, " ");
}

export async function renderContractPdf(bodyHtml: string, branding: BrandingConfig, values: MergeFieldValues): Promise<Buffer> {
  const merged = pdfSafeText(substituteMergeFields(bodyHtml, values));
  const blocks = parseHtmlToPdfBlocks(merged);
  const s = styles(branding);
  const footerLabels = renderFooterElements(branding);

  const headerChildren: React.ReactNode[] = [];
  if (branding.logoUrl) headerChildren.push(React.createElement(Image, { key: "logo", src: branding.logoUrl, style: { width: branding.logoWidth, height: branding.logoMaintainAspectRatio ? undefined : branding.logoHeight, marginRight: 10 } }));
  // Company name plus its contact lines (Company Information panel), stacked as one column next to the logo.
  headerChildren.push(React.createElement(View, { key: "company" },
    React.createElement(Text, { style: [s.headerText, { color: branding.primaryColor }] }, branding.companyName),
    ...companyDetailLines(branding).map((line, i) => React.createElement(Text, { key: `detail-${i}`, style: { fontSize: 8, color: "#555555", marginTop: 1 } }, line)),
  ));

  const doc = React.createElement(
    Document,
    null,
    React.createElement(
      Page,
      { size: PAGE_SIZE_MAP[branding.pageSize], orientation: branding.orientation, style: s.page },
      React.createElement(View, { style: [s.headerBar, { borderBottomColor: branding.primaryColor, justifyContent: branding.logoPosition === "center" ? "center" : branding.logoPosition === "right" ? "flex-end" : "flex-start" }] }, headerChildren),
      ...blocks.map((b, i) => renderBlock(b, i, s)),
      React.createElement(
        View,
        { style: s.footer, fixed: true },
        ...footerLabels.map((label, i) => React.createElement(Text, { key: `footer-${i}` }, label)),
        React.createElement(Text, {
          render: ({ pageNumber, totalPages }: { pageNumber: number; totalPages: number }) => `Page ${pageNumber} of ${totalPages}`,
        }),
      ),
    ),
  );

  return renderToBuffer(doc as Parameters<typeof renderToBuffer>[0]);
}

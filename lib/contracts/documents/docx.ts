import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell,
  ImageRun, PageBreak, AlignmentType, WidthType, Header, Footer, convertInchesToTwip,
} from "docx";
import type { BrandingConfig, MergeFieldValues } from "@/lib/contracts/types";
import { substituteMergeFields } from "@/lib/contracts/documents/mergeFields";
import { parseHtmlToPdfBlocks, type PdfBlock, type PdfTextRun } from "@/lib/contracts/documents/pdfTagConverter";
import { companyDetailLines, renderFooterElements } from "@/lib/contracts/documents/render";
import { fontOptionFor, styleFlags } from "@/lib/contracts/documents/fonts";

/**
 * DOCX generation via the `docx` package (§Template Actions "Generate DOCX")
 * — consumes the SAME block model as the PDF renderer
 * (pdfTagConverter.ts's parseHtmlToPdfBlocks) so PDF and DOCX output can
 * never structurally diverge; only the rendering primitives differ.
 */

const HEADING_LEVEL: Record<1 | 2 | 3, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
};

interface RunLook { font: string; bold: boolean; italic: boolean; color: string; size?: number }

function runsToTextRuns(lines: PdfTextRun[][], look: RunLook): (TextRun | Paragraph)[] {
  const children: TextRun[] = [];
  lines.forEach((line, li) => {
    line.forEach(run => children.push(new TextRun({ text: run.text, bold: run.bold || look.bold, italics: run.italic || look.italic, color: look.color, font: look.font, ...(look.size ? { size: look.size } : {}) })));
    if (li < lines.length - 1) children.push(new TextRun({ break: 1 }));
  });
  return children;
}

function blockToDocxElements(block: PdfBlock, branding: BrandingConfig): (Paragraph | Table)[] {
  const color = branding.textColor.replace("#", "");
  // Chosen fonts (real names; Word substitutes if missing), styles and spacing. 1 pt = 20 twips; preview px ≈ pt.
  const hs = styleFlags(branding.headingFontStyle, true);
  const ps = styleFlags(branding.paragraphFontStyle, false);
  const headingLook: RunLook = { font: fontOptionFor(branding.headingFont || branding.fontFamily).docx, bold: hs.bold, italic: hs.italic, color: branding.primaryColor.replace("#", "") };
  const paraLook: RunLook = { font: fontOptionFor(branding.paragraphFont || branding.fontFamily).docx, bold: ps.bold, italic: ps.italic, color, size: Math.round(branding.fontSize * 2) };
  const after = Math.round((branding.paragraphSpacing ?? 8) * 20);
  const before = Math.round((branding.sectionSpacing ?? 18) * 20);
  const pad = Math.round((branding.tableCellPadding ?? 7) * 20);
  switch (block.kind) {
    case "heading":
      return [new Paragraph({ heading: HEADING_LEVEL[block.level], spacing: { before: block.level === 1 ? 0 : before, after }, children: runsToTextRuns(block.lines, headingLook) as TextRun[] })];
    case "paragraph":
      return [new Paragraph({ children: runsToTextRuns(block.lines, paraLook) as TextRun[], spacing: { after } })];
    case "list":
      return block.items.map(item => new Paragraph({
        bullet: block.ordered ? undefined : { level: 0 },
        numbering: block.ordered ? { reference: "template-numbering", level: 0 } : undefined,
        spacing: { after: Math.round(after / 2) },
        children: runsToTextRuns(item, paraLook) as TextRun[],
      }));
    case "table": {
      const cols = Math.max(...block.rows.map(r => r.cells.length), 1);
      const weights = block.widths && block.widths.length === cols ? block.widths : Array.from({ length: cols }, () => 1);
      const total = weights.reduce((a, b) => a + b, 0);
      return [new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        columnWidths: weights.map(w => Math.round((w / total) * 9000)),
        rows: block.rows.map(row => new TableRow({
          cantSplit: true,
          tableHeader: row.header,
          children: row.cells.map((cell, ci) => new TableCell({
            width: { size: Math.round((weights[ci] ?? 1) / total * 100), type: WidthType.PERCENTAGE },
            margins: { top: Math.round(pad * 0.6), bottom: Math.round(pad * 0.6), left: pad, right: pad },
            children: [new Paragraph({
              alignment: row.align?.[ci] === "right" ? AlignmentType.RIGHT : AlignmentType.LEFT,
              children: runsToTextRuns(cell, { ...paraLook, bold: row.header, italic: false, font: row.header ? headingLook.font : paraLook.font }) as TextRun[],
            })],
            shading: row.header ? { fill: "EEF1F5" } : undefined,
          })),
        })),
      })];
    }
    case "image":
      try {
        const base64 = block.src.startsWith("data:") ? block.src.split(",")[1] : null;
        if (!base64) return []; // remote-URL images aren't fetched at generation time — only data-URI images inserted via the editor's own uploader are supported here.
        return [new Paragraph({ children: [new ImageRun({ data: Buffer.from(base64, "base64"), transformation: { width: 300, height: 200 }, type: "png" })] })];
      } catch {
        return [];
      }
    case "pagebreak":
      return [new Paragraph({ children: [new PageBreak()] })];
    default:
      return [];
  }
}

export async function renderContractDocx(bodyHtml: string, branding: BrandingConfig, values: MergeFieldValues): Promise<Buffer> {
  const merged = substituteMergeFields(bodyHtml, values);
  const blocks = parseHtmlToPdfBlocks(merged);
  const footerLabels = renderFooterElements(branding);
  const alignment = branding.logoPosition === "center" ? AlignmentType.CENTER : branding.logoPosition === "right" ? AlignmentType.RIGHT : AlignmentType.LEFT;

  const doc = new Document({
    numbering: { config: [{ reference: "template-numbering", levels: [{ level: 0, format: "decimal", text: "%1.", alignment: AlignmentType.START }] }] },
    sections: [{
      properties: {
        page: {
          size: { orientation: branding.orientation },
          margin: {
            top: convertInchesToTwip(branding.pageMargins.top / 72),
            right: convertInchesToTwip(branding.pageMargins.right / 72),
            bottom: convertInchesToTwip(branding.pageMargins.bottom / 72),
            left: convertInchesToTwip(branding.pageMargins.left / 72),
          },
        },
      },
      headers: {
        default: new Header({
          children: [
            new Paragraph({ alignment, children: [new TextRun({ text: branding.companyName, bold: true, color: branding.primaryColor.replace("#", "") })] }),
            // Company contact lines from the Company Information panel.
            ...companyDetailLines(branding).map(line => new Paragraph({ alignment, children: [new TextRun({ text: line, size: 16, color: "555555" })] })),
          ],
        }),
      },
      footers: {
        default: new Footer({
          children: [new Paragraph({ children: [new TextRun({ text: footerLabels.join("  |  "), size: 16, color: "999999" })] })],
        }),
      },
      children: blocks.flatMap(b => blockToDocxElements(b, branding)),
    }],
  });

  return Packer.toBuffer(doc);
}

import type { SalesforceClient } from "@/lib/salesforce/client";
import { resolveContractFieldSchema } from "@/lib/contracts/metadata/contractFields";
import { loadContractQuoteData } from "@/lib/contracts/documents/quoteMerge";
import { countLines, formatMoney, productsSummary, quoteLineItemsTableHtml, type ContractQuoteData } from "@/lib/contracts/documents/quoteTable";
import type { CompanySettings, MergeFieldValues } from "@/lib/contracts/types";

const TOKEN_PATTERN = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const DASH = "—";
const BLOCK_TOKEN_IN_P = /<p>\s*(?:<br\s*\/?>\s*)*(\{\{\s*QuoteLineItems\s*\}\})\s*(?:<br\s*\/?>\s*)*<\/p>/gi;

/**
 * Pure merge-field substitution (§4.1) — deliberately independent of any
 * template so it's unit-testable on its own. An unmatched token is left
 * visibly as `{{Token}}` in the output rather than silently blanked — a
 * visible bug is more useful than a silently-wrong document.
 */
export function substituteMergeFields(bodyHtml: string, values: MergeFieldValues): string {
  const dict = values as unknown as Record<string, string>;
  // Block tokens expand to a <table>; the editor wraps an inserted token in <p>, and a table inside a paragraph breaks the
  // PDF/DOCX converter, so a token alone in its paragraph replaces the whole paragraph.
  const unwrapped = bodyHtml.replace(BLOCK_TOKEN_IN_P, "$1");
  return unwrapped.replace(TOKEN_PATTERN, (match, token) => (Object.prototype.hasOwnProperty.call(dict, token) ? dict[token] : match));
}

/** Build the merge-field dictionary from an already-loaded Contract detail (§4.1) — never a fresh query at merge time. */
export function buildMergeFieldValues(input: {
  accountName: string | null;
  contractNumber: string | null;
  startDate: string | null;
  endDate: string | null;
  contractTerm: string | number | null;
  status: string | null;
  ownerName?: string | null;
  companySignedDate: string | null;
  customerSignedDate: string | null;
  description: string | null;
  companyName?: string | null;
  authorizedSigner?: string | null;
  quoteNumber?: string | null;
  products?: string | null;
  grandTotal?: string | null;
  billingFrequency?: string | null;
  quote?: ContractQuoteData | null;
  customerAddress?: string | null;
  companyAddress?: string | null;
}): MergeFieldValues {
  const q = input.quote ?? null;
  return {
    AccountName: input.accountName ?? DASH,
    ContractNumber: input.contractNumber ?? DASH,
    ContractStartDate: input.startDate ?? DASH,
    ContractEndDate: input.endDate ?? DASH,
    ContractTerm: input.contractTerm != null && input.contractTerm !== "" ? String(input.contractTerm) : DASH,
    Status: input.status ?? DASH,
    Owner: input.ownerName ?? DASH,
    CompanySignedDate: input.companySignedDate ?? DASH,
    CustomerSignedDate: input.customerSignedDate ?? DASH,
    Description: input.description ?? DASH,
    CompanyName: input.companyName ?? DASH,
    CustomerName: input.accountName ?? DASH,
    StartDate: input.startDate ?? DASH,
    EndDate: input.endDate ?? DASH,
    AuthorizedSigner: input.authorizedSigner ?? DASH,
    QuoteNumber: (q ? q.quoteNumber : input.quoteNumber) ?? DASH,
    Products: (q ? productsSummary(q.lines) : input.products) ?? DASH,
    GrandTotal: (q ? formatMoney(q.grandTotal, q.currency) : input.grandTotal) ?? DASH,
    BillingFrequency: (q && q.billingFrequencies.length ? q.billingFrequencies.join(", ") : input.billingFrequency) ?? DASH,
    PaymentTerms: DASH,
    QuoteName: q?.quoteName ?? DASH,
    QuoteLineItems: quoteLineItemsTableHtml(q ?? { lines: [], currency: null, subtotal: null, tax: null, grandTotal: null }),
    QuoteLineItemCount: q ? String(countLines(q.lines)) : "0",
    Subtotal: q ? formatMoney(q.subtotal, q.currency) : DASH,
    Tax: q ? formatMoney(q.tax, q.currency) : DASH,
    QuoteExpirationDate: q?.expirationDate ?? DASH,
    Currency: q?.currency ?? DASH,
    CustomerAddress: input.customerAddress || DASH,
    CompanyAddress: input.companyAddress || DASH,
  };
}

/**
 * Fetch exactly the fields the merge vocabulary needs for one Contract and
 * build its MergeFieldValues — the single place both the generate route and
 * the preview route load merge data from, so they can never diverge.
 * `companySettings` (browser localStorage, read by the caller and passed
 * through in the request body) supplies {{CompanyName}} — never queried from
 * Salesforce since it isn't a Salesforce concept, and never fetched here
 * directly since this module has no database/localStorage access of its own.
 */
export async function loadMergeFieldValuesForContract(
  client: SalesforceClient,
  contractId: string,
  companySettings?: Partial<CompanySettings> | null,
): Promise<MergeFieldValues> {
  const schema = await resolveContractFieldSchema(client);
  const fields = new Set<string>(["Id", "Status", "Owner.Name"]);
  if (schema.contractNumberField) fields.add(schema.contractNumberField.apiName);
  if (schema.startDateField) fields.add(schema.startDateField.apiName);
  if (schema.endDateField) fields.add(schema.endDateField.apiName);
  if (schema.contractTermField) fields.add(schema.contractTermField.apiName);
  if (schema.companySignedDateField) fields.add(schema.companySignedDateField.apiName);
  if (schema.customerSignedDateField) fields.add(schema.customerSignedDateField.apiName);
  if (schema.descriptionField) fields.add(schema.descriptionField.apiName);
  if (schema.customerSignedTitleField) fields.add(schema.customerSignedTitleField.apiName);
  if (schema.accountField?.relationshipName) fields.add(`${schema.accountField.relationshipName}.Name`);
  if (schema.customerSignedByField?.relationshipName) fields.add(`${schema.customerSignedByField.relationshipName}.Name`);
  if (schema.sourceQuoteField) fields.add(schema.sourceQuoteField.apiName);
  const accountRelName = schema.accountField?.relationshipName ?? null;
  if (accountRelName) for (const k of ["BillingStreet", "BillingCity", "BillingState", "BillingPostalCode", "BillingCountry"]) fields.add(`${accountRelName}.${k}`);
  if (schema.companySignedByField?.relationshipName) fields.add(`${schema.companySignedByField.relationshipName}.Name`);

  const record = await client.getRecord("Contract", contractId, [...fields]).catch(async () => {
    // Billing address fields can be hidden by field-level security — retry without them rather than failing the document.
    return client.getRecord("Contract", contractId, [...fields].filter(x => !/.Billing/.test(x)));
  });
  const sourceQuoteId = schema.sourceQuoteField ? ((record[schema.sourceQuoteField.apiName] as string | null) ?? null) : null;
  const quote = await loadContractQuoteData(client, contractId, sourceQuoteId);

  const accountRel = schema.accountField?.relationshipName ? (record[schema.accountField.relationshipName] as Record<string, unknown> | null) : null;
  const customerSignedByRel = schema.customerSignedByField?.relationshipName ? (record[schema.customerSignedByField.relationshipName] as Record<string, unknown> | null) : null;
  const companySignedByRel = schema.companySignedByField?.relationshipName ? (record[schema.companySignedByField.relationshipName] as Record<string, unknown> | null) : null;
  const authorizedSigner = (customerSignedByRel?.Name as string) ?? (companySignedByRel?.Name as string) ?? null;
  const ownerRel = record.Owner as Record<string, unknown> | null;

  return buildMergeFieldValues({
    accountName: (accountRel?.Name as string) ?? null,
    contractNumber: schema.contractNumberField ? ((record[schema.contractNumberField.apiName] as string) ?? null) : null,
    startDate: schema.startDateField ? ((record[schema.startDateField.apiName] as string) ?? null) : null,
    endDate: schema.endDateField ? ((record[schema.endDateField.apiName] as string) ?? null) : null,
    contractTerm: schema.contractTermField ? ((record[schema.contractTermField.apiName] as number) ?? null) : null,
    status: (record.Status as string) ?? null,
    ownerName: (ownerRel?.Name as string) ?? null,
    companySignedDate: schema.companySignedDateField ? ((record[schema.companySignedDateField.apiName] as string) ?? null) : null,
    customerSignedDate: schema.customerSignedDateField ? ((record[schema.customerSignedDateField.apiName] as string) ?? null) : null,
    description: schema.descriptionField ? ((record[schema.descriptionField.apiName] as string) ?? null) : null,
    companyName: companySettings?.companyName || null,
    authorizedSigner,
    quote,
    customerAddress: accountRel ? [accountRel.BillingStreet, accountRel.BillingCity, accountRel.BillingState, accountRel.BillingPostalCode, accountRel.BillingCountry].filter(x => typeof x === "string" && x.trim()).join(", ") || null : null,
    companyAddress: companySettings?.address || null,
  });
}

/** Merge tokens actually referenced in a template body — for library display. */
export function extractMergeTokens(bodyHtml: string): string[] {
  const found = new Set<string>();
  const re = new RegExp(TOKEN_PATTERN.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(bodyHtml))) found.add(m[1]);
  return [...found];
}

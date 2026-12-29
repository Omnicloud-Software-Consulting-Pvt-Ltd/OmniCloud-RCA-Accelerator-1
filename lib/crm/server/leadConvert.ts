import type { CrmApi } from "./api";

/**
 * Lead conversion, the Salesforce way. A Lead whose Status is a CONVERTED status (LeadStatus.IsConverted = true, e.g.
 * "Closed - Converted") is only really converted by Salesforce's convertLead operation, which creates the Account, Contact and
 * Opportunity from the lead and marks it IsConverted. Writing the status value alone just stores a label — so the app never does
 * that: it inserts the lead with the org's default open status, then converts it natively with the chosen converted status.
 */

export interface LeadStatusRow { value: string; converted: boolean; isDefault: boolean }

export async function leadStatuses(api: CrmApi): Promise<LeadStatusRow[]> {
  const rows = await api.query<{ ApiName?: string | null; MasterLabel: string; IsConverted: boolean; IsDefault: boolean }>(
    "SELECT ApiName, MasterLabel, IsConverted, IsDefault FROM LeadStatus ORDER BY SortOrder",
  );
  return rows.map(r => ({ value: r.ApiName || r.MasterLabel, converted: !!r.IsConverted, isDefault: !!r.IsDefault }));
}

/** The org's status a lead starts in before conversion: its default open status, else its first non-converted one. */
export function openStatus(statuses: LeadStatusRow[]): string | null {
  return (statuses.find(s => s.isDefault && !s.converted) ?? statuses.find(s => !s.converted))?.value ?? null;
}

export function isConvertedStatus(statuses: LeadStatusRow[], value: unknown): boolean {
  return typeof value === "string" && statuses.some(s => s.converted && s.value.toLowerCase() === value.trim().toLowerCase());
}

export interface LeadConversion { leadId: string; convertedStatus: string; accountId: string; contactId: string; opportunityId: string | null }

const xml = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const tag = (src: string, name: string) => src.match(new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([^<]*)</(?:\\w+:)?${name}>`))?.[1] ?? null;
const unxml = (v: string) => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export class LeadConvertError extends Error {}

/** Native conversion: new Account + Contact + Opportunity, owned by the lead's owner, no notification email. */
export async function convertLead(api: CrmApi, leadId: string, convertedStatus: string): Promise<LeadConversion> {
  // Element order follows the Partner WSDL's LeadConvert sequence.
  const body =
    `<urn:convertLead><urn:leadConverts>` +
    `<urn:convertedStatus>${xml(convertedStatus)}</urn:convertedStatus>` +
    `<urn:doNotCreateOpportunity>false</urn:doNotCreateOpportunity>` +
    `<urn:leadId>${xml(leadId)}</urn:leadId>` +
    `<urn:sendNotificationEmail>false</urn:sendNotificationEmail>` +
    `</urn:leadConverts></urn:convertLead>`;
  const text = await api.convertLeadSoap(body);
  const result = text.match(/<(?:\w+:)?result>([\s\S]*?)<\/(?:\w+:)?result>/)?.[1] ?? "";
  if (tag(result, "success") !== "true") {
    const messages = [...result.matchAll(/<(?:\w+:)?message>([\s\S]*?)<\/(?:\w+:)?message>/g)].map(m => unxml(m[1]));
    throw new LeadConvertError(messages.join(" ") || "Salesforce didn't convert the lead.");
  }
  const accountId = tag(result, "accountId"), contactId = tag(result, "contactId");
  if (!accountId || !contactId) throw new LeadConvertError("Salesforce reported success but returned no Account/Contact.");
  return { leadId, convertedStatus, accountId, contactId, opportunityId: tag(result, "opportunityId") || null };
}

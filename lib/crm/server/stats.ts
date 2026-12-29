import { CRM_OBJECTS, type CrmObjectId } from "@/lib/crm/objects";
import type { CrmApi } from "./api";

export interface CrmStats {
  object: CrmObjectId;
  stats: { label: string; value: string }[];
  /** Compact total for the sidebar badge. */
  badge: string | null;
  recent: { id: string; name: string; sub: string | null; createdDate: string }[];
}

type StatDef = { label: string; soql: string; format?: "count" | "money" | "days" };

const STATS: Record<CrmObjectId, StatDef[]> = {
  accounts: [
    { label: "Total", soql: "SELECT COUNT() FROM Account" },
    { label: "Customers", soql: "SELECT COUNT() FROM Account WHERE Type LIKE 'Customer%'" },
    { label: "New 30d", soql: "SELECT COUNT() FROM Account WHERE CreatedDate = LAST_N_DAYS:30" },
    { label: "Pipeline", soql: "SELECT SUM(Amount) total FROM Opportunity WHERE IsClosed = false", format: "money" },
  ],
  contacts: [
    { label: "Total", soql: "SELECT COUNT() FROM Contact" },
    { label: "With Email", soql: "SELECT COUNT() FROM Contact WHERE Email != null" },
    { label: "New 30d", soql: "SELECT COUNT() FROM Contact WHERE CreatedDate = LAST_N_DAYS:30" },
    { label: "Open Tasks", soql: "SELECT COUNT() FROM Task WHERE IsClosed = false AND Who.Type = 'Contact'" },
  ],
  leads: [
    { label: "Total", soql: "SELECT COUNT() FROM Lead" },
    { label: "Open", soql: "SELECT COUNT() FROM Lead WHERE IsConverted = false AND Status NOT IN ('Closed - Not Converted', 'Closed - Converted')" },
    { label: "Converted", soql: "SELECT COUNT() FROM Lead WHERE IsConverted = true" },
    { label: "Hot", soql: "SELECT COUNT() FROM Lead WHERE Rating = 'Hot' AND IsConverted = false" },
  ],
  opportunities: [
    { label: "Total", soql: "SELECT COUNT() FROM Opportunity" },
    { label: "Open", soql: "SELECT COUNT() FROM Opportunity WHERE IsClosed = false" },
    { label: "Closed Won", soql: "SELECT COUNT() FROM Opportunity WHERE IsWon = true" },
    { label: "Open Value", soql: "SELECT SUM(Amount) total FROM Opportunity WHERE IsClosed = false", format: "money" },
  ],
  cases: [
    { label: "Open", soql: "SELECT COUNT() FROM Case WHERE IsClosed = false" },
    { label: "High Priority", soql: "SELECT COUNT() FROM Case WHERE IsClosed = false AND Priority = 'High'" },
    { label: "Escalated", soql: "SELECT COUNT() FROM Case WHERE IsClosed = false AND IsEscalated = true" },
    { label: "Avg Close", soql: "SELECT CreatedDate, ClosedDate FROM Case WHERE IsClosed = true AND ClosedDate != null ORDER BY ClosedDate DESC LIMIT 200", format: "days" },
  ],
  catalogs: [
    { label: "Catalogs", soql: "SELECT COUNT() FROM ProductCatalog" },
    { label: "Sales", soql: "SELECT COUNT() FROM ProductCatalog WHERE CatalogType = 'Sales'" },
    { label: "Categories", soql: "SELECT COUNT() FROM ProductCategory" },
    { label: "Products", soql: "SELECT COUNT() FROM ProductCategoryProduct" },
  ],
  categories: [
    { label: "Categories", soql: "SELECT COUNT() FROM ProductCategory" },
    { label: "Top Level", soql: "SELECT COUNT() FROM ProductCategory WHERE ParentCategoryId = null" },
    { label: "Sub-categories", soql: "SELECT COUNT() FROM ProductCategory WHERE ParentCategoryId != null" },
    { label: "Products", soql: "SELECT COUNT() FROM ProductCategoryProduct" },
  ],
};

const RECENT: Record<CrmObjectId, { soql: string; name: (r: Record<string, unknown>) => string; sub: (r: Record<string, unknown>) => string | null }> = {
  accounts: { soql: "SELECT Id, Name, Industry, CreatedDate FROM Account ORDER BY CreatedDate DESC LIMIT 5", name: r => String(r.Name ?? r.Id), sub: r => (r.Industry as string) ?? null },
  contacts: { soql: "SELECT Id, Name, Account.Name, CreatedDate FROM Contact ORDER BY CreatedDate DESC LIMIT 5", name: r => String(r.Name ?? r.Id), sub: r => ((r.Account as Record<string, unknown> | null)?.Name as string) ?? null },
  leads: { soql: "SELECT Id, Name, Company, CreatedDate FROM Lead ORDER BY CreatedDate DESC LIMIT 5", name: r => String(r.Name ?? r.Id), sub: r => (r.Company as string) ?? null },
  opportunities: { soql: "SELECT Id, Name, StageName, CreatedDate FROM Opportunity ORDER BY CreatedDate DESC LIMIT 5", name: r => String(r.Name ?? r.Id), sub: r => (r.StageName as string) ?? null },
  cases: { soql: "SELECT Id, CaseNumber, Subject, CreatedDate FROM Case ORDER BY CreatedDate DESC LIMIT 5", name: r => `${r.CaseNumber ?? r.Id}${r.Subject ? ` · ${r.Subject}` : ""}`, sub: () => null },
  catalogs: { soql: "SELECT Id, Name, CatalogType, CreatedDate FROM ProductCatalog ORDER BY CreatedDate DESC LIMIT 5", name: r => String(r.Name ?? r.Id), sub: r => (r.CatalogType as string) ?? null },
  categories: { soql: "SELECT Id, Name, Catalog.Name, CreatedDate FROM ProductCategory ORDER BY CreatedDate DESC LIMIT 5", name: r => String(r.Name ?? r.Id), sub: r => ((r.Catalog as Record<string, unknown> | null)?.Name as string) ?? null },
};

export const compactNumber = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

/** Live counts for the object's stat tiles + recent records. A stat the org can't answer shows "—" instead of failing the page. */
export async function crmStats(api: CrmApi, object: CrmObjectId): Promise<CrmStats> {
  let currency = "USD";
  try { currency = (await api.query<{ DefaultCurrencyIsoCode?: string }>("SELECT DefaultCurrencyIsoCode FROM Organization LIMIT 1"))[0]?.DefaultCurrencyIsoCode ?? "USD"; } catch { /* default */ }
  const money = (n: number) => { try { return new Intl.NumberFormat("en-US", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(n); } catch { return compactNumber(n); } };

  const stats = await Promise.all(STATS[object].map(async d => {
    try {
      if (d.format === "money") {
        const rows = await api.query<{ total?: number | null }>(d.soql);
        return { label: d.label, value: money(Number(rows[0]?.total ?? 0)) };
      }
      if (d.format === "days") {
        const rows = await api.query<{ CreatedDate: string; ClosedDate: string }>(d.soql);
        if (!rows.length) return { label: d.label, value: "—" };
        const avg = rows.reduce((s, r) => s + (Date.parse(r.ClosedDate) - Date.parse(r.CreatedDate)), 0) / rows.length / 86_400_000;
        return { label: d.label, value: `${avg.toFixed(1)}d` };
      }
      return { label: d.label, value: compactNumber(await api.count(d.soql)) };
    } catch {
      return { label: d.label, value: "—" };
    }
  }));
  let recent: CrmStats["recent"] = [];
  try {
    const def = RECENT[object];
    recent = (await api.query<Record<string, unknown>>(def.soql)).map(r => ({ id: String(r.Id), name: def.name(r), sub: def.sub(r), createdDate: String(r.CreatedDate ?? "") }));
  } catch { /* none */ }
  const total = stats[0]?.value;
  return { object, stats, badge: total && total !== "—" ? total : null, recent };
}

export const crmSobject = (id: CrmObjectId) => CRM_OBJECTS[id].sobject;

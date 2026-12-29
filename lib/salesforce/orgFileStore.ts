/**
 * Durable, org-isolated JSON storage kept IN the connected Salesforce org, as a Salesforce File (ContentDocument /
 * ContentVersion). Works the same wherever the app is hosted (no server disk or database needed), each org only ever sees
 * its own data, and every save is a new file version (history kept by Salesforce). Uses file storage, not data storage.
 *
 * Writes are optimistic: `update` re-reads the latest version, applies the change and saves; if another save landed in
 * between (the latest version changed), it retries from the newer content. The file is shared with the whole org
 * (ContentDocumentLink to the org Id, "Collaborator") so every app user of that org reads the same data.
 */
import { soqlEscape, type SalesforceClient } from "@/lib/salesforce/client";

type Row = Record<string, unknown>;
const TITLE_PREFIX = "OmniCloud RCA Accelerator data · ";

export interface OrgFileSnapshot<T> { data: T | null; documentId: string | null; versionId: string | null; versionNumber: string | null; sharedWithOrg: boolean | null }

export class OrgJsonFile<T> {
  readonly title: string;
  constructor(readonly key: string) {
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(key)) throw new Error(`Invalid org data key "${key}".`);
    this.title = TITLE_PREFIX + key;
  }

  private async latest(client: SalesforceClient): Promise<Row | null> {
    // The oldest document with this title is the store (a second one can only come from a create race; it's ignored).
    const docs = await client.query<Row>(`SELECT Id, ContentDocumentId, VersionNumber FROM ContentVersion WHERE Title = '${soqlEscape(this.title)}' AND IsLatest = true ORDER BY ContentDocument.CreatedDate ASC LIMIT 1`);
    return docs.records[0] ?? null;
  }

  async read(client: SalesforceClient): Promise<OrgFileSnapshot<T>> {
    const v = await this.latest(client);
    if (!v) return { data: null, documentId: null, versionId: null, versionNumber: null, sharedWithOrg: null };
    const { buffer } = await client.getBinary(`/sobjects/ContentVersion/${v.Id}/VersionData`);
    let data: T;
    try { data = JSON.parse(buffer.toString("utf8")) as T; } catch { throw new Error(`The stored ${this.key} data in Salesforce isn't valid JSON (file version ${v.Id}).`); }
    return { data, documentId: String(v.ContentDocumentId), versionId: String(v.Id), versionNumber: String(v.VersionNumber ?? ""), sharedWithOrg: null };
  }

  private async write(client: SalesforceClient, data: T, documentId: string | null): Promise<string> {
    const body: Record<string, unknown> = {
      Title: this.title, PathOnClient: `${this.key}.json`,
      VersionData: Buffer.from(JSON.stringify(data, null, 1), "utf8").toString("base64"),
      Description: "Saved by OmniCloud RCA Accelerator. Edit through the app, not by hand.",
    };
    if (documentId) body.ContentDocumentId = documentId;
    const r = await client.createRecord("ContentVersion", body);
    return String(r.id);
  }

  /** Shares the file with every user of the org (idempotent). Returns false if Salesforce refuses (the file stays private to its owner). */
  async shareWithOrg(client: SalesforceClient, documentId: string): Promise<boolean> {
    const [org] = (await client.query<Row>("SELECT Id FROM Organization LIMIT 1")).records;
    const orgId = String(org.Id);
    const existing = await client.query<Row>(`SELECT Id FROM ContentDocumentLink WHERE ContentDocumentId = '${soqlEscape(documentId)}' AND LinkedEntityId = '${soqlEscape(orgId)}'`).catch(() => ({ records: [] as Row[] }));
    if (existing.records.length) return true;
    try { await client.createRecord("ContentDocumentLink", { ContentDocumentId: documentId, LinkedEntityId: orgId, ShareType: "C", Visibility: "AllUsers" }); return true; }
    catch { return false; }
  }

  /**
   * Read-modify-write. `fn` gets the current data (or `init()` when there is none yet) and changes it in place.
   * Retries once from the newer content if another save happened in between.
   */
  async update<R>(client: SalesforceClient, init: () => T, fn: (d: T) => R): Promise<{ result: R; snapshot: OrgFileSnapshot<T> }> {
    for (let attempt = 1; ; attempt++) {
      const cur = await this.read(client);
      const data = cur.data ?? init();
      const result = fn(data);
      const now = await this.latest(client);
      if ((now?.Id ? String(now.Id) : null) !== cur.versionId) {
        if (attempt >= 3) throw new Error(`The ${this.key} data was changed by someone else while saving; try again.`);
        continue;
      }
      const versionId = await this.write(client, data, cur.documentId);
      const documentId = cur.documentId ?? String((await client.query<Row>(`SELECT ContentDocumentId FROM ContentVersion WHERE Id = '${soqlEscape(versionId)}'`)).records[0]?.ContentDocumentId ?? "");
      const sharedWithOrg = documentId ? await this.shareWithOrg(client, documentId) : false;
      return { result, snapshot: { data, documentId, versionId, versionNumber: null, sharedWithOrg } };
    }
  }
}

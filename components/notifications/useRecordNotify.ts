"use client";

import { useCallback } from "react";
import { loadSession } from "@/lib/auth/session";
import { toCreatedSalesforceRecord, type CreatedSalesforceRecord } from "@/lib/salesforce/recordUrl";
import { useNotify } from "./SalesforceSuccessContext";

const SF_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;

/** A record reference the caller got back from Salesforce: object API name, Id and a display name. */
export interface RecordRef { sobject: string; id: string | null | undefined; name?: string | null }

/**
 * The right-hand "done in Salesforce" pop-up for modules that don't build CreatedSalesforceRecord themselves (DRO, Asset Lifecycle,
 * Usage Management). Only records with a real Salesforce Id become "View in Salesforce" links; the instance URL is the connected
 * session's. Call `success` only after Salesforce confirmed the write; `error` / `warning` for refusals.
 */
export function useRecordNotify() {
  const notifier = useNotify();
  const toRecords = useCallback((refs: RecordRef[]): CreatedSalesforceRecord[] => {
    const instanceUrl = loadSession()?.instanceUrl;
    if (!instanceUrl) return [];
    return refs.filter(r => r.id && SF_ID.test(r.id)).map(r => toCreatedSalesforceRecord(instanceUrl, r.sobject, r.id!, r.name || r.id!));
  }, []);
  const success = useCallback((title: string, message: string, refs: RecordRef[] = [], module?: string) =>
    notifier.notify({ tone: "success", title, message, records: toRecords(refs), ...(module ? { module } : {}) }), [notifier, toRecords]);
  const error = useCallback((title: string, message: string, refs: RecordRef[] = [], module?: string) =>
    notifier.notify({ tone: "error", title, message, records: toRecords(refs), ...(module ? { module } : {}) }), [notifier, toRecords]);
  const warning = useCallback((title: string, message: string, refs: RecordRef[] = [], module?: string) =>
    notifier.notify({ tone: "warning", title, message, records: toRecords(refs), ...(module ? { module } : {}) }), [notifier, toRecords]);
  return { success, error, warning };
}

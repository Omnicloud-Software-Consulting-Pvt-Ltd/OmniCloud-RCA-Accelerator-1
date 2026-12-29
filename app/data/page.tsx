"use client";

import { createContext, useCallback, useContext, useEffect, useState, useMemo, useRef } from "react";
import CrmImportWizard from "@/components/data/crm/CrmImportWizard";
import { FieldInput, LookupInput, type FieldDef } from "@/components/data/crm/CrmFieldInputs";
import CrmHistory from "@/components/data/crm/CrmHistory";
import CrmLeadConvert from "@/components/data/crm/CrmLeadConvert";
import CrmRelationshipMap from "@/components/data/crm/CrmRelationshipMap";
import CrmCaseActions from "@/components/data/crm/CrmCaseActions";
import type { CrmTableObject } from "@/components/data/crm/CrmRecordTable";
import { crmPromptGuide } from "@/lib/ai/promptGuides/crm";
import { planRecordName, type CrmPlan, type CrmPlanRecord } from "@/lib/crm/plan";
import { motion, AnimatePresence } from "framer-motion";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import Image from "next/image";
import { useUrlParams } from "@/lib/navigation/useUrlParams";
import { APP_DEEP_LINK_EVENT } from "@/lib/notifications/destinations";
import { loadSession, clearSession } from "@/lib/auth/session";
import { beginSalesforceReconnect } from "@/lib/auth/reconnect";
import { loadIdentity, isSetupComplete, clearIdentity, clearSetup } from "@/lib/auth/identity";
import type { SessionData } from "@/lib/auth/types";
import { toCreatedSalesforceRecord } from "@/lib/salesforce/recordUrl";
import { useSalesforceSuccess, useNotify } from "@/components/notifications/SalesforceSuccessContext";
import NotificationBell from "@/components/notifications/NotificationBell";
import RCAAttributeStudio from "@/components/data/RCAAttributeStudio";
import AttributesDashboard from "@/components/data/attributes/AttributesDashboard";
import AttributeHistoryList from "@/components/data/attributes/AttributeHistoryList";
import AttributeDetailView from "@/components/data/attributes/AttributeDetailView";
import AttributeEditWorkspace from "@/components/data/attributes/AttributeEditWorkspace";
import AttributeImportWizard from "@/components/data/attributes/import/AttributeImportWizard";
import BundleOrchestrationWorkspace from "@/components/data/BundleOrchestrationWorkspace";
import BundlesDashboard from "@/components/data/bundles/BundlesDashboard";
import BundleHistoryList from "@/components/data/bundles/BundleHistoryList";
import BundleDetailView from "@/components/data/bundles/BundleDetailView";
import BundleEditWorkspace from "@/components/data/bundles/BundleEditWorkspace";
import BundleImportWizard from "@/components/data/bundles/import/BundleImportWizard";
import BundleDependenciesView from "@/components/data/bundles/BundleDependenciesView";
import BundleComponentsView from "@/components/data/bundles/BundleComponentsView";
import RCProductWorkspace from "@/components/metadata/RCProductWorkspace";
import ProductsDashboard from "@/components/data/products/ProductsDashboard";
import ProductCreationChooser from "@/components/data/products/ProductCreationChooser";
import ProductConfigurationWorkspace from "@/components/data/products/ProductConfigurationWorkspace";
import ProductHistoryList from "@/components/data/products/ProductHistoryList";
import ProductImportWizard from "@/components/data/products/import/ProductImportWizard";
import MultiProductWorkspace from "@/components/metadata/multi/MultiProductWorkspace";
import QuotesModule from "@/components/data/quotes/QuotesModule";
import QuotesDashboard from "@/components/data/quotes/QuotesDashboard";
import QuoteImportWizard from "@/components/data/quotes/import/QuoteImportWizard";
import OrdersModule from "@/components/data/orders/OrdersModule";
import OrdersDashboard from "@/components/data/orders/OrdersDashboard";
import OrderImportWizard from "@/components/data/orders/import/OrderImportWizard";
import ContractsModule from "@/components/data/contracts/ContractsModule";
import ContractsDashboard from "@/components/data/contracts/ContractsDashboard";
import ContractImportWizard from "@/components/data/contracts/import/ContractImportWizard";
import PricingRulesModule from "@/components/data/pricing-rules/PricingRulesModule";
import PricingRulesDashboard from "@/components/data/pricing-rules/PricingRulesDashboard";
import BillingWorkspace from "@/components/data/billing/BillingWorkspace";
import TaxesWorkspace, { taxesNavKey, type TaxesUrlPatch } from "@/components/data/taxes/TaxesWorkspace";
import RampWorkspace, { type RampView } from "@/components/data/ramp/RampWorkspace";
import AssetLifecycleWorkspace from "@/components/data/assetLifecycle/AssetLifecycleWorkspace";
import UsageWorkspace from "@/components/data/usage/UsageWorkspace";
import { USAGE_SECTIONS, type UsageSectionId } from "@/lib/usage/modules";
import DroWorkspace from "@/components/data/dro/DroWorkspace";
import { DRO_SECTIONS, type DroSectionId } from "@/lib/dro/modules";
import RevenueCoreDashboard from "@/components/data/revenue-core/RevenueCoreDashboard";
import type { RevenueCoreNavTarget } from "@/lib/revenueCore/modules";
import ModuleIntro, { ModuleIntroContext } from "@/components/help/ModuleIntro";
import { moduleGuideKeyFor, taxesIntroKey } from "@/lib/help/moduleGuides";
import { RecordPreviewScreen, RecordSuccessScreen } from "@/components/forms/RecordReview";
import { Ic, hexToRgb, ObjectWorkspace, DashboardModuleFrame, type StatDef, type ActionDef, type RecentOp } from "@/components/data/dashboardShell";
import { CRM_OBJECTS, crmFieldMap, crmFields, isCrmObjectId, lookupIdKey, type CrmObjectId, type CrmObjectMeta, type CrmPromptResult, type CrmLookupResult } from "@/lib/crm/objects";
import { RecordAiPrompt, RecordFormShell, RecordFormHeader, RecordFormBody, RecordFormFooter, RecordSection, RecordOutlineButton, RecordPrimaryButton, JsonPreviewSection } from "@/components/forms/RecordForm";

type AppMode = "browse" | "workflow" | "preview" | "success";
/** Core CRM screens opened from a dashboard card (the card's workflow) instead of the Create form. */
const CRM_VIEW_MODES = ["import", "history", "convert", "relationships", "escalate", "assign"] as const;
type CrmViewMode = (typeof CRM_VIEW_MODES)[number];
const isCrmViewMode = (v: string): v is CrmViewMode => (CRM_VIEW_MODES as readonly string[]).includes(v);
const isHistoryCrmObject = (v: string): v is CrmTableObject => ["leads", "accounts", "contacts", "opportunities", "cases"].includes(v);
// FieldDef / FieldInput / LookupInput: components/data/crm/CrmFieldInputs.tsx (shared with the Edit form).
interface SectionDef { id: string; label: string; icon: string; fields: FieldDef[] }
export interface DataObject { id: string; label: string; icon: string; groupId: string; groupLabel: string; badge?: string; color: string; stats: StatDef[]; actions: ActionDef[]; form?: SectionDef[]; sfApiName?: string; fieldMap?: Record<string, string>; billingModule?: string | null;
  /** Taxes section item: a Taxes view ("configure" | "calculation" | "readiness") or a tax module key; null = Taxes dashboard. */
  taxesView?: string | null;
  /** RAMP section item: the RAMP workspace view it opens (components/data/ramp/RampWorkspace). */
  rampView?: string | null;
  /** Asset Lifecycle section item: the section it opens (components/data/assetLifecycle/AssetLifecycleWorkspace). */
  lifecycleSection?: string | null;
  /** Usage Management section item: the page it opens (components/data/usage/UsageWorkspace). */
  usageSection?: string | null;
  /** Dynamic Revenue Orchestrator section item: the page it opens (components/data/dro/DroWorkspace). */
  droSection?: string | null }
interface DataGroup { id: string; label: string; icon: string; color: string; items: DataObject[] }

// Core CRM forms come from the shared spec (lib/crm/objects.ts): every field states the Salesforce field it writes.
const ACCOUNT_FORM: SectionDef[] = CRM_OBJECTS.accounts.sections;
const CONTACT_FORM: SectionDef[] = CRM_OBJECTS.contacts.sections;
const LEAD_FORM: SectionDef[] = CRM_OBJECTS.leads.sections;
const OPPORTUNITY_FORM: SectionDef[] = CRM_OBJECTS.opportunities.sections;
const CASE_FORM: SectionDef[] = CRM_OBJECTS.cases.sections;
const CATALOG_FORM: SectionDef[] = CRM_OBJECTS.catalogs.sections;
const CATEGORY_FORM: SectionDef[] = CRM_OBJECTS.categories.sections;

const ORDER_FORM: SectionDef[] = [
  {
    id: "details",
    label: "Order Details",
    icon: "shopping-cart",
    fields: [
      { id: "orderName", label: "Order Name", type: "text", required: true, placeholder: "Enter order name", span: 2 },
      { id: "account", label: "Account", type: "text", required: true, placeholder: "Search accounts..." },
      { id: "contract", label: "Contract", type: "text", placeholder: "Search contracts..." },
      { id: "orderDate", label: "Order Date", type: "date" },
      { id: "status", label: "Status", type: "select", options: ["Draft", "Activated", "Cancelled"] },
      { id: "type", label: "Type", type: "select", options: ["New Business", "Renewal", "Amendment", "Add-On"] },
    ],
  },
  {
    id: "pricing",
    label: "Pricing",
    icon: "dollar-sign",
    fields: [
      { id: "priceBook", label: "Price Book", type: "select", options: ["Standard Price Book", "Custom Price Book"] },
      { id: "currency", label: "Currency", type: "select", options: ["USD", "EUR", "GBP", "CAD", "AUD"] },
      { id: "discount", label: "Discount %", type: "number", placeholder: "0" },
      { id: "billingFrequency", label: "Billing Frequency", type: "select", options: ["Monthly", "Quarterly", "Annual", "One-Time"] },
    ],
  },
  {
    id: "billing",
    label: "Billing Address",
    icon: "map-pin",
    fields: [
      { id: "billingStreet", label: "Street", type: "text", placeholder: "123 Main St", span: 2 },
      { id: "billingCity", label: "City", type: "text", placeholder: "San Francisco" },
      { id: "billingState", label: "State", type: "text", placeholder: "CA" },
      { id: "billingCountry", label: "Country", type: "select", options: ["United States", "Canada", "United Kingdom", "Australia", "Germany", "France", "Japan", "India", "Brazil", "Other"] },
    ],
  },
  {
    id: "notes",
    label: "Notes",
    icon: "file-text",
    fields: [
      { id: "description", label: "Description", type: "textarea", placeholder: "Enter order description...", span: 2 },
    ],
  },
];

const BUNDLE_FORM: SectionDef[] = [
  {
    id: "details",
    label: "Bundle Details",
    icon: "package",
    fields: [
      { id: "bundleName", label: "Bundle Name", type: "text", required: true, placeholder: "Enter bundle name", span: 2 },
      { id: "catalog", label: "Catalog", type: "select", options: ["Enterprise Catalog", "SMB Catalog", "Partner Catalog"] },
      { id: "category", label: "Category", type: "select", options: ["Software", "Hardware", "Services", "Support", "Other"] },
      { id: "bundleType", label: "Bundle Type", type: "select", options: ["Static", "Dynamic", "Configurable"] },
    ],
  },
  {
    id: "configuration",
    label: "Configuration",
    icon: "sliders",
    fields: [
      { id: "minQuantity", label: "Min Quantity", type: "number", placeholder: "1" },
      { id: "maxQuantity", label: "Max Quantity", type: "number", placeholder: "100" },
      { id: "allowCustomConfig", label: "Allow Custom Config", type: "select", options: ["Yes", "No"] },
      { id: "isConfigurable", label: "Is Configurable", type: "select", options: ["Yes", "No"] },
    ],
  },
  {
    id: "pricing",
    label: "Pricing",
    icon: "dollar-sign",
    fields: [
      { id: "listPrice", label: "List Price", type: "currency", placeholder: "0.00" },
      { id: "pricingMethod", label: "Pricing Method", type: "select", options: ["List", "Cost Plus", "Custom"] },
      { id: "discountType", label: "Discount Type", type: "select", options: ["Flat", "Percentage", "None"] },
    ],
  },
  {
    id: "description",
    label: "Description",
    icon: "file-text",
    fields: [
      { id: "description", label: "Description", type: "textarea", placeholder: "Enter bundle description...", span: 2 },
      { id: "notes", label: "Notes", type: "textarea", placeholder: "Enter additional notes...", span: 2 },
    ],
  },
];

const DEFAULT_FORM: SectionDef[] = [
  {
    id: "basic",
    label: "Basic Information",
    icon: "file-text",
    fields: [
      { id: "name", label: "Name", type: "text", required: true, placeholder: "Enter name", span: 2 },
      { id: "status", label: "Status", type: "select", options: ["Active", "Inactive", "Draft"] },
      { id: "owner", label: "Owner", type: "text", placeholder: "Search users..." },
      { id: "description", label: "Description", type: "textarea", placeholder: "Enter description...", span: 2 },
    ],
  },
  {
    id: "details",
    label: "Details",
    icon: "info",
    fields: [
      { id: "notes", label: "Notes", type: "textarea", placeholder: "Enter notes...", span: 2 },
    ],
  },
];

const DATA_GROUPS: DataGroup[] = [
  {
    id: "crm",
    label: "Core CRM",
    icon: "users",
    color: "#00D4FF",
    items: [
      {
        id: "leads",
        label: "Leads",
        icon: "user-plus",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "89",
        color: "#00D4FF",
        stats: [
          { label: "Total", value: "89" },
          { label: "Unowned", value: "14" },
          { label: "Converted", value: "23" },
          { label: "Hot", value: "11" },
        ],
        actions: [
          { id: "create-lead", title: "Create Lead", desc: "Add a new lead record", icon: "plus", accent: "#00D4FF", workflow: "create" },
          { id: "import-leads", title: "Import Leads", desc: "Bulk import from CSV or Excel", icon: "upload", accent: "#3AABFF", workflow: "import" },
          { id: "lead-history", title: "Lead History", desc: "Every lead in the org — search, view and edit", icon: "clock", accent: "#60B8FF", workflow: "history" },
          { id: "convert-lead", title: "Convert Lead", desc: "Pick leads to convert into Account, Contact and Opportunity", icon: "arrow-right", accent: "#00D4FF", workflow: "convert" },
        ],
        form: LEAD_FORM,
        sfApiName: "Lead",
        fieldMap: crmFieldMap("leads"),
      },
      {
        id: "accounts",
        label: "Accounts",
        icon: "building",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "247",
        color: "#00D4FF",
        stats: [
          { label: "Total", value: "247" },
          { label: "Active", value: "198" },
          { label: "New 30d", value: "12" },
          { label: "Pipeline", value: "$24.5M" },
        ],
        actions: [
          { id: "create-account", title: "Create Account", desc: "Add a new account record", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "import-accounts", title: "Import Accounts", desc: "Bulk import from CSV or Excel", icon: "upload", accent: "#3AABFF", workflow: "import" },
          { id: "account-history", title: "Account History", desc: "Every account in the org — search, view and edit", icon: "clock", accent: "#60B8FF", workflow: "history" },
          { id: "relationship-map", title: "Relationship Map", desc: "An account's contacts, opportunities, quotes, orders, cases and parent/child accounts", icon: "git-branch", accent: "#00D4FF", workflow: "relationships" },
        ],
        form: ACCOUNT_FORM,
        sfApiName: "Account",
        fieldMap: crmFieldMap("accounts"),
      },
      {
        id: "contacts",
        label: "Contacts",
        icon: "users",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "1.2k",
        color: "#00D4FF",
        stats: [
          { label: "Total", value: "1284" },
          { label: "Active", value: "1156" },
          { label: "New 30d", value: "34" },
          { label: "Open Tasks", value: "89" },
        ],
        actions: [
          { id: "create-contact", title: "Create Contact", desc: "Add a new contact record", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "import-contacts", title: "Import Contacts", desc: "Bulk import from CSV or Excel", icon: "upload", accent: "#3AABFF", workflow: "import" },
          { id: "contact-history", title: "Contact History", desc: "Every contact in the org — search, view and edit", icon: "clock", accent: "#60B8FF", workflow: "history" },
          { id: "relationship-map", title: "Relationship Map", desc: "A contact's account, manager, direct reports, opportunity roles and cases", icon: "git-branch", accent: "#00D4FF", workflow: "relationships" },
        ],
        form: CONTACT_FORM,
        sfApiName: "Contact",
        fieldMap: crmFieldMap("contacts"),
      },
      {
        id: "opportunities",
        label: "Opportunities",
        icon: "trending-up",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "67",
        color: "#00D4FF",
        stats: [
          { label: "Total", value: "67" },
          { label: "Open", value: "54" },
          { label: "Closed Won", value: "8" },
          { label: "Value", value: "$3.2M" },
        ],
        actions: [
          { id: "create-opportunity", title: "Create Opportunity", desc: "Add a new opportunity", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "import-opportunities", title: "Import Opportunities", desc: "Bulk import from CSV or Excel", icon: "upload", accent: "#3AABFF", workflow: "import" },
          { id: "opportunity-history", title: "Opportunity History", desc: "Every opportunity in the org, newest first — search, view and edit", icon: "clock", accent: "#60B8FF", workflow: "history" },
        ],
        form: OPPORTUNITY_FORM,
        sfApiName: "Opportunity",
        fieldMap: crmFieldMap("opportunities"),
      },
      {
        id: "products",
        label: "Products",
        icon: "package",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "312",
        color: "#00D4FF",
        stats: [
          { label: "Total", value: "312" },
          { label: "Active", value: "289" },
          { label: "Bundles", value: "47" },
          { label: "Categories", value: "18" },
        ],
        actions: [
          { id: "create-product", title: "Create Product", desc: "Add a new product", icon: "plus", accent: "#00D4FF", workflow: "create" },
          { id: "bulk-import", title: "Bulk Import", desc: "Import products from file", icon: "upload", accent: "#3AABFF", badge: "AI" },
          { id: "price-update", title: "Price Update", desc: "Update product pricing", icon: "dollar-sign", accent: "#00D4FF" },
          { id: "clone-product", title: "Clone Product", desc: "Duplicate a product", icon: "copy", accent: "#00D4FF" },
          { id: "catalog-view", title: "Catalog View", desc: "Browse product catalog", icon: "layers", accent: "#3AABFF" },
        ],
      },
      {
        id: "quotes",
        label: "Quotes",
        icon: "file-text",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "78",
        color: "#00D4FF",
        stats: [
          { label: "Open", value: "78" },
          { label: "Won", value: "34" },
          { label: "Draft", value: "12" },
          { label: "Value", value: "$1.8M" },
        ],
        actions: [
          { id: "create-quote", title: "Create Quote", desc: "Add a new quote", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "generate-pdf", title: "Generate PDF", desc: "Export quote as PDF", icon: "download", accent: "#3AABFF" },
          { id: "send-to-customer", title: "Send to Customer", desc: "Email quote to customer", icon: "send", accent: "#00D4FF" },
          { id: "ai-pricing", title: "AI Pricing", desc: "Get AI pricing recommendations", icon: "sparkles", accent: "#60B8FF", badge: "AI" },
          { id: "analytics", title: "Analytics", desc: "View quote analytics", icon: "bar-chart", accent: "#00D4FF" },
        ],
      },
      {
        id: "orders",
        label: "Orders",
        icon: "shopping-cart",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "156",
        color: "#00D4FF",
        stats: [
          { label: "Total", value: "156" },
          { label: "Active", value: "142" },
          { label: "New 30d", value: "8" },
          { label: "Value", value: "$4.2M" },
        ],
        actions: [
          { id: "create-order", title: "Create Order", desc: "Add a new order", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "amend-order", title: "Amend Order", desc: "Modify an existing order", icon: "edit", accent: "#3AABFF", workflow: "create" },
          { id: "renew-subscription", title: "Renew Subscription", desc: "Renew expiring subscriptions", icon: "refresh", accent: "#00D4FF", workflow: "create" },
          { id: "billing-insights", title: "Billing Insights", desc: "AI billing analysis", icon: "dollar-sign", accent: "#60B8FF", badge: "AI" },
          { id: "payment-track", title: "Payment Track", desc: "Track payment status", icon: "credit-card", accent: "#00D4FF" },
          { id: "order-analytics", title: "Order Analytics", desc: "Analyze order trends", icon: "bar-chart", accent: "#00D4FF", badge: "AI" },
        ],
        form: ORDER_FORM,
        sfApiName: "Order",
        fieldMap: {
          orderDate: "EffectiveDate", status: "Status",
        },
      },
      {
        id: "contracts",
        label: "Contracts",
        icon: "file-contract",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "42",
        color: "#00D4FF",
        stats: [
          { label: "Active", value: "42" },
          { label: "Expiring 30d", value: "7" },
          { label: "Amended", value: "5" },
          { label: "Value", value: "$8.1M" },
        ],
        actions: [
          { id: "create-contract", title: "Create Contract", desc: "Add a new contract", icon: "plus", accent: "#00D4FF", workflow: "create" },
          { id: "amend-contract", title: "Amend Contract", desc: "Modify an existing contract", icon: "edit", accent: "#3AABFF" },
          { id: "renew-contract", title: "Renew Contract", desc: "Renew expiring contracts", icon: "refresh", accent: "#00D4FF" },
          { id: "expiry-alerts", title: "Expiry Alerts", desc: "AI-powered expiry notifications", icon: "alert", accent: "#60B8FF", badge: "AI" },
          { id: "analytics", title: "Analytics", desc: "View contract analytics", icon: "bar-chart", accent: "#00D4FF" },
        ],
      },
      {
        id: "cases",
        label: "Cases",
        icon: "life-buoy",
        groupId: "crm",
        groupLabel: "Core CRM",
        badge: "34",
        color: "#00D4FF",
        stats: [
          { label: "Open", value: "34" },
          { label: "Critical", value: "5" },
          { label: "SLA Breach", value: "2" },
          { label: "Avg", value: "1.4d" },
        ],
        actions: [
          { id: "create-case", title: "Create Case", desc: "Add a new support case", icon: "plus", accent: "#3AABFF", workflow: "create" },
          { id: "import-cases", title: "Import Cases", desc: "Bulk import from CSV or Excel", icon: "upload", accent: "#3AABFF", workflow: "import" },
          { id: "case-history", title: "Case History", desc: "Every case in the org — search, view and edit", icon: "clock", accent: "#60B8FF", workflow: "history" },
          { id: "escalate", title: "Escalate", desc: "Set open cases to Escalated (and High priority)", icon: "alert", accent: "#E84444", workflow: "escalate" },
          { id: "bulk-assign", title: "Bulk Assign", desc: "Assign open cases to a user or a Case queue", icon: "users", accent: "#3AABFF", workflow: "assign" },
        ],
        form: CASE_FORM,
        sfApiName: "Case",
        fieldMap: crmFieldMap("cases"),
      },
    ],
  },
  {
    id: "revenue",
    label: "Revenue Cloud Core",
    icon: "zap",
    color: "#00D4FF",
    items: [
      // Revenue Cloud Core Dashboard (components/data/revenue-core/RevenueCoreDashboard) — counts come live from the org.
      {
        id: "revenue-core",
        label: "Revenue Cloud Core Dashboard",
        icon: "bar-chart",
        groupId: "revenue",
        groupLabel: "Revenue Cloud Core",
        color: "#00D4FF",
        stats: [],
        actions: [],
      },
      {
        id: "attributes",
        label: "Attributes",
        icon: "sliders",
        groupId: "revenue",
        groupLabel: "Revenue Cloud Core",
        badge: "89",
        color: "#00D4FF",
        stats: [
          { label: "Attributes", value: "89" },
          { label: "Types", value: "12" },
          { label: "Picklists", value: "34" },
          { label: "Deployed", value: "87" },
        ],
        actions: [
          { id: "create-attribute", title: "Create Attribute", desc: "Add a new attribute", icon: "plus", accent: "#3AABFF", workflow: "create" },
          { id: "bulk-import", title: "Bulk Import", desc: "Import attributes from file", icon: "upload", accent: "#00D4FF", badge: "AI" },
          { id: "attribute-groups", title: "Attribute Groups", desc: "Organize attributes into groups", icon: "layers", accent: "#00D4FF" },
          { id: "deploy", title: "Deploy", desc: "Deploy attributes to production", icon: "rocket", accent: "#00D4FF" },
        ],
      },
      // Catalogs / Categories use the Core CRM engine (lib/crm): Salesforce ProductCatalog / ProductCategory, live counts,
      // AI prompt → form → Preview Record → Create Record → created screen, CSV/Excel import.
      {
        id: "catalogs",
        label: "Catalogs",
        icon: "layers",
        groupId: "revenue",
        groupLabel: "Revenue Cloud Core",
        color: "#00D4FF",
        stats: [],
        actions: [
          { id: "create-catalog", title: "Create Catalog", desc: "Add a new product catalog (ProductCatalog)", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "import-catalogs", title: "Import Catalogs", desc: "Bulk import from CSV or Excel", icon: "upload", accent: "#3AABFF", workflow: "import" },
        ],
        form: CATALOG_FORM,
        sfApiName: "ProductCatalog",
        fieldMap: crmFieldMap("catalogs"),
      },
      {
        id: "categories",
        label: "Categories",
        icon: "git-branch",
        groupId: "revenue",
        groupLabel: "Revenue Cloud Core",
        color: "#00D4FF",
        stats: [],
        actions: [
          { id: "create-category", title: "Create Category", desc: "Add a category or sub-category to a catalog (ProductCategory)", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "import-categories", title: "Import Categories", desc: "Bulk import from CSV or Excel", icon: "upload", accent: "#3AABFF", workflow: "import" },
        ],
        form: CATEGORY_FORM,
        sfApiName: "ProductCategory",
        fieldMap: crmFieldMap("categories"),
      },
      {
        id: "bundles",
        label: "Bundles",
        icon: "package",
        groupId: "revenue",
        groupLabel: "Revenue Cloud Core",
        badge: "47",
        color: "#00D4FF",
        stats: [
          { label: "Bundles", value: "47" },
          { label: "Active", value: "44" },
          { label: "Components", value: "218" },
          { label: "Deployed", value: "42" },
        ],
        actions: [
          { id: "create-bundle", title: "Create Bundle", desc: "Add a new product bundle", icon: "plus", accent: "#00D4FF", badge: "AI", workflow: "create" },
          { id: "configure-components", title: "Configure Components", desc: "Set up bundle components", icon: "sliders", accent: "#00D4FF" },
          { id: "pricing-rules", title: "Pricing Rules", desc: "Configure bundle pricing", icon: "zap", accent: "#60B8FF" },
          { id: "clone-bundle", title: "Clone Bundle", desc: "Duplicate a bundle", icon: "copy", accent: "#00D4FF" },
          { id: "deploy-bundle", title: "Deploy Bundle", desc: "Deploy bundle to production", icon: "rocket", accent: "#00D4FF" },
          { id: "bundle-analytics", title: "Bundle Analytics", desc: "AI-powered bundle insights", icon: "bar-chart", accent: "#00D4FF", badge: "AI" },
        ],
        form: BUNDLE_FORM,
      },
      {
        id: "pricing-rules",
        label: "Pricing Rules",
        icon: "zap",
        groupId: "revenue",
        groupLabel: "Revenue Cloud Core",
        badge: "34",
        color: "#00D4FF",
        stats: [
          { label: "Rules", value: "34" },
          { label: "Active", value: "28" },
          { label: "Overrides", value: "6" },
          { label: "Applied 7d", value: "1.4k" },
        ],
        actions: [
          { id: "create-rule", title: "Create Rule", desc: "Add a new pricing rule", icon: "plus", accent: "#60B8FF", badge: "AI", workflow: "create" },
          { id: "test-rule", title: "Test Rule", desc: "Test pricing rule logic", icon: "bolt", accent: "#00D4FF" },
          { id: "bulk-toggle", title: "Bulk Toggle", desc: "Enable or disable rules in bulk", icon: "toggle", accent: "#60B8FF" },
          { id: "rule-analytics", title: "Rule Analytics", desc: "Analyze pricing rule performance", icon: "bar-chart", accent: "#3AABFF", badge: "AI" },
          { id: "deploy-rules", title: "Deploy Rules", desc: "Deploy rules to production", icon: "rocket", accent: "#00D4FF" },
        ],
      },
    ],
  },
  // Usage Management (under Revenue Cloud Core) — one workspace (components/data/usage/UsageWorkspace); every item opens it at that
  // page. Objects, counts and records come live from the connected org (/api/usage/*, /api/billing/um-*), so no static numbers here.
  {
    id: "usage",
    label: "Usage Management",
    icon: "activity",
    color: "#00D4FF",
    items: USAGE_SECTIONS.map(s => ({
      id: s.id === "home" ? "usage-management" : `usage-${s.id}`,
      label: s.id === "home" ? "Usage Management Home" : s.label,
      icon: s.icon,
      usageSection: s.id,
      groupId: "usage",
      groupLabel: "Usage Management",
      color: "#00D4FF",
      stats: [],
      actions: [],
    })),
  },
  // Dynamic Revenue Orchestrator (Revenue Cloud Advanced) — one workspace (components/data/dro/DroWorkspace); every item opens it at
  // that page. Objects, counts, plans and steps come live from the connected org (/api/dro/*, /api/billing/dro-*).
  {
    id: "dro",
    label: "Dynamic Revenue Orchestrator",
    icon: "git-branch",
    color: "#7C83FF",
    items: DRO_SECTIONS.map(s => ({
      id: s.id === "home" ? "dro" : `dro-${s.id}`,
      label: s.id === "home" ? "DRO Dashboard" : s.label,
      icon: s.icon,
      droSection: s.id,
      groupId: "dro",
      groupLabel: "Dynamic Revenue Orchestrator",
      color: "#7C83FF",
      stats: [],
      actions: [],
    })),
  },
  // Revenue Cloud Billing — one grouped workspace (components/data/billing/BillingWorkspace).
  // Every item opens the same workspace, pre-navigated to its module; stats/actions come live
  // from the connected org inside the workspace, so these entries carry no static numbers.
  {
    id: "billing",
    label: "Revenue Cloud Billing",
    icon: "credit-card",
    color: "#00D4FF",
    items: ([
      { id: "billing", label: "Billing Overview", icon: "credit-card", billingModule: null },
      { id: "billing-policies", label: "Billing Policies", icon: "shield", billingModule: "billing-policies" },
      { id: "billing-treatments", label: "Billing Treatments", icon: "layers", billingModule: "billing-treatments" },
      { id: "billing-treatment-items", label: "Treatment Items", icon: "list", billingModule: "billing-treatment-items" },
      { id: "billing-usage-resources", label: "Usage Resources", icon: "zap", billingModule: "usage-resources" },
      { id: "billing-units-of-measure", label: "Units of Measure", icon: "sliders", billingModule: "units-of-measure" },
      { id: "billing-aggregation-policies", label: "Aggregation Policies", icon: "bar-chart", billingModule: "usage-aggregation-policies" },
      { id: "billing-rates", label: "Rates", icon: "table", billingModule: "rate-cards" },
      { id: "billing-schedules", label: "Billing Schedules", icon: "calendar", billingModule: "billing-schedules" },
      { id: "billing-invoices", label: "Invoices", icon: "file-text", billingModule: "invoices" },
      { id: "billing-payments", label: "Payments", icon: "credit-card", billingModule: "payments" },
      { id: "billing-credit-memos", label: "Credit Memos", icon: "file-text", billingModule: "credit-memos" },
      { id: "billing-debit-memos", label: "Debit Memos", icon: "file-text", billingModule: "debit-memos" },
    ] as const).map(item => ({
      ...item,
      groupId: "billing",
      groupLabel: "Revenue Cloud Billing",
      color: "#00D4FF",
      stats: [],
      actions: [],
    })),
  },
  // Taxes — one workspace (components/data/taxes/TaxesWorkspace) over the org's verified tax objects; every item opens it at
  // that view. Counts and capabilities come live from the connected org, so these entries carry no static numbers.
  {
    id: "taxes",
    label: "Taxes",
    icon: "dollar-sign",
    color: "#00D4FF",
    items: ([
      { id: "taxes", label: "Taxes Dashboard", icon: "dollar-sign", taxesView: null },
      { id: "taxes-geo-countries", label: "Geography · Geo Countries", icon: "globe", taxesView: "geo-countries" },
      { id: "taxes-geo-states", label: "Geography · Geo States", icon: "map-pin", taxesView: "geo-states" },
      { id: "taxes-engines", label: "Tax Engines", icon: "cpu", taxesView: "tax-engines" },
      { id: "taxes-policies", label: "Tax Policies", icon: "shield", taxesView: "tax-policies" },
      { id: "taxes-treatments", label: "Tax Treatments", icon: "layers", taxesView: "tax-treatments" },
      { id: "taxes-treatment-items", label: "Tax Treatment Items", icon: "list", taxesView: "tax-treatment-items" },
      { id: "taxes-rates", label: "Tax Rates", icon: "bar-chart", taxesView: "tax-rates" },
      { id: "taxes-calculation", label: "Calculation", icon: "check-circle", taxesView: "calculation" },
      { id: "taxes-readiness", label: "Engine Readiness", icon: "activity", taxesView: "readiness" },
    ] as const).map(item => ({
      ...item,
      groupId: "taxes",
      groupLabel: "Taxes",
      color: "#00D4FF",
      stats: [],
      actions: [],
    })),
  },
  // RAMP — one workspace (components/data/ramp/RampWorkspace); every item opens it at that view. Capabilities, counts and
  // records come live from the connected org (/api/ramp/*), so these entries carry no static numbers.
  {
    id: "ramp",
    label: "RAMP",
    icon: "trending-up",
    color: "#00D4FF",
    items: ([
      { id: "ramp", label: "RAMP Dashboard", icon: "trending-up", rampView: "home" },
      { id: "ramp-product-setup", label: "Product Ramp Setup", icon: "package", rampView: "product-setup" },
      { id: "ramp-schedules", label: "Ramp Schedules", icon: "calendar", rampView: "schedules" },
      { id: "ramp-deals", label: "Ramp Deals", icon: "trending-up", rampView: "deals" },
      { id: "ramp-group-deals", label: "Group Ramp Deals", icon: "layers", rampView: "group-deals" },
      { id: "ramp-executions", label: "Ramp Execution Center", icon: "activity", rampView: "executions" },
      { id: "ramp-history", label: "Ramp History", icon: "clock", rampView: "history" },
    ] as const).map(item => ({
      ...item,
      groupId: "ramp",
      groupLabel: "RAMP",
      color: "#00D4FF",
      stats: [],
      actions: [],
    })),
  },
  // Asset Lifecycle — Assets, Amendments, Renewals and Cancellations as one workspace
  // (components/data/assetLifecycle/AssetLifecycleWorkspace); every count and record comes live from the connected org
  // (/api/assets/*, /api/asset-lifecycle/*), so these entries carry no static numbers.
  {
    id: "lifecycle",
    label: "Asset Lifecycle",
    icon: "archive",
    color: "#3AABFF",
    items: ([
      { id: "assets", label: "Assets", icon: "archive", lifecycleSection: "assets" },
      { id: "amendments", label: "Amendments", icon: "edit", lifecycleSection: "amend" },
      { id: "renewals", label: "Renewals", icon: "refresh", lifecycleSection: "renew" },
      { id: "cancellations", label: "Cancellations", icon: "x", lifecycleSection: "cancel" },
    ] as const).map(item => ({
      ...item,
      groupId: "lifecycle",
      groupLabel: "Asset Lifecycle",
      color: "#3AABFF",
      stats: [],
      actions: [],
    })),
  },
];

const ALL_OBJECTS: DataObject[] = DATA_GROUPS.flatMap(g => g.items);

/** Live sidebar badges (record counts from Salesforce) for Core CRM items, keyed by item id — overrides the static badge. */
const LiveBadgeContext = createContext<Record<string, string>>({});

const AI_EXAMPLES = [
  "Create an account Acme Health in Healthcare, phone 212-555-0199...",
  "New hot lead Jane Smith from Globex, email jane@globex.com...",
  "Opportunity for Acme Corp worth $120k closing end of quarter...",
  "High priority case for Acme Corp about login failures...",
  "Contact John Doe at Acme Corp, title CFO, email john@acme.com...",
  "Show all contracts expiring in 30 days...",
  "Generate enterprise bundle orders for tech companies...",
  "Identify at-risk renewals with low engagement scores...",
  "Create renewal orders for all subscriptions due next month...",
];

// ─────────────────────────────────────────────────────────────────────────────
// NAVBAR
// ─────────────────────────────────────────────────────────────────────────────
function NavBar({ session, isDark, onSignOut }: { session: SessionData; isDark: boolean; onSignOut: () => void }) {
  const router = useRouter();
  const { setTheme, resolvedTheme } = useTheme();
  const isProduction = session.environment === "production";
  const name = session.displayName?.split(" ")[0] ?? session.username?.split("@")[0] ?? "User";
  const border = isDark ? "1px solid rgba(0,212,255,0.1)" : "1px solid rgba(0,71,171,0.18)";

  return (
    <div
      className="flex items-center justify-between px-4 h-14 shrink-0 z-20"
      style={{
        background: isDark ? "rgba(1,9,24,0.88)" : "rgba(228,238,255,0.95)",
        backdropFilter: "blur(16px)",
        WebkitBackdropFilter: "blur(16px)",
        borderBottom: isDark ? "1px solid rgba(0,212,255,0.1)" : "1px solid rgba(0,71,171,0.18)",
      }}
    >
      <div className="flex items-center gap-3">
        <motion.button
          onClick={() => router.push("/dashboard")}
          className="flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-lg cursor-pointer"
          style={{ color: isDark ? "rgba(90,122,154,0.8)" : "rgba(0,31,91,0.76)", background: "transparent", border }}
          whileHover={{ background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.10)" }}
          whileTap={{ scale: 0.96 }}
        >
          <Ic n="chevron-left" s={12} />
          Home
        </motion.button>
        <div className="h-4 w-px" style={{ background: isDark ? "rgba(0,212,255,0.12)" : "rgba(0,71,171,0.20)" }} />
        <div className="flex items-center gap-2">
          <Image
            src="/omnion.png"
            alt="Omnion"
            width={24}
            height={24}
            style={{ borderRadius: 4, filter: isDark ? "drop-shadow(0 0 6px rgba(0,212,255,0.5))" : "drop-shadow(0 0 4px rgba(0,71,171,0.3))" }}
          />
          <div>
            <span className="text-[13px] font-bold" style={{ color: isDark ? "white" : "#001F5B", letterSpacing: "-0.02em" }}>
              Data Omnion
            </span>
            <span className="text-[10px] ml-2 font-mono" style={{ color: "rgba(0,212,255,0.5)" }}>OMNI-DATA</span>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div
          className="hidden sm:flex items-center gap-1.5 px-2 py-1 rounded-full text-[10px] font-medium"
          style={{
            background: isProduction ? "rgba(0,200,117,0.10)" : "rgba(0,212,255,0.10)",
            border: `1px solid ${isProduction ? "rgba(0,200,117,0.22)" : "rgba(0,212,255,0.22)"}`,
            color: isProduction ? "#00C875" : "#00D4FF",
          }}
        >
          <motion.span
            className="w-1.5 h-1.5 rounded-full"
            style={{ background: isProduction ? "#00C875" : "#00D4FF" }}
            animate={{ opacity: [1, 0.3, 1] }}
            transition={{ duration: 2, repeat: Infinity }}
          />
          {isProduction ? "Production" : "Sandbox"}
        </div>

        <NotificationBell isDark={isDark} />

        <motion.button
          onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer"
          style={{ color: isDark ? "rgba(90,122,154,0.7)" : "rgba(0,31,91,0.70)", border }}
          whileHover={{ background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.10)" }}
          whileTap={{ scale: 0.93 }}
        >
          <Ic n={isDark ? "sun" : "moon"} s={13} />
        </motion.button>

        <div className="hidden sm:flex items-center gap-1.5">
          <div
            className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold"
            style={{ background: "linear-gradient(135deg, #1E90FF, #00D4FF)", color: "rgba(0,10,20,0.9)" }}
          >
            {name.charAt(0).toUpperCase()}
          </div>
          <span className="text-[11px]" style={{ color: isDark ? "rgba(140,170,200,0.7)" : "rgba(0,15,55,0.82)" }}>{name}</span>
        </div>

        <motion.button
          onClick={onSignOut}
          className="text-[10px] font-medium px-2.5 py-1.5 rounded-lg cursor-pointer flex items-center gap-1"
          style={{ color: isDark ? "rgba(90,122,154,0.6)" : "rgba(0,31,91,0.66)", border, background: "transparent" }}
          whileHover={{ background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.09)" }}
          whileTap={{ scale: 0.97 }}
        >
          <Ic n="x" s={11} />
          Sign out
        </motion.button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SIDEBAR
// ─────────────────────────────────────────────────────────────────────────────
function SidebarItem({
  obj, isDark, selected, onSelect, collapsed,
}: { obj: DataObject; isDark: boolean; selected: boolean; onSelect: () => void; collapsed: boolean }) {
  const rgb = hexToRgb(obj.color);
  // Core CRM items show their live Salesforce count (never the static placeholder).
  const liveBadges = useContext(LiveBadgeContext);
  const badge = liveBadges[obj.id] ?? (isCrmObjectId(obj.id) ? null : obj.badge);
  return (
    <motion.button
      onClick={onSelect}
      title={collapsed ? obj.label : undefined}
      className={`w-full text-left flex items-center gap-2 rounded-lg mb-0.5 cursor-pointer relative ${collapsed ? "justify-center px-0 py-2" : "px-2.5 py-1.5"}`}
      style={{
        background: selected
          ? isDark ? `rgba(${rgb},0.12)` : `rgba(${rgb},0.09)`
          : "transparent",
        color: selected ? obj.color : isDark ? "rgba(140,170,210,0.7)" : "rgba(0,15,55,0.82)",
        borderLeft: !collapsed && selected ? `2px solid ${obj.color}` : "2px solid transparent",
        transition: "background 0.18s, color 0.18s",
      }}
      whileHover={{
        background: selected
          ? isDark ? `rgba(${rgb},0.15)` : `rgba(${rgb},0.12)`
          : isDark ? "rgba(0,212,255,0.05)" : "rgba(0,71,171,0.09)",
      }}
      whileTap={{ scale: 0.98 }}
    >
      <span style={{ opacity: selected ? 1 : 0.65, flexShrink: 0 }}><Ic n={obj.icon} s={14} /></span>
      {!collapsed && (
        <>
          <span className="flex-1 text-[12px] font-medium truncate">{obj.label}</span>
          {badge && (
            <span
              className="text-[9px] px-1.5 py-0.5 rounded-full font-medium"
              style={{
                background: selected ? `rgba(${rgb},0.18)` : isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.12)",
                color: selected ? obj.color : isDark ? "rgba(0,212,255,0.5)" : "rgba(0,71,171,0.70)",
              }}
            >
              {badge}
            </span>
          )}
        </>
      )}
    </motion.button>
  );
}

function SidebarGroupSection({
  group, isDark, selectedId, onSelect, collapsed, openGroups, onToggleGroup,
}: {
  group: DataGroup; isDark: boolean; selectedId: string; onSelect: (id: string) => void;
  collapsed: boolean; openGroups: Record<string, boolean>; onToggleGroup: (id: string) => void;
}) {
  const isOpen = openGroups[group.id] ?? true;
  const borderColor = isDark ? "rgba(0,212,255,0.07)" : "rgba(0,71,171,0.12)";

  if (collapsed) {
    return (
      <div className="py-1">
        <div className="h-px mx-2 my-1" style={{ background: borderColor }} />
        {group.items.map(obj => (
          <SidebarItem key={obj.id} obj={obj} isDark={isDark} selected={selectedId === obj.id} onSelect={() => onSelect(obj.id)} collapsed />
        ))}
      </div>
    );
  }

  return (
    <div className="py-1">
      <button
        onClick={() => onToggleGroup(group.id)}
        className="w-full flex items-center gap-2 px-3 py-1.5 cursor-pointer"
        style={{ color: isDark ? "rgba(90,122,154,0.55)" : "rgba(0,31,91,0.62)" }}
      >
        <span style={{ color: group.color, opacity: 0.7 }}><Ic n={group.icon} s={12} /></span>
        <span className="flex-1 text-[10px] font-semibold tracking-wide uppercase">{group.label}</span>
        <motion.span animate={{ rotate: isOpen ? 0 : -90 }} transition={{ duration: 0.2 }}>
          <Ic n="chevron-down" s={11} />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: "easeInOut" }}
            className="overflow-hidden px-2"
          >
            {group.items.map(obj => (
              <SidebarItem key={obj.id} obj={obj} isDark={isDark} selected={selectedId === obj.id} onSelect={() => onSelect(obj.id)} collapsed={false} />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Sidebar({
  isDark, selectedId, onSelect, collapsed, onToggle,
}: { isDark: boolean; selectedId: string; onSelect: (id: string) => void; collapsed: boolean; onToggle: () => void }) {
  const [search, setSearch] = useState("");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(
    Object.fromEntries(DATA_GROUPS.map(g => [g.id, true]))
  );

  const filtered = useMemo(() => {
    if (!search.trim()) return null;
    const q = search.toLowerCase();
    return ALL_OBJECTS.filter(o => o.label.toLowerCase().includes(q) || o.groupLabel.toLowerCase().includes(q));
  }, [search]);

  const borderColor = isDark ? "rgba(0,212,255,0.1)" : "rgba(0,71,171,0.18)";

  return (
    <motion.div
      animate={{ width: collapsed ? 52 : 252 }}
      transition={{ type: "spring", stiffness: 340, damping: 34 }}
      className="shrink-0 flex flex-col h-full overflow-hidden relative"
      style={{ background: isDark ? "rgba(0,5,14,0.72)" : "rgba(216,228,247,0.97)", borderRight: `1px solid ${borderColor}` }}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2.5 shrink-0" style={{ borderBottom: `1px solid ${borderColor}` }}>
        <AnimatePresence>
          {!collapsed && (
            <motion.span
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}
              className="text-[10px] font-medium tracking-widest uppercase"
              style={{ color: isDark ? "rgba(0,212,255,0.45)" : "rgba(0,71,171,0.66)" }}
            >
              CRM Objects
            </motion.span>
          )}
        </AnimatePresence>
        <motion.button
          onClick={onToggle}
          className="w-6 h-6 rounded-md flex items-center justify-center cursor-pointer"
          style={{ color: isDark ? "rgba(90,122,154,0.6)" : "rgba(0,31,91,0.62)", marginLeft: collapsed ? "auto" : 0 }}
          whileHover={{ background: isDark ? "rgba(0,212,255,0.08)" : "rgba(0,71,171,0.12)" }}
          whileTap={{ scale: 0.9 }}
        >
          <Ic n="panel-left" s={14} />
        </motion.button>
      </div>

      {/* Search */}
      <AnimatePresence>
        {!collapsed && (
          <motion.div
            initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
            className="px-3 py-2 shrink-0"
            style={{ borderBottom: `1px solid ${borderColor}` }}
          >
            <div
              className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg"
              style={{ background: isDark ? "rgba(0,212,255,0.05)" : "rgba(0,71,171,0.09)", border: isDark ? "1px solid rgba(0,212,255,0.12)" : "1px solid rgba(0,71,171,0.20)" }}
            >
              <span style={{ color: isDark ? "rgba(90,122,154,0.5)" : "rgba(0,31,91,0.58)" }}><Ic n="search" s={12} /></span>
              <input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search objects…"
                className="flex-1 bg-transparent outline-none text-[12px]"
                style={{ color: isDark ? "rgba(180,210,240,0.85)" : "rgba(0,31,91,0.8)" }}
              />
              {search && (
                <button onClick={() => setSearch("")} style={{ color: isDark ? "rgba(90,122,154,0.5)" : "rgba(0,31,91,0.56)" }}>
                  <Ic n="x" s={11} />
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* List */}
      <div className="flex-1 overflow-y-auto" style={{ scrollbarWidth: "none" }}>
        <AnimatePresence mode="wait">
          {!collapsed ? (
            <motion.div key="expanded" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
              {filtered ? (
                <div className="py-2 px-2">
                  {filtered.length === 0 ? (
                    <p className="text-[11px] px-2 py-3" style={{ color: isDark ? "rgba(90,122,154,0.5)" : "rgba(0,31,91,0.58)" }}>No results</p>
                  ) : (
                    filtered.map(obj => (
                      <SidebarItem key={obj.id} obj={obj} isDark={isDark} selected={selectedId === obj.id} onSelect={() => onSelect(obj.id)} collapsed={false} />
                    ))
                  )}
                </div>
              ) : (
                DATA_GROUPS.map(group => (
                  <SidebarGroupSection
                    key={group.id} group={group} isDark={isDark} selectedId={selectedId}
                    onSelect={onSelect} collapsed={false} openGroups={openGroups}
                    onToggleGroup={id => setOpenGroups(prev => ({ ...prev, [id]: !prev[id] }))}
                  />
                ))
              )}
            </motion.div>
          ) : (
            <motion.div key="collapsed" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} className="py-2 flex flex-col items-center gap-1">
              {ALL_OBJECTS.map(obj => (
                <SidebarItem key={obj.id} obj={obj} isDark={isDark} selected={selectedId === obj.id} onSelect={() => onSelect(obj.id)} collapsed />
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// AI COMMAND BAR
// ─────────────────────────────────────────────────────────────────────────────
function AICommandBar({ isDark, value, onChange, onSubmit, busy = false }: {
  isDark: boolean; value: string; onChange: (v: string) => void; onSubmit: () => void; busy?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [phIdx, setPhIdx] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    intervalRef.current = setInterval(() => setPhIdx(p => (p + 1) % AI_EXAMPLES.length), 3600);
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, []);

  return (
    <div
      className="px-5 py-3.5 shrink-0"
      style={{ borderBottom: isDark ? "1px solid rgba(0,212,255,0.07)" : "1px solid rgba(0,71,171,0.12)" }}
    >
      <motion.div
        className="flex items-center gap-3 px-4 py-2.5 rounded-xl"
        animate={{
          borderColor: focused ? "rgba(0,212,255,0.35)" : isDark ? "rgba(0,212,255,0.1)" : "rgba(0,71,171,0.20)",
          boxShadow: focused ? "0 0 0 3px rgba(0,212,255,0.07)" : "none",
        }}
        transition={{ duration: 0.2 }}
        style={{
          background: isDark ? "rgba(0,212,255,0.03)" : "rgba(225,238,255,0.90)",
          border: "1px solid",
          borderColor: isDark ? "rgba(0,212,255,0.1)" : "rgba(0,71,171,0.20)",
          backdropFilter: "blur(8px)",
          WebkitBackdropFilter: "blur(8px)",
        }}
      >
        <motion.span
          animate={{ rotate: focused ? [0, 360] : 0, color: focused ? "#00D4FF" : isDark ? "rgba(0,212,255,0.45)" : "rgba(0,71,171,0.66)" }}
          transition={{ duration: 0.5 }}
        >
          <Ic n="sparkles" s={15} />
        </motion.span>

        <input
          value={value}
          onChange={e => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={e => { if (e.key === "Enter" && value.trim() && !busy) onSubmit(); }}
          className="flex-1 bg-transparent outline-none text-[13px]"
          style={{ color: isDark ? "rgba(200,225,245,0.9)" : "rgba(0,15,45,0.85)" }}
          placeholder={AI_EXAMPLES[phIdx]}
        />

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden sm:flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded" style={{ background: isDark ? "rgba(0,212,255,0.06)" : "rgba(0,71,171,0.10)", color: isDark ? "rgba(0,212,255,0.4)" : "rgba(0,71,171,0.66)" }}>
            <kbd style={{ fontFamily: "monospace" }}>⌘</kbd>
            <kbd style={{ fontFamily: "monospace" }}>K</kbd>
          </span>
          {value.trim() && (
            <motion.button
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              onClick={busy ? undefined : onSubmit}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer"
              style={{ background: "linear-gradient(135deg, #1E90FF 0%, #00D4FF 100%)", color: "rgba(0,10,20,0.9)", opacity: busy ? 0.75 : 1 }}
              whileHover={busy ? {} : { scale: 1.04 }}
              whileTap={busy ? {} : { scale: 0.96 }}
            >
              {busy ? (
                <motion.span animate={{ rotate: 360 }} transition={{ duration: 0.8, repeat: Infinity, ease: "linear" }}><Ic n="refresh" s={12} /></motion.span>
              ) : <Ic n="send" s={12} />}
              {busy ? "Reading…" : "Run"}
            </motion.button>
          )}
        </div>
      </motion.div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PROMPT RESULT BANNER (what the prompt filled, and what still needs a decision)
// ─────────────────────────────────────────────────────────────────────────────
function PromptResultBanner({ result, isDark, onPick, onDismiss }: {
  result: CrmPromptResult; isDark: boolean;
  onPick: (fieldId: string, r: CrmLookupResult) => void; onDismiss: () => void;
}) {
  const filled = Object.keys(result.values).filter(k => !k.endsWith("__id")).length;
  const open = result.lookups.filter(l => l.status !== "resolved");
  const text = isDark ? "rgba(160,190,220,0.8)" : "rgba(0,15,55,0.84)";
  const warn = isDark ? "rgba(255,180,90,0.85)" : "rgba(150,85,0,0.9)";
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl p-4"
      style={{ background: isDark ? "rgba(6,14,28,0.6)" : "rgba(225,238,255,0.90)", border: isDark ? "1px solid rgba(0,212,255,0.18)" : "1px solid rgba(0,212,255,0.25)" }}>
      <div className="flex items-center gap-2 mb-2">
        <span style={{ color: "#1E90FF" }}><Ic n="sparkles" s={14} /></span>
        <span className="text-[11px] font-semibold tracking-widest" style={{ color: "#1E90FF" }}>FILLED FROM YOUR PROMPT</span>
        <span className="text-[10px] font-mono" style={{ color: isDark ? "rgba(0,212,255,0.5)" : "rgba(0,71,171,0.6)" }}>{result.source === "ai" ? "AI" : "built-in parser"} · {filled} fields</span>
        <button type="button" onClick={onDismiss} className="ml-auto text-[10px] cursor-pointer" style={{ color: isDark ? "rgba(120,150,190,0.6)" : "rgba(0,15,55,0.55)" }}>Dismiss</button>
      </div>
      <p className="text-[11.5px] mb-2" style={{ color: text }}>Review every field below — nothing is saved to Salesforce until you preview and click Create Record.</p>
      <div className="flex flex-col gap-1.5 text-[11.5px]">
        {result.lookups.filter(l => l.status === "resolved").map(l => (
          <div key={l.id} className="flex gap-2" style={{ color: text }}><span style={{ color: "#00C875" }}><Ic n="check-circle" s={12} /></span>{l.message}</div>
        ))}
        {open.map(l => (
          <div key={l.id} style={{ color: warn }}>
            <div className="flex gap-2"><Ic n="alert" s={12} />{l.message}</div>
            {!!l.candidates?.length && (
              <div className="flex flex-wrap gap-1.5 mt-1 ml-5">
                {l.candidates.map(c => (
                  <button key={c.id} type="button" onClick={() => onPick(l.id, c)} className="text-[10.5px] px-2 py-0.5 rounded-md cursor-pointer"
                    style={{ border: isDark ? "1px solid rgba(0,212,255,0.25)" : "1px solid rgba(0,71,171,0.3)", color: isDark ? "rgba(0,212,255,0.85)" : "#0047AB" }}>
                    {c.name}{c.sub ? " · " + c.sub : ""}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {result.missingRequired.length > 0 && (
          <div className="flex gap-2" style={{ color: warn }}><Ic n="info" s={12} />Still required: {result.missingRequired.join(", ")}</div>
        )}
        {result.notes.map((n, i) => (
          <div key={i} className="flex gap-2" style={{ color: text }}><Ic n="info" s={12} />{n}</div>
        ))}
      </div>
    </motion.div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// AI PROMPT SECTION (top of the Core CRM create form: prompt → Generate fills the fields below)
// ─────────────────────────────────────────────────────────────────────────────
/** Other NEW records found in the same prompt — created and linked together with the form's record when it is saved. */
export interface RelatedPlan {
  mainRef: string;
  /** The whole plan in creation order (includes the form's own record, mainRef). */
  records: CrmPlanRecord[];
  included: Record<string, boolean>;
  /** Records already created (kept across a retry so nothing is created twice). */
  created: Record<string, { id: string; name: string }>;
  failed: Record<string, string>;
}

function AiPromptSection({ isDark, objectId, prompt, onPromptChange, onGenerate, generating, related, onToggleRelated }: {
  isDark: boolean; objectId: CrmObjectId; prompt: string; onPromptChange: (v: string) => void; onGenerate: () => void; generating: boolean;
  related: RelatedPlan | null; onToggleRelated: (ref: string) => void;
}) {
  const singular = CRM_OBJECTS[objectId].singular;
  const others = related ? related.records.filter(r => r.ref !== related.mainRef) : [];
  const name = (ref: string) => { const r = related?.records.find(x => x.ref === ref); return r ? CRM_OBJECTS[r.object].singular + " “" + planRecordName(r) + "”" : ref; };
  const text = isDark ? "rgba(160,190,220,0.8)" : "rgba(0,15,55,0.84)";
  const dim = isDark ? "rgba(120,150,190,0.6)" : "rgba(0,15,55,0.55)";
  return (
    <RecordAiPrompt
      isDark={isDark}
      subject={singular.toLowerCase()}
      prompt={prompt}
      onPromptChange={onPromptChange}
      onGenerate={onGenerate}
      generating={generating}
      guide={crmPromptGuide(objectId)}
      status={<span className="text-[10.5px]" style={{ color: dim }}>Ctrl/⌘ + Enter · nothing is saved until you click Create Record</span>}
    >
      {others.length > 0 && related && (
        <div className="rounded-lg p-3 flex flex-col gap-2" style={{ border: isDark ? "1px solid rgba(0,212,255,0.14)" : "1px solid rgba(0,71,171,0.18)" }}>
          <div className="text-[11.5px] font-semibold" style={{ color: text }}>Also in your prompt — created and linked together with this {singular.toLowerCase()} when you click Create Record:</div>
          {others.map(r => {
            const done = related.created[r.ref];
            const failed = related.failed[r.ref];
            const blocked = r.errors.length > 0;
            const links = Object.entries(r.links).map(([, ref]) => ref === related.mainRef ? "this " + singular.toLowerCase() : name(ref));
            const first = Object.values(related.records.find(x => x.ref === related.mainRef)?.links ?? {}).includes(r.ref);
            return (
              <label key={r.ref} className="flex items-start gap-2 text-[11.5px]" style={{ color: text, cursor: blocked || done ? "default" : "pointer" }}>
                <input type="checkbox" checked={!!done || (!blocked && !!related.included[r.ref])} disabled={blocked || !!done} onChange={() => onToggleRelated(r.ref)} style={{ marginTop: 2 }} />
                <span className="flex-1">
                  <span className="font-semibold">{name(r.ref)}</span>
                  {links.length > 0 && <span style={{ color: dim }}> · linked to {links.join(", ")}</span>}
                  {first && <span style={{ color: dim }}> · created first</span>}
                  {done && <span style={{ color: "#00C875" }}> · created ✓</span>}
                  {failed && <span style={{ color: "#E84444" }}> · failed: {failed}</span>}
                  {blocked && <span className="block" style={{ color: "#E84444" }}>Can&apos;t be created: {r.errors.map(e => e.message).join(" ")}</span>}
                </span>
              </label>
            );
          })}
        </div>
      )}
    </RecordAiPrompt>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// WORKFLOW FORM (Create Record deep workspace)
// ─────────────────────────────────────────────────────────────────────────────
function WorkflowForm({ obj, isDark, formData, onChange, onPick, onPreview, onCancel, promptResult, onDismissPrompt, aiPrompt }: {
  obj: DataObject; isDark: boolean;
  formData: Record<string, string>;
  onChange: (id: string, val: string) => void;
  /** Lookup fields: a record picked from Salesforce (null clears it). */
  onPick: (fieldId: string, r: CrmLookupResult | null) => void;
  onPreview: () => void;
  onCancel: () => void;
  promptResult?: CrmPromptResult | null;
  onDismissPrompt?: () => void;
  /** Core CRM: the AI Prompt section shown above the fields. */
  aiPrompt?: Omit<Parameters<typeof AiPromptSection>[0], "isDark"> | null;
}) {
  const form = obj.form ?? DEFAULT_FORM;
  const requiredFields = form.flatMap(s => s.fields.filter(f => f.required));
  const filledRequired = requiredFields.filter(f => formData[f.id]?.trim()).length;
  const allFilled = filledRequired === requiredFields.length;

  return (
    <RecordFormShell
      header={
        <RecordFormHeader
          isDark={isDark}
          icon={<Ic n={obj.icon} s={12} />}
          color={obj.color}
          title={`Create ${singularLabel(obj)}`}
          subtitle={`${form.length} sections · ${requiredFields.length} required fields`}
          onCancel={onCancel}
          progress={{ filled: filledRequired, total: requiredFields.length }}
        />
      }
      footer={
        <RecordFormFooter isDark={isDark} onCancel={onCancel}>
          <RecordOutlineButton isDark={isDark} label="Save Draft" />
          <RecordPrimaryButton isDark={isDark} label="Preview Record" icon="eye" disabled={!allFilled} onClick={onPreview} />
        </RecordFormFooter>
      }
    >
      <RecordFormBody>
        {aiPrompt && <AiPromptSection isDark={isDark} {...aiPrompt} />}
        {promptResult && (
          <PromptResultBanner result={promptResult} isDark={isDark} onPick={(id, r) => onPick(id, r)} onDismiss={() => onDismissPrompt?.()} />
        )}
        {form.map((section, si) => (
          <RecordSection key={section.id} isDark={isDark} index={si} icon={<Ic n={section.icon} s={14} />} label={section.label}>
            {section.fields.map(field => field.lookup ? (
              <LookupInput
                key={field.id} field={field}
                value={formData[field.id] ?? ""}
                pickedId={formData[lookupIdKey(field.id)] ?? ""}
                onType={v => onChange(field.id, v)}
                onPick={r => onPick(field.id, r)}
                // A Case's Contact search is scoped to the Case's Account once one is picked; a Category's Parent Category to its Catalog.
                accountId={obj.id === "cases" && field.lookup === "Contact" ? formData[lookupIdKey("accountName")] || null
                  : obj.id === "categories" && field.lookup === "ProductCategory" ? formData[lookupIdKey("catalog")] || null : null}
                isDark={isDark}
              />
            ) : (
              <FieldInput
                key={field.id} field={field}
                value={formData[field.id] ?? ""}
                onChange={v => onChange(field.id, v)}
                isDark={isDark}
              />
            ))}
          </RecordSection>
        ))}
        <JsonPreviewSection
          isDark={isDark}
          data={recordRequestJson(obj, formData)}
          description="What Create Record sends. The server maps each value to the Salesforce field shown under salesforce.fields and validates it against your connected org before saving."
        />
      </RecordFormBody>
    </RecordFormShell>
  );
}

/** The request the create form sends (Core CRM: POST /api/crm/<object>), plus the Salesforce field each value writes — for the JSON Preview. */
function recordRequestJson(obj: DataObject, formData: Record<string, string>) {
  const fields = (obj.form ?? DEFAULT_FORM).flatMap(s => s.fields);
  // Exactly what Create Record posts: the form values as typed (blank ones included — the server ignores them).
  const values = { ...formData };
  const salesforceFields: Record<string, string> = {};
  for (const f of fields) {
    const v = formData[f.id]?.trim();
    if (!v || f.unavailable) continue;
    const sf = f.sf ?? obj.fieldMap?.[f.id] ?? f.id;
    salesforceFields[sf] = f.lookup ? (formData[lookupIdKey(f.id)] || `(${f.lookup} named "${v}" — resolved on save)`) : v;
  }
  return isCrmObjectId(obj.id)
    ? { request: `POST /api/crm/${obj.id}`, body: { values }, salesforce: { sobject: obj.sfApiName, fields: salesforceFields } }
    : { sobject: obj.sfApiName ?? obj.label, fields: salesforceFields };
}

// ─────────────────────────────────────────────────────────────────────────────
// PREVIEW PANEL
// ─────────────────────────────────────────────────────────────────────────────
const AI_RECS = [
  { icon: "check-circle", text: "All required fields present — record is ready to create.", ok: true },
  { icon: "info", text: "Consider adding a Description for improved search and reporting.", ok: false },
  { icon: "sparkles", text: "AI suggests linking a Parent Account based on domain pattern.", ok: false },
];

/** "Categories" → "Category", "Accounts" → "Account" (Core CRM objects use their spec's singular). */
function singularLabel(obj: { id: string; label: string }): string {
  return isCrmObjectId(obj.id) ? CRM_OBJECTS[obj.id].singular : obj.label.replace(/ies$/, "y").replace(/s$/, "");
}

/** The display name of the record being created (Core CRM: the object's own name field). */
function recordDisplayName(obj: DataObject, formData: Record<string, string>): string {
  const person = [formData.firstName, formData.lastName].filter(v => v?.trim()).join(" ");
  if (obj.id === "accounts") return formData.accountName || "New Account";
  if (obj.id === "contacts" || obj.id === "leads") return person || `New ${obj.id === "leads" ? "Lead" : "Contact"}`;
  if (obj.id === "opportunities") return formData.opportunityName || "New Opportunity";
  if (obj.id === "cases") return formData.subject || "New Case";
  if (obj.id === "catalogs") return formData.catalogName || "New Catalog";
  if (obj.id === "categories") return formData.categoryName || "New Category";
  return formData.name || formData.orderName || formData.opportunityName || person || `New ${singularLabel(obj)}`;
}

/** Real pre-save checks for Core CRM records (replaces the generic recommendations). */
function crmPreviewChecks(obj: DataObject, formData: Record<string, string>, meta: CrmObjectMeta | null): { icon: string; text: string; ok: boolean }[] {
  const fields = (obj.form ?? []).flatMap(s => s.fields);
  const out: { icon: string; text: string; ok: boolean }[] = [];
  const missing = fields.filter(f => f.required && !formData[f.id]?.trim()).map(f => f.label);
  out.push(missing.length ? { icon: "alert", text: `Missing required: ${missing.join(", ")}.`, ok: false } : { icon: "check-circle", text: "All required fields present.", ok: true });
  for (const f of fields.filter(x => x.lookup && formData[x.id]?.trim())) {
    out.push(formData[lookupIdKey(f.id)]
      ? { icon: "check-circle", text: `${f.label} linked to the existing ${f.lookup} "${formData[f.id]}".`, ok: true }
      : { icon: "info", text: `${f.label} "${formData[f.id]}" wasn't picked from the list — it must match exactly one ${f.lookup} by name when saving.`, ok: false });
  }
  if (meta?.orgRequiredNotOnForm.length) out.push({ icon: "alert", text: `Your org also requires ${meta.orgRequiredNotOnForm.map(r => r.label).join(", ")} — not on this form, so Salesforce may reject the save.`, ok: false });
  if (meta?.unavailable.length) out.push({ icon: "info", text: `Not available in this org (not sent): ${meta.unavailable.map(u => u.label).join(", ")}.`, ok: false });
  out.push({ icon: "info", text: `Saves as a ${obj.sfApiName} record in your connected Salesforce org.`, ok: true });
  return out;
}

function PreviewPanel({ obj, isDark, formData, saving, onBack, onCreate, onCancel, meta = null }: {
  obj: DataObject; isDark: boolean;
  formData: Record<string, string>;
  saving: boolean;
  onBack: () => void;
  onCreate: () => void;
  onCancel: () => void;
  meta?: CrmObjectMeta | null;
}) {
  const form = obj.form ?? DEFAULT_FORM;
  const allFields = form.flatMap(s => s.fields);
  // Internal lookup Id keys (<field>__id) aren't shown — the lookup's record name is.
  const filled = Object.entries(formData).filter(([k, v]) => v.trim() && !k.endsWith("__id"));
  const recordName = recordDisplayName(obj, formData);
  const recs = isCrmObjectId(obj.id) ? crmPreviewChecks(obj, formData, meta) : AI_RECS;
  return (
    <RecordPreviewScreen
      isDark={isDark}
      objectLabel={singularLabel(obj)}
      recordName={recordName}
      icon={obj.icon}
      color={obj.color}
      fields={filled.slice(0, isCrmObjectId(obj.id) ? filled.length : 8).map(([key, val]) => ({ label: allFields.find(f => f.id === key)?.label ?? key, value: val }))}
      checks={recs.map(r => ({ ok: r.ok, icon: r.icon, text: r.text }))}
      checksTitle={isCrmObjectId(obj.id) ? "PRE-SAVE CHECKS" : "AI RECOMMENDATIONS"}
      saving={saving}
      onBack={onBack}
      onCreate={onCreate}
      onCancel={onCancel}
    />
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SUCCESS PANEL
// ─────────────────────────────────────────────────────────────────────────────
function SuccessPanel({ obj, isDark, recordId, onCreateAnother, onReturn }: {
  obj: DataObject; isDark: boolean; recordId: string | null; onCreateAnother: () => void; onReturn: () => void;
}) {
  const demoId = useRef(`${obj.label.slice(0, 3).toUpperCase()}-${Math.floor(Math.random() * 90000 + 10000)}`);
  return (
    <RecordSuccessScreen
      isDark={isDark}
      objectLabel={singularLabel(obj)}
      recordId={recordId ?? demoId.current}
      message={recordId ? "Record created in Salesforce." : "Demo mode — no Salesforce org connected."}
      onCreateAnother={onCreateAnother}
      onReturn={onReturn}
      returnLabel={`Back to ${obj.label}`}
    />
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN PAGE
// ─────────────────────────────────────────────────────────────────────────────
/**
 * /data reads its deep link (module / view / record params) once, at mount. A notification-center
 * link into /data while already here pushes the new URL and fires APP_DEEP_LINK_EVENT; remounting
 * the page content makes it restore that deep link exactly as a refresh would.
 */
export default function DataPage() {
  const [deepLinkNonce, setDeepLinkNonce] = useState(0);
  useEffect(() => {
    const onDeepLink = () => setDeepLinkNonce(n => n + 1);
    window.addEventListener(APP_DEEP_LINK_EVENT, onDeepLink);
    return () => window.removeEventListener(APP_DEEP_LINK_EVENT, onDeepLink);
  }, []);
  return <DataPageContent key={deepLinkNonce} />;
}

function DataPageContent() {
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme !== "light";
  const notifySalesforceSuccess = useSalesforceSuccess();
  const [session, setSession] = useState<SessionData | null>(null);
  const [mounted, setMounted] = useState(false);

  // Query-string state sync (§refresh must preserve current page) — the URL
  // on /data is the source of truth for which module/record/tab is open, so
  // a refresh restores it instead of resetting to the default React state.
  const { read: readUrlParam, update: updateUrl } = useUrlParams();
  // Captured once at mount: the deep-link this page loaded with. Only used to
  // seed initial state below (and passed through as `initial*` props to the
  // Quotes/Orders/Contracts modules) — never re-read afterwards, so later
  // navigation doesn't fight with the values a fresh load started from.
  const initialUrlRef = useRef({
    qv: readUrlParam("qv"), qid: readUrlParam("qid"), qtab: readUrlParam("qtab"),
    ov: readUrlParam("ov"), oid: readUrlParam("oid"), otab: readUrlParam("otab"),
    cv: readUrlParam("cv"), cid: readUrlParam("cid"), ctab: readUrlParam("ctab"),
    pv: readUrlParam("pv"),
    pdv: readUrlParam("pdv"), pdid: readUrlParam("pdid"),
    bdv: readUrlParam("bdv"), bdid: readUrlParam("bdid"),
    adv: readUrlParam("adv"), adid: readUrlParam("adid"),
  });

  // Revenue Cloud Billing workspace: remounted (token bump) on every billing sidebar click so it
  // opens at that item's module; the first mount restores the deep link this page loaded with.
  const [billingNav, setBillingNav] = useState<{ token: number; initial: { moduleKey: string | null; view: string | null; recordId: string | null } }>(() => ({
    token: 0,
    initial: { moduleKey: readUrlParam("bm"), view: readUrlParam("bv"), recordId: readUrlParam("bid") },
  }));
  const [taxesNav, setTaxesNav] = useState<{ token: number; initial: { view: string | null; moduleKey: string | null; recordId: string | null } }>(() => ({
    token: 0,
    initial: { view: readUrlParam("tv"), moduleKey: readUrlParam("tm"), recordId: readUrlParam("tid") },
  }));
  // Which billing module / Taxes view the workspace is showing right now — drives the "About this module" intro, which
  // follows the workspace's own navigation (including modules that have no sidebar item).
  const [billingActive, setBillingActive] = useState<{ moduleKey: string | null; view: string | null }>(() => ({ moduleKey: readUrlParam("bm"), view: readUrlParam("bv") }));
  const [taxesActiveKey, setTaxesActiveKey] = useState<string>(() => taxesIntroKey({ tv: readUrlParam("tv"), tm: readUrlParam("tm"), tid: null }));
  // A specific Order/Contract/Quote opened from a billing record (e.g. Billing Schedule → Order) —
  // takes precedence over the URL-captured deep link until that module's dashboard is left.
  const [appDeepLink, setAppDeepLink] = useState<{ module: "orders" | "contracts" | "quotes"; id: string } | null>(null);

  // Navigation + workspace state
  const [selectedId, setSelectedIdState] = useState(() => readUrlParam("module") ?? "leads");
  // RAMP workspace remount token (bumped when a RAMP sidebar item is clicked, so it opens at that item's view).
  const [rampNav, setRampNav] = useState(0);
  // Asset Lifecycle workspace remount token (bumped on a sidebar click so it opens at that item's section).
  const [lifecycleNav, setLifecycleNav] = useState(0);
  // Usage Management workspace remount token (bumped on a sidebar click so it opens at that item's page).
  const [usageNav, setUsageNav] = useState(0);
  // Dynamic Revenue Orchestrator workspace remount token (bumped on a sidebar click so it opens at that item's page).
  const [droNav, setDroNav] = useState(0);
  const [mode, setMode] = useState<AppMode>("browse");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // How many module headers currently show "Learn about this module" under their title (see ModuleIntroInline).
  const [inlineIntroHosts, setInlineIntroHosts] = useState(0);
  const registerInline = useCallback(() => { setInlineIntroHosts(n => n + 1); return () => setInlineIntroHosts(n => n - 1); }, []);

  // Quotes/Orders/Contracts tiles: null = show that tile's dashboard (landing
  // page); otherwise which view of the existing module to enter. Kept separate
  // from `mode` above since each module owns its own history/create/workspace
  // state machine. A "workspace" deep link (a specific record open) still
  // counts as non-null here — the exact sub-view is resolved by the module
  // itself from initialUrlRef.
  const [quotesModuleView, setQuotesModuleViewState] = useState<{ mode: "history" | "create" | "import" } | null>(() => {
    const { qv } = initialUrlRef.current;
    return qv === "history" || qv === "create" || qv === "import" || qv === "workspace" ? { mode: qv === "create" ? "create" : qv === "import" ? "import" : "history" } : null;
  });
  const [ordersModuleView, setOrdersModuleViewState] = useState<{ mode: "history" | "create" | "import" } | null>(() => {
    const { ov } = initialUrlRef.current;
    return ov === "history" || ov === "create" || ov === "import" || ov === "workspace" ? { mode: ov === "create" ? "create" : ov === "import" ? "import" : "history" } : null;
  });
  const [contractsModuleView, setContractsModuleViewState] = useState<{ mode: "history" | "create" | "import" } | null>(() => {
    const { cv } = initialUrlRef.current;
    return cv === "history" || cv === "create" || cv === "import" || cv === "workspace" || cv === "docusign-settings" ? { mode: cv === "create" ? "create" : cv === "import" ? "import" : "history" } : null;
  });
  const [pricingRulesModuleView, setPricingRulesModuleViewState] = useState<{ mode: "history" | "create" } | null>(() => {
    const { pv } = initialUrlRef.current;
    return pv === "history" || pv === "create" ? { mode: pv } : null;
  });
  // Products tile: null = show the Products dashboard (landing page);
  // otherwise which module view to enter. "catalog"/"attributes" never land
  // here — those workflows jump straight to the existing Catalogs/Attributes
  // tiles instead (see handleLaunch in ProductsDashboard + onNavigate below).
  const [productsModuleView, setProductsModuleViewState] = useState<{ mode: "history" | "create" | "create-multi" | "choose-type" | "import" | "edit" | "configuration"; productId?: string } | null>(() => {
    const { pdv, pdid } = initialUrlRef.current;
    if (pdv === "configuration" && pdid) return { mode: "configuration", productId: pdid };
    return pdv === "history" || pdv === "create" || pdv === "create-multi" || pdv === "choose-type" || pdv === "import" || pdv === "configuration" ? { mode: pdv } : null;
  });
  // Only meaningful the next time productsModuleView becomes {mode:"import"} —
  // set by Product History's "Import History" link so the importer opens
  // straight into its history panel instead of the upload step.
  const [productsImportStartWithHistory, setProductsImportStartWithHistory] = useState(false);
  // Bumped after a successful product edit save so Product History re-fetches instead of showing stale values.
  const [productsHistoryRefreshToken, setProductsHistoryRefreshToken] = useState(0);

  // Bundles tile: null = Bundle Workspace dashboard (landing page); otherwise which module view
  // to enter. "create" renders the existing, untouched BundleOrchestrationWorkspace.
  const [bundlesModuleView, setBundlesModuleViewState] = useState<{
    mode: "create" | "history" | "detail" | "edit" | "import" | "catalog" | "dependencies" | "components";
    bundleId?: string;
  } | null>(() => {
    const { bdv, bdid } = initialUrlRef.current;
    if (bdv === "detail" && bdid) return { mode: "detail", bundleId: bdid };
    return bdv === "create" || bdv === "history" || bdv === "import" || bdv === "catalog" || bdv === "dependencies" || bdv === "components" ? { mode: bdv } : null;
  });
  // Bumped after a successful bundle edit save (or a duplicate) so Bundle History re-fetches instead of showing stale values.
  const [bundlesHistoryRefreshToken, setBundlesHistoryRefreshToken] = useState(0);

  function setBundlesModuleView(next: { mode: "create" | "history" | "detail" | "edit" | "import" | "catalog" | "dependencies" | "components"; bundleId?: string } | null) {
    setBundlesModuleViewState(next);
    // "detail" is restorable from its bundleId (bdid); "edit" isn't persisted, so a refresh never reopens an unsaved edit.
    updateUrl({ bdv: next && next.mode !== "edit" ? next.mode : null, bdid: next?.mode === "detail" ? next.bundleId ?? null : null });
  }

  // Attributes tile: null = Attribute Workspace dashboard (landing page); otherwise which module view
  // to enter. "create" renders the existing, untouched RCAAttributeStudio (now a single continuous screen).
  const [attributesModuleView, setAttributesModuleViewState] = useState<{
    mode: "create" | "history" | "detail" | "edit" | "import" | "catalog";
    attributeId?: string;
  } | null>(() => {
    const { adv, adid } = initialUrlRef.current;
    if (adv === "detail" && adid) return { mode: "detail", attributeId: adid };
    return adv === "create" || adv === "history" || adv === "import" || adv === "catalog" ? { mode: adv } : null;
  });
  // Bumped after a successful attribute edit save so Attribute History re-fetches instead of showing stale values.
  const [attributesHistoryRefreshToken, setAttributesHistoryRefreshToken] = useState(0);

  function setAttributesModuleView(next: { mode: "create" | "history" | "detail" | "edit" | "import" | "catalog"; attributeId?: string } | null) {
    setAttributesModuleViewState(next);
    // "detail" is restorable from its attributeId (adid); "edit" isn't persisted, so a refresh never reopens an unsaved edit.
    updateUrl({ adv: next && next.mode !== "edit" ? next.mode : null, adid: next?.mode === "detail" ? next.attributeId ?? null : null });
  }

  function setSelectedId(id: string) {
    setSelectedIdState(id);
    updateUrl({ module: id === "leads" ? null : id });
  }

  function setQuotesModuleView(next: { mode: "history" | "create" | "import" } | null) {
    setQuotesModuleViewState(next);
    if (!next) setAppDeepLink(null);
    updateUrl({ qv: next?.mode ?? null, qid: null, qtab: null });
  }
  function setOrdersModuleView(next: { mode: "history" | "create" | "import" } | null) {
    setOrdersModuleViewState(next);
    if (!next) setAppDeepLink(null);
    updateUrl({ ov: next?.mode ?? null, oid: null, otab: null });
  }
  function setContractsModuleView(next: { mode: "history" | "create" | "import" } | null) {
    setContractsModuleViewState(next);
    if (!next) setAppDeepLink(null);
    updateUrl({ cv: next?.mode ?? null, cid: null, ctab: null });
  }
  function setPricingRulesModuleView(next: { mode: "history" | "create" } | null) {
    setPricingRulesModuleViewState(next);
    updateUrl({ pv: next?.mode ?? null });
  }
  function setProductsModuleView(next: { mode: "history" | "create" | "create-multi" | "choose-type" | "import" | "edit" | "configuration"; productId?: string } | null) {
    setProductsModuleViewState(next);
    // "edit" isn't persisted (a refresh never reopens an unsaved edit); a product's configuration view is restorable from its productId (pdid).
    updateUrl({ pdv: next && next.mode !== "edit" ? next.mode : null, pdid: next?.mode === "configuration" ? next.productId ?? null : null });
  }

  // Form state
  const [formData, setFormData] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [createdRecordId, setCreatedRecordId] = useState<string | null>(null);

  // Command bar
  const [commandValue, setCommandValue] = useState("");

  // Core CRM (Accounts, Contacts, Leads, Opportunities, Cases): live org metadata, stats, sidebar counts and the last prompt result.
  const [crmMeta, setCrmMeta] = useState<Partial<Record<CrmObjectId, CrmObjectMeta>>>({});
  const [crmStats, setCrmStats] = useState<Partial<Record<CrmObjectId, { stats: StatDef[]; recent: RecentOp[] }>>>({});
  const [liveBadges, setLiveBadges] = useState<Record<string, string>>({});
  const [crmRefresh, setCrmRefresh] = useState(0);
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptResult, setPromptResult] = useState<CrmPromptResult | null>(null);
  // Core CRM sub-views opened from a dashboard card or a multi-record prompt (null = the object's dashboard).
  const [crmView, setCrmView] = useState<{ mode: CrmViewMode } | null>(null);
  // The create form's AI Prompt field, and other new records the prompt described (created together on save).
  const [aiPrompt, setAiPrompt] = useState("");
  const [relatedPlan, setRelatedPlan] = useState<RelatedPlan | null>(null);
  // The server-side Salesforce session (httpOnly cookie) is gone although the header still shows a signed-in user.
  const [sfDisconnected, setSfDisconnected] = useState(false);
  const flagIfUnauthenticated = (res: Response) => { if (res.status === 401) setSfDisconnected(true); return res.status === 401; };

  // Toasts go through the app-wide notifier (SalesforceSuccessProvider) — one stack, one 10s lifetime, one history.
  const notifier = useNotify();
  const showToast = (msg: string, type: "success" | "info" | "error" = "info") => {
    notifier[type](type === "error" ? `Couldn't create ${singularLabel(selectedObj)}` : msg, type === "error" ? msg : "", { module: selectedObj.label });
  };

  useEffect(() => {
    setMounted(true);
    if (!loadIdentity()) { router.replace("/login"); return; }
    if (!isSetupComplete()) { router.replace("/setup"); return; }
    const s = loadSession();
    if (!s) { router.replace("/setup"); return; }
    setSession(s);
  }, [router]);

  const selectedObj = useMemo(
    () => ALL_OBJECTS.find(o => o.id === selectedId) ?? ALL_OBJECTS[0],
    [selectedId]
  );
  const crmId: CrmObjectId | null = isCrmObjectId(selectedObj.id) ? selectedObj.id : null;

  // Is the server-side Salesforce session still there? (Cookie check only — never calls Salesforce, never clears anything.)
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    fetch("/api/auth/status", { cache: "no-store" }).then(r => r.json()).then(d => { if (!cancelled && d && d.authenticated === false) setSfDisconnected(true); }).catch(() => {});
    return () => { cancelled = true; };
  }, [session]);

  // Sidebar badges: live record counts for the Core CRM items.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    fetch("/api/crm/counts").then(r => (flagIfUnauthenticated(r), r.ok ? r.json() : null)).then(d => { if (!cancelled && d?.counts) setLiveBadges(d.counts); }).catch(() => {});
    return () => { cancelled = true; };
  }, [session, crmRefresh]);

  // The org's own picklist values / defaults and unavailable fields for the open CRM object (loaded once per object).
  useEffect(() => {
    if (!session || !crmId || crmMeta[crmId]) return;
    let cancelled = false;
    fetch("/api/crm/" + crmId + "/meta").then(r => (flagIfUnauthenticated(r), r.ok ? r.json() : null)).then((m: CrmObjectMeta | null) => { if (!cancelled && m?.sobject) setCrmMeta(prev => ({ ...prev, [crmId]: m })); }).catch(() => {});
    return () => { cancelled = true; };
  }, [session, crmId, crmMeta]);

  // Live stat tiles + recent records for the open CRM object (refreshed after each create).
  useEffect(() => {
    if (!session || !crmId) return;
    let cancelled = false;
    fetch("/api/crm/" + crmId + "/stats").then(r => (flagIfUnauthenticated(r), r.ok ? r.json() : null)).then(d => {
      if (cancelled || !d?.stats) return;
      const ago = (iso: string) => {
        const mins = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
        return mins < 60 ? mins + " min ago" : mins < 1440 ? Math.round(mins / 60) + " hr ago" : mins < 2880 ? "Yesterday" : Math.round(mins / 1440) + " days ago";
      };
      const recent: RecentOp[] = (d.recent ?? []).map((r: { name: string; sub: string | null; createdDate: string }) => ({
        type: "Created", item: r.name, meta: [CRM_OBJECTS[crmId].singular, r.sub].filter(Boolean).join(" · "), time: r.createdDate ? ago(r.createdDate) : "", color: "#00D4FF",
      }));
      setCrmStats(prev => ({ ...prev, [crmId]: { stats: d.stats, recent } }));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [session, crmId, crmRefresh]);

  // The form/tiles as shown: the org's own picklist values, fields it can't take marked unavailable, live stats.
  const displayObj = useMemo<DataObject>(() => {
    if (!crmId) return selectedObj;
    const meta = crmMeta[crmId];
    const live = crmStats[crmId];
    return {
      ...selectedObj,
      stats: live?.stats ?? selectedObj.stats.map(st => ({ ...st, value: "…" })),
      form: meta ? (selectedObj.form ?? []).map(sec => ({
        ...sec,
        fields: sec.fields.map(f => {
          const un = meta.unavailable.find(u => u.id === f.id);
          return { ...f, options: meta.options[f.id] ?? f.options, unavailable: un?.reason, required: un ? false : f.required };
        }),
      })) : selectedObj.form,
    };
  }, [selectedObj, crmId, crmMeta, crmStats]);

  const handleSelectObject = (id: string) => {
    setSelectedIdState(id);
    // Clicking a dashboard-backed tile in the sidebar always returns to that
    // tile's dashboard, matching standard CRM nav behavior, even if a
    // workspace was open.
    const patch: Record<string, string | null> = { module: id === "leads" ? null : id };
    if (id === "quotes") { setQuotesModuleViewState(null); patch.qv = null; patch.qid = null; patch.qtab = null; }
    if (id === "orders") { setOrdersModuleViewState(null); patch.ov = null; patch.oid = null; patch.otab = null; }
    if (id === "contracts") { setContractsModuleViewState(null); patch.cv = null; patch.cid = null; patch.ctab = null; }
    if (id === "pricing-rules") { setPricingRulesModuleViewState(null); patch.pv = null; }
    if (id === "products") { setProductsModuleViewState(null); patch.pdv = null; }
    setAppDeepLink(null);
    const billingItem = ALL_OBJECTS.find(o => o.id === id && o.groupId === "billing");
    if (billingItem) {
      setBillingNav(n => ({ token: n.token + 1, initial: { moduleKey: billingItem.billingModule ?? null, view: null, recordId: null } }));
      setBillingActive({ moduleKey: billingItem.billingModule ?? null, view: null });
    }
    patch.bm = billingItem?.billingModule ?? null; patch.bv = null; patch.bid = null;
    const taxesItem = ALL_OBJECTS.find(o => o.id === id && o.groupId === "taxes");
    const taxesViews = ["configure", "calculation", "readiness"];
    const tv = taxesItem?.taxesView && taxesViews.includes(taxesItem.taxesView) ? taxesItem.taxesView : null;
    const tm = taxesItem?.taxesView && !taxesViews.includes(taxesItem.taxesView) ? taxesItem.taxesView : null;
    if (taxesItem) { setTaxesNav(n => ({ token: n.token + 1, initial: { view: tv, moduleKey: tm, recordId: null } })); setTaxesActiveKey(taxesNavKey({ tv, tm, tid: null })); }
    patch.tv = tv; patch.tm = tm; patch.tid = null;
    if (ALL_OBJECTS.some(o => o.id === id && o.groupId === "ramp")) setRampNav(n => n + 1);
    if (ALL_OBJECTS.some(o => o.id === id && o.groupId === "lifecycle")) setLifecycleNav(n => n + 1);
    if (ALL_OBJECTS.some(o => o.id === id && o.groupId === "usage")) setUsageNav(n => n + 1);
    if (ALL_OBJECTS.some(o => o.id === id && o.groupId === "dro")) setDroNav(n => n + 1);
    if (mode !== "browse") {
      setMode("browse");
      setSidebarCollapsed(false);
      setFormData({});
    }
    setPromptResult(null);
    setCrmView(null);
    setAiPrompt("");
    setRelatedPlan(null);
    updateUrl(patch);
  };

  // Keep the sidebar highlight on the billing item for whichever module the workspace navigated to
  // (without remounting it — the workspace is keyed by billingNav.token, not by selectedId).
  const handleBillingModuleChange = (moduleKey: string | null) => {
    setBillingActive(a => ({ moduleKey, view: a.view }));
    const item = ALL_OBJECTS.find(o => o.groupId === "billing" && (o.billingModule ?? null) === moduleKey) ?? ALL_OBJECTS.find(o => o.id === "billing");
    if (item && item.id !== selectedId) {
      setSelectedIdState(item.id);
      updateUrl({ module: item.id });
    }
  };

  // Keep the sidebar highlight + URL on the RAMP item for the workspace's current view (without remounting it).
  const handleRampViewChange = (view: RampView) => {
    const item = ALL_OBJECTS.find(o => o.groupId === "ramp" && o.rampView === view);
    if (item && item.id !== selectedId) { setSelectedIdState(item.id); updateUrl({ module: item.id }); }
  };

  // Asset Lifecycle: the workspace moved to another section itself (e.g. "Amend" on an asset) → highlight that sidebar item WITHOUT
  // remounting (its key is lifecycleNav, bumped only by sidebar clicks), so the open form / prefill is kept.
  const handleLifecycleSectionChange = (section: string) => {
    const item = ALL_OBJECTS.find(o => o.groupId === "lifecycle" && o.lifecycleSection === section);
    if (item && item.id !== selectedId) { setSelectedIdState(item.id); updateUrl({ module: item.id }); }
  };

  // Usage Management: the workspace moved to another page itself (e.g. a lookup to a grant) → highlight that sidebar item without remounting.
  const handleUsageSectionChange = (section: UsageSectionId) => {
    const item = ALL_OBJECTS.find(o => o.groupId === "usage" && o.usageSection === section);
    if (item && item.id !== selectedId) { setSelectedIdState(item.id); updateUrl({ module: item.id }); }
  };

  // Dynamic Revenue Orchestrator: the workspace moved to another page itself (e.g. "Track this plan") → highlight that sidebar item without remounting.
  const handleDroSectionChange = (section: DroSectionId) => {
    const item = ALL_OBJECTS.find(o => o.groupId === "dro" && o.droSection === section);
    if (item && item.id !== selectedId) { setSelectedIdState(item.id); updateUrl({ module: item.id }); }
  };

  // Keep the sidebar highlight on the Taxes item that matches the workspace's current view (without remounting it).
  const handleTaxesUrlChange = (patch: TaxesUrlPatch) => {
    const key = taxesNavKey(patch);
    setTaxesActiveKey(taxesIntroKey(patch));
    const item = ALL_OBJECTS.find(o => o.groupId === "taxes" && (o.taxesView ?? "dashboard") === key) ?? ALL_OBJECTS.find(o => o.id === "taxes");
    updateUrl({ ...patch, ...(item && item.id !== selectedId ? { module: item.id } : {}) });
    if (item && item.id !== selectedId) setSelectedIdState(item.id);
  };

  // Billing records link out to the EXISTING Products/Orders/Contracts/Quotes modules
  // (never a billing-side copy of them), optionally straight into one record's workspace.
  const openAppModule = (target: "products" | "orders" | "contracts" | "quotes", recordId?: string) => {
    handleSelectObject(target);
    if (!recordId) return;
    if (target === "orders") { setAppDeepLink({ module: "orders", id: recordId }); setOrdersModuleViewState({ mode: "history" }); updateUrl({ ov: "workspace", oid: recordId }); }
    if (target === "contracts") { setAppDeepLink({ module: "contracts", id: recordId }); setContractsModuleViewState({ mode: "history" }); updateUrl({ cv: "workspace", cid: recordId }); }
    if (target === "quotes") { setAppDeepLink({ module: "quotes", id: recordId }); setQuotesModuleViewState({ mode: "history" }); updateUrl({ qv: "workspace", qid: recordId }); }
  };

  const openBillingView = (view: "assign" | "product" | "order", moduleKey: string | null, recordId: string | null) => {
    handleSelectObject("billing");
    setBillingNav(n => ({ token: n.token + 1, initial: { moduleKey, view, recordId } }));
    setBillingActive({ moduleKey, view });
    updateUrl({ bm: moduleKey, bv: view, bid: recordId });
  };

  // Revenue Cloud Core dashboard cards/shortcuts → the EXISTING module (and view) that manages that object.
  const openRevenueCoreTarget = (target: RevenueCoreNavTarget) => {
    if (target.tile === "billing-policies") { handleSelectObject("billing-policies"); return; }
    handleSelectObject(target.tile);
    if (!("view" in target) || !target.view) return;
    if (target.tile === "products") setProductsModuleView({ mode: target.view });
    else if (target.tile === "attributes") setAttributesModuleView({ mode: target.view });
    else if (target.tile === "bundles") setBundlesModuleView({ mode: target.view });
    else if (target.tile === "pricing-rules") setPricingRulesModuleView({ mode: target.view });
    else if (target.tile === "quotes") setQuotesModuleView({ mode: target.view });
  };

  const handleLaunchWorkflow = (wf: string) => {
    if (crmId && isCrmViewMode(wf)) { setCrmView({ mode: wf }); return; }
    setMode("workflow");
    setSidebarCollapsed(true);
    // Core CRM: start from the org's own picklist defaults (e.g. Lead Status), as Salesforce's New page does.
    setFormData(crmId ? { ...(crmMeta[crmId]?.defaults ?? {}) } : {});
    setPromptResult(null);
    setAiPrompt("");
    setRelatedPlan(null);
  };

  const handleCancelWorkflow = () => {
    setMode("browse");
    setSidebarCollapsed(false);
    setFormData({});
    setPromptResult(null);
    setAiPrompt("");
    setRelatedPlan(null);
  };

  // Lookup fields: typing clears a previously picked record; picking stores the record's name + Id.
  const handleFieldChange = (id: string, val: string) => {
    setFormData(prev => {
      const next = { ...prev, [id]: val };
      if (lookupIdKey(id) in prev) delete next[lookupIdKey(id)];
      return next;
    });
  };
  const handleLookupPick = (id: string, r: CrmLookupResult | null) => {
    setFormData(prev => {
      const next = { ...prev };
      if (r) { next[id] = r.name; next[lookupIdKey(id)] = r.id; } else delete next[lookupIdKey(id)];
      return next;
    });
    if (r) setPromptResult(pr => pr ? { ...pr, lookups: pr.lookups.map(l => l.id === id ? { ...l, status: "resolved", candidates: [], message: l.label + ": " + r.name } : l) } : pr);
  };

  // AI Prompt → the create form's fields (AI with the user's Setup key, else the built-in parser). Nothing is saved here.
  // Other NEW records the prompt describes (e.g. the account's contacts) are listed under the prompt and created on save.
  const generateFromPrompt = async (prompt: string) => {
    if (!prompt.trim() || !crmId) return;
    setPromptBusy(true);
    try {
      const res = await fetch("/api/crm/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt, object: crmId }) });
      const data = await res.json();
      if (flagIfUnauthenticated(res)) { notifier.error("Salesforce connection ended", "Click Reconnect Salesforce at the top of the page, then Generate again — your prompt is kept.", { module: selectedObj.label }); setAiPrompt(prompt); return; }
      if (!res.ok) { notifier.error("Couldn't read the prompt", data.error ?? "Try again or fill the form manually.", { module: selectedObj.label }); return; }
      const plan = data as CrmPlan;
      if (!plan.records.length) { notifier.error("Nothing to fill from the prompt", plan.notes.join(" ") || "Describe the record and its details.", { module: selectedObj.label }); return; }
      // The form's record: the first one of this form's type (else the first record — the form switches to its type).
      const main = plan.records.find(r => r.object === crmId) ?? plan.records[0];
      const values: Record<string, string> = { ...main.values };
      // A lookup to another new record of the prompt shows that record's name; its Id is filled in when it's created first.
      for (const [fieldId, ref] of Object.entries(main.links)) { const t = plan.records.find(r => r.ref === ref); if (t) values[fieldId] = planRecordName(t); }
      const switched = main.object !== crmId;
      if (switched) { setSelectedIdState(main.object); updateUrl({ module: main.object === "accounts" ? null : main.object }); }
      // Generated values fill the form; anything typed manually that the prompt didn't mention is kept.
      setFormData(prev => (switched ? values : { ...Object.fromEntries(Object.entries(prev).filter(([k]) => !(k in values) && !(k.endsWith("__id") && k.slice(0, -4) in values))), ...values }));
      setPromptResult({
        object: main.object, values, lookups: main.lookups, source: plan.source,
        notes: [
          ...(switched ? ["Your prompt describes a " + CRM_OBJECTS[main.object].singular.toLowerCase() + ", so the Create " + CRM_OBJECTS[main.object].singular + " form is shown."] : []),
          ...plan.notes,
          ...main.skipped.map(x => x.label + " won't be saved: " + x.reason + "."),
        ],
        missingRequired: crmFields(main.object).filter(f => f.required && !values[f.id]?.trim()).map(f => f.label),
      });
      const others = plan.records.filter(r => r.ref !== main.ref);
      setRelatedPlan(others.length ? { mainRef: main.ref, records: plan.records, included: Object.fromEntries(others.map(r => [r.ref, !r.errors.length])), created: {}, failed: {} } : null);
      setAiPrompt(prompt);
      setMode("workflow");
      setSidebarCollapsed(true);
    } catch {
      notifier.error("Couldn't read the prompt", "Network error — could not reach the server.", { module: selectedObj.label });
    } finally {
      setPromptBusy(false);
    }
  };

  // Dashboard prompt bar on a Core CRM object → the same generation, opening the create form.
  const handleCrmPrompt = async () => {
    const prompt = commandValue.trim();
    if (!prompt) return;
    await generateFromPrompt(prompt);
    setCommandValue("");
  };

  /** Create one Core CRM record through the same server mapping/validation as the form. */
  const postCrmRecord = async (object: CrmObjectId, values: Record<string, string>) => {
    const res = await fetch("/api/crm/" + object, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }) });
    const data = await res.json();
    if (flagIfUnauthenticated(res)) return { ok: false as const, error: "Your Salesforce connection ended — click Reconnect Salesforce at the top of the page, then Create Record again (the form is kept)." };
    // A lead saved with a converted status is converted natively by the server: `conversion.records` = its new Account/Contact/Opportunity.
    const converted = (data.conversion?.records ?? []) as { sobject: string; id: string; name: string }[];
    return res.ok ? { ok: true as const, id: data.id as string, skipped: (data.skipped ?? []) as { label: string; reason: string }[], converted } : { ok: false as const, error: (data.error as string) ?? "Failed to create record" };
  };

  const handleCreateRecord = async () => {
    setSaving(true);

    // Core CRM: mapped + validated server-side against the org's live describe (lib/crm/server/payload.ts). Related records from the
    // AI Prompt (ticked) are created in dependency order — records this one links to first, records linking to it after.
    if (crmId) {
      const rp = relatedPlan;
      const mainRef = rp?.mainRef ?? "main";
      const steps: { ref: string; object: CrmObjectId; links: Record<string, string> }[] = rp
        ? rp.records.filter(r => r.ref === rp.mainRef || (rp.included[r.ref] && !r.errors.length)).map(r => ({ ref: r.ref, object: r.ref === rp.mainRef ? crmId : r.object, links: r.links }))
        : [{ ref: mainRef, object: crmId, links: {} }];
      const created = { ...(rp?.created ?? {}) };
      const failed: Record<string, string> = {};
      const skippedNotes: string[] = [];
      const convertedNotes: string[] = [];
      const instanceUrl = loadSession()?.instanceUrl;
      const newRecords: ReturnType<typeof toCreatedSalesforceRecord>[] = [];
      let mainId: string | null = created[mainRef]?.id ?? null;
      try {
        for (const step of steps) {
          if (created[step.ref]) continue;
          const isMain = step.ref === mainRef;
          const rec = rp?.records.find(r => r.ref === step.ref);
          const values: Record<string, string> = isMain ? { ...formData } : { ...(rec?.values ?? {}) };
          let blockedBy: string | null = null;
          for (const [fieldId, ref] of Object.entries(step.links)) {
            if (created[ref]) {
              // The form's own lookup keeps whatever the user picked/typed if they changed it after generating.
              if (isMain && values[lookupIdKey(fieldId)]) continue;
              values[fieldId] = created[ref].name; values[lookupIdKey(fieldId)] = created[ref].id;
            } else if (!isMain) blockedBy = ref;
          }
          if (blockedBy) { failed[step.ref] = "depends on a record that wasn't created"; continue; }
          const r = await postCrmRecord(step.object, values);
          if (!r.ok) {
            if (isMain) {
              setRelatedPlan(prev => (prev ? { ...prev, created, failed } : prev));
              showToast(r.error, "error"); setSaving(false); return;
            }
            failed[step.ref] = r.error; continue;
          }
          const name = isMain ? recordDisplayName(selectedObj, values) : planRecordName({ object: step.object, values });
          created[step.ref] = { id: r.id, name };
          if (isMain) mainId = r.id;
          if (instanceUrl) newRecords.push(toCreatedSalesforceRecord(instanceUrl, CRM_OBJECTS[step.object].sobject, r.id, name));
          if (r.converted.length) {
            convertedNotes.push(name + " was converted → " + r.converted.map(c => c.sobject + " " + c.name).join(", "));
            if (instanceUrl) for (const c of r.converted) newRecords.push(toCreatedSalesforceRecord(instanceUrl, c.sobject, c.id, c.name));
          }
          skippedNotes.push(...r.skipped.map(x => name + " — " + x.label + ": " + x.reason));
        }
      } catch {
        setRelatedPlan(prev => (prev ? { ...prev, created, failed } : prev));
        showToast("Network error — could not reach Salesforce", "error"); setSaving(false); return;
      }
      setCreatedRecordId(mainId);
      setSaving(false);
      setMode("success");
      setPromptResult(null);
      setRelatedPlan(null);
      setAiPrompt("");
      setCrmRefresh(n => n + 1);
      const mainName = created[mainRef]?.name ?? recordDisplayName(selectedObj, formData);
      notifySalesforceSuccess({
        title: convertedNotes.length ? "Lead converted in Salesforce" : newRecords.length > 1 ? newRecords.length + " records created successfully" : CRM_OBJECTS[crmId].singular + " Created Successfully",
        message: convertedNotes.length
          ? convertedNotes.join("; ") + " (created in Salesforce)."
          : newRecords.length > 1 ? newRecords.map(x => x.recordName).join(", ") + " were created in Salesforce." : mainName + " has been successfully created in Salesforce.",
        records: newRecords,
        module: selectedObj.label,
      });
      const failedList = Object.entries(failed).map(([ref, why]) => { const r = rp?.records.find(x => x.ref === ref); return (r ? CRM_OBJECTS[r.object].singular + " " + planRecordName(r) : ref) + ": " + why; });
      if (failedList.length) notifier.error("Some related records weren't created", failedList.join("; "), { module: selectedObj.label });
      if (skippedNotes.length) notifier.info("Some fields weren't saved", skippedNotes.join("; "), { module: selectedObj.label });
      return;
    }

    if (!selectedObj.sfApiName) {
      await new Promise(r => setTimeout(r, 1200));
      setCreatedRecordId(null);
      setSaving(false);
      setMode("success");
      return;
    }

    const map = selectedObj.fieldMap ?? {};
    const sfFields: Record<string, unknown> = {};
    for (const [formKey, value] of Object.entries(formData)) {
      const sfKey = map[formKey];
      if (sfKey && value) sfFields[sfKey] = value;
    }

    try {
      const res = await fetch(`/api/sf/record/${selectedObj.sfApiName}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields: sfFields }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error ?? "Failed to create record", "error");
        setSaving(false);
        return;
      }
      setCreatedRecordId(data.id ?? null);
      setSaving(false);
      setMode("success");

      const instanceUrl = loadSession()?.instanceUrl;
      const nameFieldId = selectedObj.form?.[0]?.fields?.[0]?.id;
      const recordName = (nameFieldId && formData[nameFieldId]) || selectedObj.label;
      notifySalesforceSuccess({
        title: `${singularLabel(selectedObj)} Created Successfully`,
        message: `${recordName} has been successfully created in Salesforce.`,
        records: instanceUrl && data.id ? [toCreatedSalesforceRecord(instanceUrl, selectedObj.sfApiName, data.id, recordName)] : [],
        module: selectedObj.label,
      });
    } catch {
      showToast("Network error — could not reach Salesforce", "error");
      setSaving(false);
    }
  };

  const handleSuccessReturn = () => {
    setMode("browse");
    setSidebarCollapsed(false);
    setFormData({});
  };

  // "About this module" intro — follows the module the user is actually looking at (sub-views and workspace navigation included).
  const guideKey = moduleGuideKeyFor({
    itemId: selectedObj.id,
    groupId: selectedObj.groupId,
    subView: selectedObj.id === "products" ? productsModuleView?.mode : selectedObj.id === "bundles" ? bundlesModuleView?.mode : selectedObj.id === "attributes" ? attributesModuleView?.mode : null,
    billingModule: billingActive.moduleKey,
    billingView: billingActive.view,
    taxesKey: taxesActiveKey,
  });
  // A module header (ObjectWorkspace) shows "Learn about this module" under its title; only screens without one get it at the top.
  const introContext = useMemo(() => ({ guideKey, registerInline }), [guideKey, registerInline]);
  const intro = inlineIntroHosts > 0 ? null : <ModuleIntro key={guideKey ?? "none"} isDark={isDark} guideKey={guideKey} />;

  if (!mounted || !session) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#000508" }}>
        <motion.div
          animate={{ opacity: [0.3, 0.8, 0.3] }}
          transition={{ duration: 1.6, repeat: Infinity }}
          style={{ color: "rgba(0,212,255,0.4)", fontSize: "12px", fontFamily: "monospace" }}
        >
          LOADING…
        </motion.div>
      </div>
    );
  }

  return (
    <ModuleIntroContext.Provider value={introContext}>
    <LiveBadgeContext.Provider value={liveBadges}>
    <div
      className="flex flex-col overflow-hidden"
      style={{
        height: "100vh",
        background: isDark
          ? "linear-gradient(160deg, #000508 0%, #010918 60%, #000305 100%)"
          : "linear-gradient(160deg, #D2DDEF 0%, #DCE8F6 60%, #CCDAEC 100%)",
        position: "relative",
      }}
    >
      {/* Ambient grid */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `linear-gradient(${isDark ? "rgba(0,212,255,0.025)" : "rgba(0,71,171,0.025)"} 1px, transparent 1px), linear-gradient(90deg, ${isDark ? "rgba(0,212,255,0.025)" : "rgba(0,71,171,0.025)"} 1px, transparent 1px)`,
            backgroundSize: "48px 48px",
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background: isDark
              ? "radial-gradient(ellipse 55% 40% at 72% 22%, rgba(0,212,255,0.04) 0%, transparent 60%), radial-gradient(ellipse 45% 35% at 28% 78%, rgba(0,212,255,0.03) 0%, transparent 55%)"
              : "radial-gradient(ellipse 55% 40% at 72% 22%, rgba(0,71,171,0.09) 0%, transparent 60%)",
          }}
        />
      </div>

      <div className="relative z-10 flex flex-col h-full">
        <NavBar
          session={session}
          isDark={isDark}
          onSignOut={() => { clearSession(); clearIdentity(); clearSetup(); router.replace("/login"); }}
        />

        <div className="flex flex-1 overflow-hidden">
          <Sidebar
            isDark={isDark}
            selectedId={selectedId}
            onSelect={handleSelectObject}
            collapsed={sidebarCollapsed}
            onToggle={() => setSidebarCollapsed(v => !v)}
          />

          {/* Main workspace panel */}
          <div
            className="flex-1 overflow-hidden flex flex-col"
            style={{
              background: isDark ? "rgba(1,9,24,0.42)" : "rgba(218,232,255,0.60)",
              backdropFilter: "blur(8px)",
              WebkitBackdropFilter: "blur(8px)",
            }}
          >
            {sfDisconnected && (
              <div role="alert" className="mx-5 mt-3 shrink-0 rounded-xl px-4 py-3 flex flex-wrap items-center gap-3"
                style={{ background: isDark ? "rgba(255,64,102,0.08)" : "rgba(255,64,102,0.07)", border: "1px solid rgba(255,64,102,0.45)" }}>
                <span style={{ color: "#FF4066" }}><Ic n="alert" s={16} /></span>
                <div className="flex-1 min-w-[240px]">
                  <p className="text-[12.5px] font-semibold" style={{ color: isDark ? "rgba(255,200,210,0.95)" : "rgba(120,10,30,0.92)" }}>Salesforce connection ended</p>
                  <p className="text-[11.5px]" style={{ color: isDark ? "rgba(220,190,200,0.8)" : "rgba(90,20,40,0.8)" }}>
                    The app is no longer signed in to Salesforce on the server (the Salesforce session expired or was revoked), so nothing can be read or created until you reconnect. You&apos;ll come straight back to this page.
                  </p>
                </div>
                <motion.button
                  type="button"
                  onClick={() => router.push(beginSalesforceReconnect())}
                  className="text-[12px] font-semibold px-4 py-2 rounded-lg flex items-center gap-2 cursor-pointer"
                  style={{ background: "linear-gradient(135deg, #1E90FF 0%, #00D4FF 100%)", color: "rgba(0,10,20,0.92)" }}
                  whileHover={{ scale: 1.025 }} whileTap={{ scale: 0.97 }}
                >
                  <Ic n="refresh" s={13} /> Reconnect Salesforce
                </motion.button>
              </div>
            )}
            <AnimatePresence mode="wait">
              {mode === "browse" && (
                <motion.div
                  key="browse"
                  initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                  transition={{ duration: 0.2 }}
                  className="flex flex-col h-full overflow-hidden"
                >
                  {intro}
                  <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                  {selectedObj.groupId === "ramp" ? (
                    <RampWorkspace
                      key={rampNav}
                      isDark={isDark}
                      initialView={selectedObj.rampView ?? "home"}
                      onViewChange={handleRampViewChange}
                    />
                  ) : selectedObj.groupId === "usage" ? (
                    <UsageWorkspace key={usageNav} isDark={isDark} initialSection={selectedObj.usageSection ?? "home"} onSectionChange={handleUsageSectionChange} onOpenAppModule={openAppModule} />
                  ) : selectedObj.groupId === "dro" ? (
                    <DroWorkspace key={droNav} isDark={isDark} initialSection={selectedObj.droSection ?? "home"} onSectionChange={handleDroSectionChange} onOpenAppModule={openAppModule} />
                  ) : selectedObj.groupId === "lifecycle" ? (
                    <AssetLifecycleWorkspace key={lifecycleNav} isDark={isDark} initialSection={selectedObj.lifecycleSection ?? "assets"} onSectionChange={handleLifecycleSectionChange} />
                  ) : selectedObj.groupId === "taxes" ? (
                    <TaxesWorkspace
                      key={taxesNav.token}
                      isDark={isDark}
                      initial={taxesNav.initial}
                      onUrlChange={handleTaxesUrlChange}
                      onOpenAppModule={openAppModule}
                    />
                  ) : selectedObj.groupId === "billing" ? (
                    <BillingWorkspace
                      key={billingNav.token}
                      isDark={isDark}
                      initial={billingNav.initial}
                      onUrlChange={patch => { updateUrl({ ...patch }); setBillingActive({ moduleKey: patch.bm, view: patch.bv }); }}
                      onActiveModuleChange={handleBillingModuleChange}
                      onOpenAppModule={openAppModule}
                    />
                  ) : selectedObj.id === "revenue-core" ? (
                    <RevenueCoreDashboard isDark={isDark} onNavigate={openRevenueCoreTarget} />
                  ) : selectedObj.id === "products" ? (
                    productsModuleView ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Products Dashboard" onBack={() => setProductsModuleView(null)}>
                        {productsModuleView.mode === "choose-type" ? (
                          <ProductCreationChooser
                            isDark={isDark}
                            onChooseSingle={() => setProductsModuleView({ mode: "create" })}
                            onChooseMultiple={() => setProductsModuleView({ mode: "create-multi" })}
                          />
                        ) : productsModuleView.mode === "create" ? (
                          <RCProductWorkspace isDark={isDark} onCancel={() => setProductsModuleView(null)} />
                        ) : productsModuleView.mode === "create-multi" ? (
                          <MultiProductWorkspace isDark={isDark} onCancel={() => setProductsModuleView(null)} />
                        ) : productsModuleView.mode === "history" ? (
                          <ProductHistoryList
                            isDark={isDark}
                            refreshToken={productsHistoryRefreshToken}
                            onOpenImportHistory={() => { setProductsImportStartWithHistory(true); setProductsModuleView({ mode: "import" }); }}
                            onEditProduct={productId => setProductsModuleView({ mode: "edit", productId })}
                            onViewConfiguration={productId => setProductsModuleView({ mode: "configuration", productId })}
                            onViewBilling={productId => openBillingView("product", null, productId)}
                          />
                        ) : productsModuleView.mode === "configuration" ? (
                          <ProductConfigurationWorkspace isDark={isDark} initialProductId={productsModuleView.productId ?? null} />
                        ) : productsModuleView.mode === "edit" ? (
                          <RCProductWorkspace
                            isDark={isDark}
                            editProductId={productsModuleView.productId}
                            onCancel={() => setProductsModuleView({ mode: "history" })}
                            onSaved={() => {
                              setProductsHistoryRefreshToken(v => v + 1);
                              setProductsModuleView({ mode: "history" });
                            }}
                          />
                        ) : (
                          <ProductImportWizard isDark={isDark} onBack={() => setProductsModuleView(null)} startWithHistory={productsImportStartWithHistory} />
                        )}
                      </DashboardModuleFrame>
                    ) : (
                      <ProductsDashboard
                        isDark={isDark}
                        onNavigate={target => {
                          if (target.mode === "catalog") { handleSelectObject("catalogs"); return; }
                          if (target.mode === "attributes") { handleSelectObject("attributes"); return; }
                          if (target.mode === "billing") { handleSelectObject("billing"); return; }
                          if (target.mode === "billing-assign") { openBillingView("assign", null, null); return; }
                          if (target.mode === "import") setProductsImportStartWithHistory(false);
                          setProductsModuleView({ mode: target.mode });
                        }}
                      />
                    )
                  ) : selectedObj.id === "bundles" ? (
                    bundlesModuleView ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Bundle Workspace" onBack={() => setBundlesModuleView(null)}>
                        {bundlesModuleView.mode === "create" ? (
                          <BundleOrchestrationWorkspace
                            isDark={isDark}
                            onViewBundle={bundleId => setBundlesModuleView({ mode: "detail", bundleId })}
                            onEditBundle={bundleId => setBundlesModuleView({ mode: "edit", bundleId })}
                          />
                        ) : bundlesModuleView.mode === "history" || bundlesModuleView.mode === "catalog" ? (
                          <BundleHistoryList
                            isDark={isDark}
                            catalogMode={bundlesModuleView.mode === "catalog"}
                            refreshToken={bundlesHistoryRefreshToken}
                            onView={bundleId => setBundlesModuleView({ mode: "detail", bundleId })}
                            onEdit={bundleId => setBundlesModuleView({ mode: "edit", bundleId })}
                          />
                        ) : bundlesModuleView.mode === "detail" && bundlesModuleView.bundleId ? (
                          <BundleDetailView
                            isDark={isDark}
                            bundleId={bundlesModuleView.bundleId}
                            onBack={() => setBundlesModuleView({ mode: "history" })}
                            onEdit={() => setBundlesModuleView({ mode: "edit", bundleId: bundlesModuleView.bundleId })}
                          />
                        ) : bundlesModuleView.mode === "edit" && bundlesModuleView.bundleId ? (
                          <BundleEditWorkspace
                            isDark={isDark}
                            bundleId={bundlesModuleView.bundleId}
                            onCancel={() => setBundlesModuleView({ mode: "history" })}
                            onSaved={() => { setBundlesHistoryRefreshToken(v => v + 1); setBundlesModuleView({ mode: "history" }); }}
                          />
                        ) : bundlesModuleView.mode === "import" ? (
                          <BundleImportWizard isDark={isDark} onBack={() => { setBundlesHistoryRefreshToken(v => v + 1); setBundlesModuleView(null); }} />
                        ) : bundlesModuleView.mode === "dependencies" ? (
                          <BundleDependenciesView
                            isDark={isDark}
                            onOpenBundle={bundleId => setBundlesModuleView({ mode: "detail", bundleId })}
                            onBack={() => setBundlesModuleView(null)}
                          />
                        ) : (
                          <BundleComponentsView
                            isDark={isDark}
                            onOpenBundle={bundleId => setBundlesModuleView({ mode: "detail", bundleId })}
                            onBack={() => setBundlesModuleView(null)}
                          />
                        )}
                      </DashboardModuleFrame>
                    ) : (
                      <BundlesDashboard isDark={isDark} onNavigate={target => setBundlesModuleView({ mode: target.mode })} />
                    )
                  ) : selectedObj.id === "quotes" ? (
                    quotesModuleView?.mode === "import" ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Quotes Dashboard" onBack={() => setQuotesModuleView(null)}>
                        <QuoteImportWizard isDark={isDark} onBack={() => setQuotesModuleView(null)} />
                      </DashboardModuleFrame>
                    ) : quotesModuleView ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Quotes Dashboard" onBack={() => setQuotesModuleView(null)}>
                        <QuotesModule
                          isDark={isDark}
                          initialView={appDeepLink?.module === "quotes" || initialUrlRef.current.qv === "workspace" ? "workspace" : quotesModuleView.mode}
                          initialWorkspaceId={(appDeepLink?.module === "quotes" ? appDeepLink.id : initialUrlRef.current.qid) ?? undefined}
                          initialTab={initialUrlRef.current.qtab ?? undefined}
                          onNavigate={patch => updateUrl({ ...patch })}
                        />
                      </DashboardModuleFrame>
                    ) : (
                      <QuotesDashboard isDark={isDark} onNavigate={view => setQuotesModuleView(view)} />
                    )
                  ) : selectedObj.id === "orders" ? (
                    ordersModuleView?.mode === "import" ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Orders Dashboard" onBack={() => setOrdersModuleView(null)}>
                        <OrderImportWizard isDark={isDark} onBack={() => setOrdersModuleView(null)} />
                      </DashboardModuleFrame>
                    ) : ordersModuleView ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Orders Dashboard" onBack={() => setOrdersModuleView(null)}>
                        <OrdersModule
                          isDark={isDark}
                          initialView={appDeepLink?.module === "orders" || initialUrlRef.current.ov === "workspace" ? "workspace" : ordersModuleView.mode}
                          initialWorkspaceId={(appDeepLink?.module === "orders" ? appDeepLink.id : initialUrlRef.current.oid) ?? undefined}
                          initialTab={initialUrlRef.current.otab ?? undefined}
                          onNavigate={patch => updateUrl({ ...patch })}
                          onContinueBilling={id => openBillingView("order", null, id)}
                        />
                      </DashboardModuleFrame>
                    ) : (
                      <OrdersDashboard isDark={isDark} onNavigate={view => { if (view.mode === "billing") handleSelectObject("billing-schedules"); else setOrdersModuleView({ mode: view.mode }); }} />
                    )
                  ) : selectedObj.id === "contracts" ? (
                    contractsModuleView?.mode === "import" ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Contracts Dashboard" onBack={() => setContractsModuleView(null)}>
                        <ContractImportWizard isDark={isDark} onBack={() => setContractsModuleView(null)} />
                      </DashboardModuleFrame>
                    ) : contractsModuleView ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Contracts Dashboard" onBack={() => setContractsModuleView(null)}>
                        <ContractsModule
                          isDark={isDark}
                          initialView={
                            appDeepLink?.module === "contracts" || initialUrlRef.current.cv === "workspace" ? "workspace"
                              : initialUrlRef.current.cv === "docusign-settings" ? "docusign-settings"
                              : contractsModuleView.mode
                          }
                          initialWorkspaceId={(appDeepLink?.module === "contracts" ? appDeepLink.id : initialUrlRef.current.cid) ?? undefined}
                          initialTab={initialUrlRef.current.ctab ?? undefined}
                          onNavigate={patch => updateUrl({ ...patch })}
                        />
                      </DashboardModuleFrame>
                    ) : (
                      <ContractsDashboard isDark={isDark} onNavigate={view => setContractsModuleView(view)} />
                    )
                  ) : selectedObj.id === "pricing-rules" ? (
                    pricingRulesModuleView ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Pricing Rules Dashboard" onBack={() => setPricingRulesModuleView(null)}>
                        <PricingRulesModule
                          isDark={isDark}
                          initialView={pricingRulesModuleView.mode}
                          onNavigate={patch => updateUrl({ ...patch })}
                        />
                      </DashboardModuleFrame>
                    ) : (
                      <PricingRulesDashboard isDark={isDark} onNavigate={view => setPricingRulesModuleView(view)} />
                    )
                  ) : selectedObj.id === "attributes" ? (
                    attributesModuleView ? (
                      <DashboardModuleFrame isDark={isDark} backLabel="Back to Attribute Workspace" onBack={() => setAttributesModuleView(null)}>
                        {attributesModuleView.mode === "create" ? (
                          <RCAAttributeStudio isDark={isDark} />
                        ) : attributesModuleView.mode === "history" || attributesModuleView.mode === "catalog" ? (
                          <AttributeHistoryList
                            isDark={isDark}
                            catalogMode={attributesModuleView.mode === "catalog"}
                            refreshToken={attributesHistoryRefreshToken}
                            onView={attributeId => setAttributesModuleView({ mode: "detail", attributeId })}
                            onEdit={attributeId => setAttributesModuleView({ mode: "edit", attributeId })}
                          />
                        ) : attributesModuleView.mode === "detail" && attributesModuleView.attributeId ? (
                          <AttributeDetailView
                            isDark={isDark}
                            attributeId={attributesModuleView.attributeId}
                            onBack={() => setAttributesModuleView({ mode: "history" })}
                            onEdit={() => setAttributesModuleView({ mode: "edit", attributeId: attributesModuleView.attributeId })}
                          />
                        ) : attributesModuleView.mode === "edit" && attributesModuleView.attributeId ? (
                          <AttributeEditWorkspace
                            isDark={isDark}
                            attributeId={attributesModuleView.attributeId}
                            onCancel={() => setAttributesModuleView({ mode: "history" })}
                            onSaved={() => { setAttributesHistoryRefreshToken(v => v + 1); setAttributesModuleView({ mode: "history" }); }}
                          />
                        ) : (
                          <AttributeImportWizard isDark={isDark} onBack={() => setAttributesModuleView(null)} />
                        )}
                      </DashboardModuleFrame>
                    ) : (
                      <AttributesDashboard isDark={isDark} onNavigate={target => setAttributesModuleView({ mode: target.mode })} />
                    )
                  ) : crmId && crmView ? (
                    <DashboardModuleFrame isDark={isDark} backLabel={"Back to " + selectedObj.label + " Dashboard"} onBack={() => setCrmView(null)}>
                      {crmView.mode === "import" ? (
                        <CrmImportWizard key={crmId} isDark={isDark} object={crmId} meta={crmMeta[crmId] ?? null} onBack={() => { setCrmView(null); setCrmRefresh(n => n + 1); }} />
                      ) : crmView.mode === "history" && isHistoryCrmObject(crmId) ? (
                        <CrmHistory key={crmId} isDark={isDark} object={crmId} meta={crmMeta[crmId] ?? null} onChanged={() => setCrmRefresh(n => n + 1)} />
                      ) : crmView.mode === "convert" && crmId === "leads" ? (
                        <CrmLeadConvert isDark={isDark} onChanged={() => setCrmRefresh(n => n + 1)} />
                      ) : crmView.mode === "relationships" && (crmId === "accounts" || crmId === "contacts") ? (
                        <CrmRelationshipMap key={crmId} isDark={isDark} object={crmId} />
                      ) : (crmView.mode === "escalate" || crmView.mode === "assign") && crmId === "cases" ? (
                        <CrmCaseActions key={crmView.mode} isDark={isDark} mode={crmView.mode} onChanged={() => setCrmRefresh(n => n + 1)} />
                      ) : null}
                    </DashboardModuleFrame>
                  ) : (
                    <>
                      <AICommandBar
                        isDark={isDark}
                        value={commandValue}
                        onChange={setCommandValue}
                        busy={promptBusy}
                        onSubmit={() => {
                          if (crmId) { void handleCrmPrompt(); return; }
                          if (commandValue.trim()) {
                            showToast("AI command queued — processing asynchronously", "info");
                            setCommandValue("");
                          }
                        }}
                      />
                      <ObjectWorkspace
                        obj={displayObj}
                        isDark={isDark}
                        onLaunch={handleLaunchWorkflow}
                        {...(crmId && crmStats[crmId] ? { recentActivity: crmStats[crmId]!.recent, recentActivityLabel: "Recently created " + selectedObj.label.toLowerCase() } : {})}
                      />
                    </>
                  )}
                  </div>
                </motion.div>
              )}

              {(mode === "workflow" || mode === "preview") && (
                <motion.div
                  key="form"
                  initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
                  className="flex flex-col h-full overflow-hidden"
                >
                  {intro}
                  <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                  {mode === "workflow" ? (
                    <WorkflowForm
                      obj={displayObj}
                      isDark={isDark}
                      formData={formData}
                      onChange={handleFieldChange}
                      onPick={handleLookupPick}
                      onPreview={() => setMode("preview")}
                      onCancel={handleCancelWorkflow}
                      promptResult={promptResult}
                      onDismissPrompt={() => setPromptResult(null)}
                      aiPrompt={crmId ? {
                        objectId: crmId, prompt: aiPrompt, onPromptChange: setAiPrompt, generating: promptBusy,
                        onGenerate: () => void generateFromPrompt(aiPrompt),
                        related: relatedPlan,
                        onToggleRelated: ref => setRelatedPlan(prev => (prev ? { ...prev, included: { ...prev.included, [ref]: !prev.included[ref] } } : prev)),
                      } : null}
                    />
                  ) : (
                    <PreviewPanel
                      obj={displayObj}
                      meta={crmId ? crmMeta[crmId] ?? null : null}
                      isDark={isDark}
                      formData={formData}
                      saving={saving}
                      onBack={() => setMode("workflow")}
                      onCreate={handleCreateRecord}
                      onCancel={handleCancelWorkflow}
                    />
                  )}
                  </div>
                </motion.div>
              )}

              {mode === "success" && (
                <motion.div
                  key="success"
                  initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}
                  transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                  className="flex flex-col h-full"
                >
                  <SuccessPanel
                    obj={selectedObj}
                    isDark={isDark}
                    recordId={createdRecordId}
                    onCreateAnother={() => { setMode("workflow"); setFormData(crmId ? { ...(crmMeta[crmId]?.defaults ?? {}) } : {}); setCreatedRecordId(null); setAiPrompt(""); setRelatedPlan(null); }}
                    onReturn={handleSuccessReturn}
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
    </LiveBadgeContext.Provider>
    </ModuleIntroContext.Provider>
  );
}

"use client";

import { createContext, useContext } from "react";

/**
 * Which API the attribute pricing screens talk to. The default is the Attribute-Based Pricing Procedure Combination card's
 * own API, so those screens behave exactly as before. The Reusable Attribute Based Pricing card wraps the same screens with its own
 * API (one reusable Salesforce pricing procedure for every product) and its own wording.
 */
export interface AbpcApi {
  base: string;
  /** True on the Reusable Attribute Based Pricing card: one Salesforce pricing procedure is reused for every product. */
  shared: boolean;
  /** Default name for a new procedure, from the product name. */
  procedureName: (productName: string) => string;
  title: string;
}

export const COMBINATION_API: AbpcApi = {
  base: "/api/pricing-rules/attribute-combination",
  shared: false,
  procedureName: p => `${p} Attribute Pricing Combination`,
  title: "Attribute-Based Pricing Procedure Combination",
};

export const SHARED_API: AbpcApi = {
  base: "/api/pricing-rules/attribute-shared",
  shared: true,
  procedureName: p => `${p} Attribute Based Pricing`,
  title: "Attribute Based Pricing Procedure",
};

const Ctx = createContext<AbpcApi>(COMBINATION_API);
export const AbpcApiProvider = Ctx.Provider;
export const useAbpcApi = () => useContext(Ctx);

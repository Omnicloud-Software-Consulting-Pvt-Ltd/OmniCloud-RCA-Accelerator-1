/**
 * Salesforce's product search index (what "Browse Catalogs" in the quote line editor shows) only contains products that
 * sit in a category of a catalog. A product created without one works in the app but never appears there, however often
 * the index is rebuilt.
 */
export const NOT_IN_CATALOG_MESSAGE =
  "No catalog and category: Salesforce's Browse Catalogs (quote line editor) won't list this product. Add a catalog and a category to make it searchable there.";

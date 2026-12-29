/** Shown wherever a pricing procedure could be deleted, deactivated or replaced (safe for client and server code). */
export const SETUP_SELECTION_NOTE =
  "Salesforce also keeps its own default pricing procedure selection in Setup → Revenue Settings → \"Set Up Salesforce Pricing\". " +
  "It isn't available through any Salesforce API, so this app can't check it. If the procedure chosen there is deleted, Salesforce " +
  "clears the selection and every quote and order fails to price with \"There was an error retrieving the default pricing procedure\". " +
  "Before deleting or deactivating a pricing procedure, open that Setup page and make sure a different procedure is selected.";

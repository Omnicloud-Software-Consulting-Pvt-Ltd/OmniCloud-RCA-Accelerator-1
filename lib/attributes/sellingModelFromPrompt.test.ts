/**
 * Prompt-created products get ONLY the selling model the prompt names (no default One Time).
 * Run: `npx tsx --test lib/attributes/sellingModelFromPrompt.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolvePromptSellingModel, sellingModelTypeOf } from "./sellingModelFromPrompt";

test("no selling model in the prompt → none (not One Time), even if the AI suggests one", () => {
  const prompt = "Smart Washing Machine with Wash Capacity 7kg, 8kg; Wash Program Quick, Eco; Energy Rating 4 star, 5 star";
  assert.equal(resolvePromptSellingModel(prompt, "One Time"), "");
  assert.equal(resolvePromptSellingModel(prompt, "Evergreen - Monthly"), "");
  assert.equal(resolvePromptSellingModel(prompt), "");
});

test("term based with a frequency → exactly that one", () => {
  assert.equal(resolvePromptSellingModel("Gaming laptop, term based yearly, RAM 16GB or 32GB"), "Term Based - Yearly");
  assert.equal(resolvePromptSellingModel("Router sold on a term-based monthly plan"), "Term Based - Monthly");
  assert.equal(resolvePromptSellingModel("Lease billed quarterly"), "Term Based - Quarterly");
  assert.equal(resolvePromptSellingModel("Fixed term contract, billed annually"), "Term Based - Yearly");
});

test("evergreen / subscription and one time", () => {
  assert.equal(resolvePromptSellingModel("Cloud backup subscription billed every month"), "Evergreen - Monthly");
  assert.equal(resolvePromptSellingModel("Evergreen yearly antivirus"), "Evergreen - Yearly");
  assert.equal(resolvePromptSellingModel("Headphones, one-time purchase"), "One Time");
});

test("frequency missing from the prompt: the AI's frequency is used only for the same type, else Monthly", () => {
  assert.equal(resolvePromptSellingModel("Term based laptop", "Term Based - Yearly"), "Term Based - Yearly");
  assert.equal(resolvePromptSellingModel("Term based laptop", "One Time"), "Term Based - Monthly");
});

test("words that aren't selling wording don't count", () => {
  assert.equal(resolvePromptSellingModel("Laptop with long-term warranty of 24 months"), "");
});

test("selling model type", () => {
  assert.equal(sellingModelTypeOf(""), "");
  assert.equal(sellingModelTypeOf("Term Based - Yearly"), "TermDefined");
  assert.equal(sellingModelTypeOf("Evergreen - Monthly"), "Evergreen");
  assert.equal(sellingModelTypeOf("One Time"), "OneTime");
});

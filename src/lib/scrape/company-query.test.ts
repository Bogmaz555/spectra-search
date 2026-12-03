import assert from "node:assert/strict";
import test from "node:test";
import { extractRegistryIds, isValidNip } from "./krs.ts";
import {
  buildCompanyLeads,
  discoverySkipProviderIds,
  isBusinessDiscoveryQuery,
  isScientificQuery,
} from "./company-query.ts";
import { isChallengeText } from "./crawl-quality.ts";

test("NIP checksum and Maspex snippet extraction", () => {
  const snippet =
    "Maspex Wadowice · NIP 5512617657 · KRS 0000898248 · REGON 122850880 · ul. Legionów 37, 34-100 Wadowice";
  assert.equal(isValidNip("5512617657"), true);
  const ids = extractRegistryIds(snippet);
  assert.equal(ids.nip, "5512617657");
  assert.equal(ids.krs, "0000898248");
  assert.equal(ids.regon, "122850880");
});

test("business discovery disables arXiv but not science queries", () => {
  assert.equal(isBusinessDiscoveryQuery("producenci mebli Podkarpacie"), true);
  assert.equal(isBusinessDiscoveryQuery("Maspex Wadowice NIP KRS"), true);
  assert.equal(discoverySkipProviderIds("producenci żywności w małopolsce").includes("arxiv"), true);
  assert.equal(discoverySkipProviderIds("transformer architecture arxiv").includes("arxiv"), false);
  assert.equal(isScientificQuery("transformer architecture arxiv"), true);
});

test("challenge pages are detected", () => {
  assert.equal(isChallengeText("<html>Just a moment...</html>"), true);
  assert.equal(isChallengeText("Vercel Security Checkpoint"), true);
  assert.equal(isChallengeText("<title>Firma</title><p>Opis działalności producenta.</p>"), false);
});

test("company leads are built from Serp-style hits", () => {
  const leads = buildCompanyLeads([
    {
      title: "Maspex Wadowice",
      url: "https://maspex.com",
      snippet: "NIP 5512617657, KRS 0000898248, 34-100 Wadowice",
      source: "serpapi",
    },
    {
      title: "Attention",
      url: "https://arxiv.org/abs/1",
      snippet: "paper",
      source: "arxiv",
    },
  ]);
  assert.equal(leads.length, 1);
  assert.equal(leads[0].nip, "5512617657");
  assert.equal(leads[0].krs, "0000898248");
  assert.equal(leads[0].city, "Wadowice");
});
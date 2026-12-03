import assert from "node:assert/strict";
import test from "node:test";
import { companyNameSignals } from "./company-names.ts";
import { extractRegistryIds, isValidNip, searchKrsByCompanyName } from "./krs.ts";
import {
  buildCompanyLeads,
  discoverySkipProviderIds,
  guessCompanyName,
  hasPositiveBusinessSignal,
  isBusinessDiscoveryQuery,
  isExplicitCompanyNameQuery,
  isIndustryListingQuery,
  isScientificQuery,
  mergeRegistryIntoLeads,
  registryIdsFromHits,
} from "./company-query.ts";
import { isChallengeText } from "./crawl-quality.ts";
import { crawlLoopGuards } from "./limits.ts";

test("NIP checksum and Maspex snippet extraction", () => {
  const snippet =
    "Maspex Wadowice · NIP 5512617657 · KRS 0000898248 · REGON 122850880 · ul. Legionów 37, 34-100 Wadowice";
  assert.equal(isValidNip("5512617657"), true);
  const ids = extractRegistryIds(snippet);
  assert.equal(ids.nip, "5512617657");
  assert.equal(ids.krs, "0000898248");
  assert.equal(ids.regon, "122850880");
});

test("company name gate whitelist", () => {
  assert.equal(companyNameSignals("Maspex Wadowice NIP KRS"), true);
  assert.equal(isExplicitCompanyNameQuery("Maspex Wadowice NIP KRS"), true);
  assert.equal(isExplicitCompanyNameQuery("Maspex sp. z o.o."), true);
  assert.equal(guessCompanyName("Maspex sp. z o.o.", []), "Maspex");
  assert.equal(isExplicitCompanyNameQuery("meble biurowe Lublin"), false);
  assert.equal(isExplicitCompanyNameQuery("kawa Rzeszów"), false);
  assert.equal(companyNameSignals("Maspex Wadowice"), true);
  assert.equal(guessCompanyName("meble biurowe Lublin", []), undefined);
  assert.equal(guessCompanyName("kawa Rzeszów", []), undefined);
});

test("arxiv only with positive business signal", () => {
  assert.equal(hasPositiveBusinessSignal("producenci mebli Podkarpacie"), true);
  assert.equal(isBusinessDiscoveryQuery("producenci mebli Podkarpacie"), true);
  assert.equal(discoverySkipProviderIds("producenci żywności w małopolsce").includes("arxiv"), true);
  assert.equal(discoverySkipProviderIds("meble biurowe Lublin").includes("arxiv"), false);
  assert.equal(discoverySkipProviderIds("kawa Rzeszów").includes("arxiv"), false);
  assert.equal(discoverySkipProviderIds("Maspex Wadowice").includes("arxiv"), false);
  assert.equal(discoverySkipProviderIds("transformer architecture arxiv").includes("arxiv"), false);
  assert.equal(isScientificQuery("transformer architecture arxiv"), true);
  assert.equal(isIndustryListingQuery("producenci mebli Podkarpacie"), true);
  assert.equal(isExplicitCompanyNameQuery("producenci mebli Podkarpacie"), false);
});

test("registry ids are taken per hit not a merged blob", () => {
  const ids = registryIdsFromHits([
    { title: "Bez rejestru", url: "https://a.example", snippet: "Opis bez numerów.", source: "ddg" },
    {
      title: "Maspex",
      url: "https://maspex.com",
      snippet: "NIP 5512617657 KRS 0000898248",
      source: "serpapi",
    },
  ]);
  assert.equal(ids.nip, "5512617657");
});

test("snippet does not pair NIP and KRS from different segments", () => {
  const mixed =
    "Firma A · NIP 5512617657, opis działalności\nFirma B · KRS 0000111111, inna lokalizacja";
  const ids = extractRegistryIds(mixed);
  assert.equal(ids.nip, "5512617657");
  assert.equal(ids.krs, undefined);
});

test("merge registry skips conflicting ids", () => {
  const leads = buildCompanyLeads([
    {
      title: "Maspex Wadowice",
      url: "https://maspex.com",
      snippet: "NIP 5512617657",
      source: "serpapi",
    },
  ]);
  const merged = mergeRegistryIntoLeads(leads, { krs: "0000111111", nip: "9999999999" });
  assert.equal(merged[0].nip, "5512617657");
  assert.equal(merged[0].krs, undefined);
});

test("merge registry picks best lead not the first row", () => {
  const leads = [
    {
      name: "Inna firma",
      url: "https://inna.pl",
      snippet: "Opis",
      source: "ddg",
    },
    {
      name: "Maspex Wadowice",
      url: "https://maspex.com",
      snippet: "Producent żywności",
      source: "serpapi",
    },
  ];
  const merged = mergeRegistryIntoLeads(leads, {
    krs: "0000898248",
    name: "MASPEX WADOWICE SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
  });
  assert.equal(merged[0].krs, undefined);
  assert.equal(merged[1].krs, "0000898248");
});

test("single-word KRS search is rejected", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return new Response(JSON.stringify({ content: [{ krs: "0000111111", nazwa: "OKNA SP. Z O.O." }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const hit = await searchKrsByCompanyName("Okna", { fetchImpl });
  assert.equal(hit, null);
  assert.equal(called, false);
});

test("challenge pages are detected", () => {
  assert.equal(isChallengeText("<html>Just a moment...</html>"), true);
  assert.equal(isChallengeText("Vercel Security Checkpoint"), true);
  assert.equal(isChallengeText("<title>Firma</title><p>Opis działalności producenta.</p>"), false);
});

test("deep crawl loop guards cap rows and iterations", () => {
  const deep = crawlLoopGuards("deep", 10, 10);
  assert.equal(deep.maxSourceRows, 10);
  assert.equal(deep.maxCrawlIterations, 50);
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
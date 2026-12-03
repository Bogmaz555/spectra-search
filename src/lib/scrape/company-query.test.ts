import assert from "node:assert/strict";
import test from "node:test";
import { extractRegistryIds, isValidNip } from "./krs.ts";
import {
  buildCompanyLeads,
  discoverySkipProviderIds,
  guessCompanyName,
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

test("business discovery disables arXiv but not science queries", () => {
  assert.equal(isBusinessDiscoveryQuery("producenci mebli Podkarpacie"), true);
  assert.equal(isIndustryListingQuery("producenci mebli Podkarpacie"), true);
  assert.equal(isExplicitCompanyNameQuery("producenci mebli Podkarpacie"), false);
  assert.equal(guessCompanyName("producenci mebli Podkarpacie", []), undefined);
  assert.equal(isBusinessDiscoveryQuery("Maspex Wadowice"), true);
  assert.equal(isExplicitCompanyNameQuery("Maspex Wadowice"), true);
  assert.equal(isExplicitCompanyNameQuery("meble Podkarpacie"), false);
  assert.equal(isExplicitCompanyNameQuery("tapicerka samochodowa Rzeszów"), false);
  assert.equal(isExplicitCompanyNameQuery("bitcoin"), false);
  assert.equal(guessCompanyName("meble Podkarpacie", []), undefined);
  assert.equal(guessCompanyName("bitcoin", [{ title: "Bitcoin", url: "https://x.com", snippet: "", source: "ddg" }]), undefined);
  assert.equal(discoverySkipProviderIds("producenci żywności w małopolsce").includes("arxiv"), true);
  assert.equal(discoverySkipProviderIds("transformer architecture arxiv").includes("arxiv"), false);
  assert.equal(isScientificQuery("transformer architecture arxiv"), true);
  assert.equal(isBusinessDiscoveryQuery("GPT-4 benchmark"), false);
  assert.equal(isBusinessDiscoveryQuery("RFC 7231 caching"), false);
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
  const firstOnly = extractRegistryIds("Bez rejestru\nOpis bez numerów.");
  assert.equal(firstOnly.nip, undefined);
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

test("merge registry only into matching lead and keep lead title", () => {
  const leads = buildCompanyLeads([
    {
      title: "Maspex Wadowice",
      url: "https://maspex.com",
      snippet: "NIP 5512617657",
      source: "serpapi",
    },
    {
      title: "Inna firma",
      url: "https://inna.pl",
      snippet: "Opis",
      source: "ddg",
    },
  ]);
  const merged = mergeRegistryIntoLeads(leads, {
    krs: "0000898248",
    nip: "5512617657",
    name: "MASPEX WADOWICE SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
  });
  assert.equal(merged[0].name, "Maspex Wadowice");
  assert.equal(merged[0].krs, "0000898248");
  assert.equal(merged[1].krs, undefined);
  const untouched = mergeRegistryIntoLeads(leads, {
    krs: "0000111111",
    name: "Obca spółka",
  });
  assert.equal(untouched[0].krs, undefined);
  assert.equal(untouched[1].krs, undefined);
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
  const capex = crawlLoopGuards("capex", 6, 6);
  assert.ok(capex.maxCrawlIterations <= 50);
  assert.ok(capex.maxSourceRows <= 12);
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
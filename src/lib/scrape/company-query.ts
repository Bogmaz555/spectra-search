import {
  LEGAL_FORM_RE,
  QUOTED_NAME_RE,
  companyNameSignals,
  stripLegalFormForSearch,
  stripRegistryLabels,
} from "./company-names.ts";
import { extractRegistryIds, krsNameMatchScore, significantTokens, tokenOverlap } from "./krs.ts";
import type { CompanyLead, SearchHit } from "./types.ts";

const BUSINESS_MARKERS =
  /\b(producent|producenta|producentów|producentami|producenci|firma|firmy|firmę|firm\b|spółka|spolka|przedsiębior|b2b|kupują|kupuje|integrator|integratorzy|integratorów|dostawc|dostawcy|dostawców|hurtownia|hurtownie|rynku|branży|branża|województw|woj\.|nip\b|krs\b|regon\b|katalog|paletyzator|pakując|automatyka|robotyzac)\b/i;

const INDUSTRY_LISTING_MARKERS =
  /\b(producenci|producentów|producentami|dostawcy|dostawców|dostawcami|integratorzy|integratorów|integratorami|firmy\b|firmom|przedsiębiorcy|hurtownie|katalog(?:i|u)?\s+firm|wyszukiwarka\s+firm)\b/i;

const SCIENTIFIC_MARKERS =
  /\b(arxiv|preprint|paper|publikacj|badani|eksperyment|fizyk|matematyk|model teoretyczn|sieć neuronow|deep learning|transformer|benchmark dataset|state of the art|sota|proof\b|theorem|algorytm uczenia)\b/i;

const SKIP_HOSTS =
  /(?:^|\.)((?:wikipedia|wikidata|github|news\.ycombinator|stackoverflow|stackexchange|arxiv)\.)/i;

export { companyNameSignals } from "./company-names.ts";

function isTechnicalLookupQuery(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (/\b(?:GPT|LLM|BERT|CUDA|RFC)\b/i.test(q)) return true;
  if (/\b\w+[-/]\d+\b/i.test(q)) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  const hasRegistryLabel = /\b(nip|krs|regon)\b/i.test(q);
  if (!hasRegistryLabel && tokens.some((t) => /\d/.test(t) && t.length <= 8)) return true;
  return false;
}

/** Industry / market listing (not a single company name). */
export function isIndustryListingQuery(query: string): boolean {
  return INDUSTRY_LISTING_MARKERS.test(query.trim());
}

/** Pozytywny sygnał B2B — bez domyślnego „każde zapytanie z 2 słowami”. */
export function hasPositiveBusinessSignal(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (BUSINESS_MARKERS.test(q) || isIndustryListingQuery(q)) return true;
  if (LEGAL_FORM_RE.test(q)) return true;
  const labeled = extractRegistryIds(q);
  if (labeled.krs || labeled.nip) return true;
  if (/\b(nip|krs|regon)\s*[:.\s]?\s*\d/i.test(q)) return true;
  if (/\b(nip|krs|regon)\b/i.test(q)) return true;
  return false;
}

/**
 * Query looks like a concrete company name (CapEx / KRS-by-name), not a sector search.
 */
export function isExplicitCompanyNameQuery(query: string): boolean {
  const q = query.trim();
  if (q.length < 2) return false;
  if (isIndustryListingQuery(q)) return false;
  if (isTechnicalLookupQuery(q)) return false;
  if (/\b(nip|krs|regon)\b/i.test(q) && companyNameSignals(q)) return true;
  if (BUSINESS_MARKERS.test(q) && !LEGAL_FORM_RE.test(q)) return false;
  return companyNameSignals(q);
}

/** Heuristic: B2B / firm discovery rather than academic research. */
export function isBusinessDiscoveryQuery(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (isScientificQuery(q)) return false;
  if (isTechnicalLookupQuery(q)) return false;
  return hasPositiveBusinessSignal(q);
}

/** When true, arXiv and similar academic feeds may run. */
export function isScientificQuery(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (SCIENTIFIC_MARKERS.test(q)) return true;
  if (/\b(uczenie maszynowe|machine learning|neural)\b/i.test(q) && !hasPositiveBusinessSignal(q)) return true;
  return false;
}

export function discoverySkipProviderIds(query: string): string[] {
  if (hasPositiveBusinessSignal(query) && !isScientificQuery(query)) {
    return ["arxiv"];
  }
  return [];
}

export function parseLocationFromSnippet(snippet: string): { city?: string; region?: string } {
  const sample = snippet.slice(0, 400);
  const region = sample.match(/(?:woj\.|województwo)\s*([\p{L}-]+)/iu)?.[1];
  const postalCity = sample.match(/(\d{2}-\d{3})\s+([\p{L}-]+(?:\s+[\p{L}-]+)?)/u);
  const city = postalCity?.[2] ?? sample.match(/\b(?:miasto|siedziba)\s*[:-]?\s*([\p{L}-]+)/iu)?.[1];
  return {
    ...(city ? { city: city.trim() } : {}),
    ...(region ? { region: region.trim() } : {}),
  };
}

function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function leadName(hit: SearchHit): string {
  const title = hit.title?.trim();
  if (title && !isChallengeTextLite(title)) return title;
  try {
    return hostLabel(hit.url);
  } catch {
    return hit.title || hit.url;
  }
}

function isChallengeTextLite(text: string): boolean {
  return /just a moment|security checkpoint|bez tytułu/i.test(text);
}

function looksLikeHostnameName(name: string, url?: string): boolean {
  const host = url ? hostLabel(url).toLowerCase() : "";
  const norm = name.toLowerCase().replace(/\s+/g, "");
  return Boolean(host && (norm === host || norm === host.replace(/^www\./, "")));
}

/** First labeled NIP/KRS found across hits (each hit parsed separately). */
export function registryIdsFromHits(hits: SearchHit[]): { krs?: string; nip?: string } {
  for (const hit of hits) {
    const ids = extractRegistryIds(`${hit.title}\n${hit.snippet}`.slice(0, 8_000));
    if (ids.krs || ids.nip) return ids;
  }
  return {};
}

/** Build a de-duplicated company list from SerpAPI-style hits (snippets first). */
export function buildCompanyLeads(hits: SearchHit[], limit = 20): CompanyLead[] {
  const out: CompanyLead[] = [];
  const seen = new Set<string>();

  for (const hit of hits) {
    if (out.length >= limit) break;
    if (SKIP_HOSTS.test(hit.url)) continue;
    if (/arxiv\.org/i.test(hit.url)) continue;

    const blob = `${hit.title}\n${hit.snippet}`;
    const ids = extractRegistryIds(blob);
    const loc = parseLocationFromSnippet(hit.snippet);
    const name = leadName(hit);
    const key = ids.krs ?? ids.nip ?? `${name.toLowerCase()}|${hostLabel(hit.url)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      name,
      url: hit.url,
      snippet: hit.snippet.slice(0, 280),
      source: hit.source,
      ...(loc.city ? { city: loc.city } : {}),
      ...(loc.region ? { region: loc.region } : {}),
      ...(ids.nip ? { nip: ids.nip } : {}),
      ...(ids.krs ? { krs: ids.krs } : {}),
      ...(ids.regon ? { regon: ids.regon } : {}),
    });
  }
  return out;
}

export function guessCompanyName(query: string, hits: SearchHit[]): string | undefined {
  if (!companyNameSignals(query)) return undefined;
  const stripped = stripRegistryLabels(query);
  const quoted = query.match(QUOTED_NAME_RE)?.[1] ?? query.match(QUOTED_NAME_RE)?.[2];
  if (quoted?.trim()) return stripLegalFormForSearch(quoted.trim());
  if (stripped) return stripLegalFormForSearch(stripped);

  for (const hit of hits) {
    if (SKIP_HOSTS.test(hit.url)) continue;
    const title = hit.title?.trim();
    if (!title || title.length < 3 || title.length >= 120) continue;
    const head = title.split(/\s*[|\-–—]\s*/)[0]?.trim() || title;
    if (companyNameSignals(head)) return stripLegalFormForSearch(head);
  }
  return undefined;
}

function leadMatchScore(
  lead: CompanyLead,
  registry: { nip?: string; krs?: string; name?: string },
): number {
  if (registry.krs && lead.krs === registry.krs) return 1;
  if (registry.nip && lead.nip === registry.nip) return 1;
  if (registry.krs && lead.krs && registry.krs !== lead.krs) return 0;
  if (registry.nip && lead.nip && registry.nip !== lead.nip) return 0;
  if (registry.name) {
    const nameScore = krsNameMatchScore(lead.name, registry.name);
    if (nameScore > 0) return nameScore;
    const host = lead.url ? hostLabel(lead.url).split(".")[0] ?? "" : "";
    if (host.length > 2) {
      const hostScore = krsNameMatchScore(host, registry.name);
      if (hostScore > 0) return hostScore * 0.9;
    }
    const overlap = tokenOverlap(lead.name, registry.name);
    const sig = significantTokens(registry.name);
    if (sig.length >= 2 && overlap >= 0.5) return overlap;
  }
  return 0;
}

export function mergeRegistryIntoLeads(
  leads: CompanyLead[],
  registry: { nip?: string; krs?: string; name?: string },
): CompanyLead[] {
  if (!registry.krs && !registry.nip && !registry.name) return leads;
  let idx = -1;
  let best = 0;
  for (let i = 0; i < leads.length; i += 1) {
    const score = leadMatchScore(leads[i], registry);
    if (score > best) {
      best = score;
      idx = i;
    }
  }
  if (idx < 0 || best <= 0) return leads;
  return leads.map((lead, i) => {
    if (i !== idx) return lead;
    const nipConflict = Boolean(registry.nip && lead.nip && lead.nip !== registry.nip);
    const krsConflict = Boolean(registry.krs && lead.krs && lead.krs !== registry.krs);
    return {
      ...lead,
      name: looksLikeHostnameName(lead.name, lead.url) ? registry.name || lead.name : lead.name,
      ...(registry.nip && !lead.nip && !nipConflict ? { nip: registry.nip } : {}),
      ...(registry.krs && !lead.krs && !krsConflict ? { krs: registry.krs } : {}),
    };
  });
}
import { extractRegistryIds, normalizeKrs, normalizeNip } from "./krs.ts";
import type { CompanyLead, SearchHit } from "./types.ts";

const BUSINESS_MARKERS =
  /\b(producent|producenta|producentów|producentami|firma|firmy|firmę|firm\b|spółka|spolka|przedsiębior|b2b|kupują|kupuje|integrator|dostawc|rynku|branży|branża|województw|woj\.|nip\b|krs\b|regon\b|katalog|paletyzator|pakując|automatyka|robotyzac)\b/i;

const SCIENTIFIC_MARKERS =
  /\b(arxiv|preprint|paper|publikacj|badani|eksperyment|fizyk|matematyk|model teoretyczn|sieć neuronow|deep learning|transformer|benchmark dataset|state of the art|sota|proof\b|theorem|algorytm uczenia)\b/i;

const SKIP_HOSTS =
  /(?:^|\.)((?:wikipedia|wikidata|github|news\.ycombinator|stackoverflow|stackexchange|arxiv)\.)/i;

/** Heuristic: B2B / firm discovery rather than academic research. */
export function isBusinessDiscoveryQuery(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (isScientificQuery(q)) return false;
  if (BUSINESS_MARKERS.test(q)) return true;
  if (normalizeKrs(q.replace(/\D/g, "").slice(-10)) || normalizeNip(q.replace(/\D/g, ""))) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length <= 4 && tokens.every((t) => /^[\p{L}][\p{L}'-]*$/u.test(t))) return true;
  return false;
}

/** When true, arXiv and similar academic feeds may run. */
export function isScientificQuery(query: string): boolean {
  const q = query.trim();
  if (!q) return false;
  if (SCIENTIFIC_MARKERS.test(q)) return true;
  if (/\b(uczenie maszynowe|machine learning|neural)\b/i.test(q) && !BUSINESS_MARKERS.test(q)) return true;
  return false;
}

export function discoverySkipProviderIds(query: string): string[] {
  if (isBusinessDiscoveryQuery(query) && !isScientificQuery(query)) {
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
  const fromQuery = query
    .replace(/\b(nip|krs|regon)\b.*$/gi, "")
    .replace(/\b\d{10}\b/g, "")
    .trim();
  const tokens = fromQuery.split(/\s+/).filter(Boolean);
  if (tokens.length && tokens.length <= 5 && !BUSINESS_MARKERS.test(fromQuery)) {
    return tokens.join(" ");
  }
  for (const hit of hits) {
    if (SKIP_HOSTS.test(hit.url)) continue;
    const title = hit.title?.trim();
    if (title && title.length >= 3 && title.length < 120) return title.split(/\s*[|\-–—]\s*/)[0]?.trim() || title;
  }
  return tokens.slice(0, 3).join(" ") || undefined;
}

export function mergeRegistryIntoLeads(leads: CompanyLead[], registry: { nip?: string; krs?: string; name?: string }): CompanyLead[] {
  if (!registry.krs && !registry.nip) return leads;
  return leads.map((lead, idx) => {
    if (idx !== 0) return lead;
    return {
      ...lead,
      name: registry.name || lead.name,
      ...(registry.nip && !lead.nip ? { nip: registry.nip } : {}),
      ...(registry.krs && !lead.krs ? { krs: registry.krs } : {}),
    };
  });
}
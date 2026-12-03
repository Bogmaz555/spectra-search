import type { CapexPerson } from "./capex.ts";
import { LEGAL_FORM_RE, stripLegalFormForSearch } from "./company-names.ts";
import { CHROME_UA, SPECTRA_UA } from "./http.ts";
import { getMfVatWlSearchNipPrefixes } from "./mf-vat-wl.ts";
import type { SourceResult } from "./types.ts";

/**
 * Public Ministry of Justice extract. No key.
 * NIP → KRS uses the public VAT whitelist (no key). CEIDG is not called:
 * a sole trader has no KRS number and the CEIDG API needs a token plus an OK.
 */
export const CEIDG_LIMIT_NOTE =
  "CEIDG: nie odpytujemy. Odczyt działalności osoby fizycznej (JDG) wymaga tokenu Biznes.gov.pl i osobnego OK. Sam NIP bez numeru KRS nie wciąga zarządu.";

const KRS_ORIGIN = "https://api-krs.ms.gov.pl/api/krs/OdpisAktualny";
const KRS_SEARCH_URL = "https://wyszukiwarka-krs.ms.gov.pl/api/wyszukiwarka/krs";
const NIP_WEIGHTS = [6, 5, 7, 2, 3, 4, 5, 6, 7];
const KRS_NAME_SEARCH_TIMEOUT_MS = 6_000;
/** Shared wall-clock budget for name search + VAT WL + KRS extract in one resolve call. */
export const KRS_REGISTRY_BUDGET_MS = 8_000;

export interface KrsRegistry {
  krs?: string;
  nip?: string;
  name?: string;
  people: CapexPerson[];
  sourceUrl?: string;
  sourceTitle?: string;
  markdown?: string;
  note?: string;
}

interface ParsedExtract {
  krs: string;
  name: string;
  nip?: string;
  people: CapexPerson[];
  sourceUrl: string;
  sourceTitle: string;
  markdown: string;
}

/** Drop PESEL and other 11-digit personal ids. Company NIP (10 digits) stays. */
export function scrubPersonalIds(text: string): string {
  return text
    .replace(/PESEL\s*[:.]?\s*\d{11}/gi, "")
    .replace(/\b\d{11}\b/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([,.;])/g, "$1")
    .trim();
}

export function isValidNip(nip: string): boolean {
  if (!/^\d{10}$/.test(nip)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += Number(nip[i]) * NIP_WEIGHTS[i];
  const mod = sum % 11;
  if (mod === 10) return false;
  return mod === Number(nip[9]);
}

/** Pad to 10 digits only for 7–10 digit strings, or shorter tokens already labeled as KRS. */
export function normalizeKrs(raw: string, opts?: { fromKrsContext?: boolean }): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!digits || digits.length > 10) return null;
  if (/^0+$/.test(digits)) return null;
  if (digits.length === 10) return digits;
  if (digits.length >= 7 && digits.length <= 9) return digits.padStart(10, "0");
  if (opts?.fromKrsContext && digits.length >= 1 && digits.length <= 6) return digits.padStart(10, "0");
  return null;
}

export function normalizeNip(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (!isValidNip(digits)) return null;
  return digits;
}

export function normalizeRegon(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 9 || digits.length === 14) return digits;
  if (digits.length === 11) return null;
  return null;
}

function extractRegistryIdsFromChunk(chunk: string): {
  krs?: string;
  nip?: string;
  regon?: string;
} {
  const sample = chunk.slice(0, 4_000);
  let krs: string | undefined;
  let nip: string | undefined;
  let regon: string | undefined;
  const krsRe = /\bKRS[:\s.-]*(\d{1,10})\b/gi;
  const nipRe = /\bNIP[:\s.-]*(\d{3})[-\s]?(\d{3})[-\s]?(\d{2})[-\s]?(\d{2})\b/gi;
  const regonRe = /\bREGON[:\s.-]*(\d{9,14})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = krsRe.exec(sample))) {
    const normalized = normalizeKrs(match[1] ?? "", { fromKrsContext: true });
    if (normalized) {
      krs = normalized;
      break;
    }
  }
  while ((match = nipRe.exec(sample))) {
    const normalized = normalizeNip(`${match[1]}${match[2]}${match[3]}${match[4]}`);
    if (normalized) {
      nip = normalized;
      break;
    }
  }
  while ((match = regonRe.exec(sample))) {
    const normalized = normalizeRegon(match[1] ?? "");
    if (normalized) {
      regon = normalized;
      break;
    }
  }
  return {
    ...(krs ? { krs } : {}),
    ...(nip ? { nip } : {}),
    ...(regon ? { regon } : {}),
  };
}

/** NIP i KRS tylko w jednym segmencie (to samo „zdanie” / wiersz listy). */
export function extractRegistryIds(text: string): {
  krs?: string;
  nip?: string;
  regon?: string;
} {
  const sample = text.slice(0, 80_000);
  for (const line of sample.split(/\n+/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/\bNIP\b/i.test(trimmed) && /\bKRS\b/i.test(trimmed)) {
      const ids = extractRegistryIdsFromChunk(trimmed);
      if (ids.nip && ids.krs) return ids;
    }
    const sentenceParts = trimmed.split(/(?<=[.!?;])\s+/);
    for (const sentence of sentenceParts) {
      if (/\bNIP\b/i.test(sentence) && /\bKRS\b/i.test(sentence)) {
        const ids = extractRegistryIdsFromChunk(sentence);
        if (ids.nip && ids.krs) return ids;
      }
      const segs = sentence.split(/\s*[·•|]\s*/);
      for (const seg of segs) {
        const part = seg.trim();
        if (part.length < 3) continue;
        const ids = extractRegistryIdsFromChunk(part);
        if (ids.nip && ids.krs) return ids;
      }
      for (const seg of segs) {
        const part = seg.trim();
        if (part.length < 3) continue;
        const ids = extractRegistryIdsFromChunk(part);
        if (ids.krs || ids.nip || ids.regon) return ids;
      }
    }
  }
  return {};
}

export interface KrsSearchHit {
  krs: string;
  name: string;
  miejscowosc?: string;
  rejestr?: string;
}

export const KRS_TOKEN_STOP = new Set(
  [
    "meble",
    "mebli",
    "polska",
    "polski",
    "firma",
    "firmy",
    "sp",
    "zoo",
    "z",
    "oo",
    "sa",
    "s",
    "spolka",
    "spółka",
    "ograniczona",
    "ograniczoną",
    "odpowiedzialnoscia",
    "odpowiedzialnością",
    "akcyjna",
    "komandytowa",
    "jawna",
    "uslugi",
    "usługi",
    "handel",
    "produkcja",
    "produkcyjna",
    "producent",
    "producenta",
    "producentow",
    "producentów",
    "produkty",
    "technologia",
    "grupa",
    "holding",
    "the",
    "and",
    "podkarpacie",
    "rzeszow",
    "rzeszów",
    "warszawa",
    "krakow",
    "kraków",
    "wadowice",
    "lublin",
    "tapicerka",
    "samochodowa",
    "samochodowej",
    "kawa",
    "okna",
  ].map((w) => w.toLowerCase()),
);

export const KRS_MIN_MATCH_SCORE = 0.45;

export function significantTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\d]+/u)
    .filter((t) => t.length > 2 && !KRS_TOKEN_STOP.has(t));
}

export function tokenOverlap(a: string, b: string): number {
  const ta = new Set(significantTokens(a));
  const tb = new Set(significantTokens(b));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  return shared / Math.max(ta.size, tb.size);
}

/** Score 0–1 for KRS search-by-name; 0 = no match (insufficient distinctive tokens). */
export function krsNameMatchScore(query: string, label: string): number {
  const raw = query.trim();
  const core = stripLegalFormForSearch(raw).toLowerCase();
  const labelNorm = label.trim().toLowerCase();
  if (!core || !labelNorm) return 0;

  const hasLegal = LEGAL_FORM_RE.test(raw);
  const sig = significantTokens(core);
  const words = core.split(/\s+/).filter((t) => t.length > 1);

  if (words.length >= 2 && core.length >= 4 && labelNorm.includes(core)) return 1;
  if (hasLegal && sig.length >= 1 && sig[0]!.length >= 3 && labelNorm.includes(sig[0]!)) return 0.95;

  if (sig.length < 2) {
    if (!hasLegal) return 0;
    if (sig.length === 1 && labelNorm.includes(sig[0]!)) return 0.55;
    return 0;
  }

  const tl = new Set(significantTokens(label));
  if (!tl.size) return 0;
  const shared = sig.filter((t) => tl.has(t));
  if (shared.length >= 2) return shared.length / sig.length;
  return 0;
}

/** Public KRS search UI API (may return 403 from some datacenters — fail open). */
export async function searchKrsByCompanyName(
  name: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<KrsSearchHit | null> {
  const query = stripLegalFormForSearch(name.trim());
  if (query.length < 2) return null;

  const sig = significantTokens(query);
  const hasLegal = LEGAL_FORM_RE.test(name);
  const wordCount = query.split(/\s+/).filter(Boolean).length;
  if (wordCount < 2 && sig.length < 2 && !hasLegal) return null;

  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = Math.min(opts.timeoutMs ?? KRS_NAME_SEARCH_TIMEOUT_MS, KRS_NAME_SEARCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(KRS_SEARCH_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": CHROME_UA,
      },
      body: JSON.stringify({
        rejestr: "P",
        nazwa: query.slice(0, 120),
        nip: null,
        krs: null,
        regon: null,
        wojewodztwo: null,
        powiat: null,
        gmina: null,
        miejscowosc: null,
        page: 0,
        size: 5,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 403 || res.status === 503) return null;
    if (!res.ok) return null;
    const body = (await res.json()) as {
      content?: { krs?: string; nazwa?: string; miejscowosc?: string; rejestr?: string }[];
    };
    const rows = body.content ?? [];
    if (!rows.length) return null;
    let best: KrsSearchHit | null = null;
    let bestScore = 0;
    let ties = 0;
    for (const row of rows) {
      const krs = row.krs ? normalizeKrs(String(row.krs)) : null;
      const label = row.nazwa?.trim();
      if (!krs || !label) continue;
      const score = krsNameMatchScore(name.trim(), label);
      const hit: KrsSearchHit = {
        krs,
        name: label,
        ...(row.miejscowosc ? { miejscowosc: row.miejscowosc } : {}),
        ...(row.rejestr ? { rejestr: row.rejestr } : {}),
      };
      if (score > bestScore) {
        best = hit;
        bestScore = score;
        ties = 1;
      } else if (score > 0 && Math.abs(score - bestScore) < 1e-6) {
        ties += 1;
      }
    }
    if (!best || bestScore < KRS_MIN_MATCH_SCORE || ties > 1) return null;
    return best;
  } catch {
    return null;
  }
}

export function warsawDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function krsExtractUrl(krs: string, rejestr: "P" | "S"): string {
  return `${KRS_ORIGIN}/${krs}?rejestr=${rejestr}&format=json`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function personName(raw: Record<string, unknown>): string {
  const nazwisko = asRecord(raw.nazwisko);
  const imiona = asRecord(raw.imiona);
  const first = [imiona?.imie, imiona?.imieDrugie]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(" ");
  const last = [nazwisko?.nazwiskoICzlon, nazwisko?.nazwiskoIICzlon]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(" ");
  return scrubPersonalIds(`${first} ${last}`.replace(/\s+/g, " ").trim());
}

function pushPeople(
  out: CapexPerson[],
  list: unknown,
  kind: CapexPerson["kind"],
  fallbackRole: string,
) {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (out.length >= 24) return;
    const raw = asRecord(item);
    if (!raw) continue;
    const name = personName(raw);
    if (name.length < 3) continue;
    const roleSource = kind === "zarzad" ? raw.funkcjaWOrganie : raw.rodzajProkury;
    let role = scrubPersonalIds(typeof roleSource === "string" ? roleSource : fallbackRole);
    if (!role) role = fallbackRole;
    if (raw.czyZawieszona === true) role = `${role} (czynności zawieszone)`;
    if (role.length > 180) role = `${role.slice(0, 177).trimEnd()}…`;
    out.push({ name, role, kind });
  }
}

export function parseKrsOdpis(json: unknown, krs: string, sourceUrl: string): ParsedExtract | null {
  const odpis = asRecord(asRecord(json)?.odpis);
  if (!odpis) return null;
  const dane = asRecord(odpis.dane);
  const dzial1 = asRecord(dane?.dzial1);
  const podmiot = asRecord(dzial1?.danePodmiotu);
  const ids = asRecord(podmiot?.identyfikatory);
  const name = typeof podmiot?.nazwa === "string" ? podmiot.nazwa.trim() : "";
  const nip = typeof ids?.nip === "string" ? (normalizeNip(ids.nip) ?? undefined) : undefined;
  const dzial2 = asRecord(dane?.dzial2);
  const people: CapexPerson[] = [];
  const reps = dzial2?.reprezentacja;
  const repList = Array.isArray(reps) ? reps : reps ? [reps] : [];
  let sposob = "";
  for (const rep of repList) {
    const rec = asRecord(rep);
    if (!rec) continue;
    if (!sposob && typeof rec.sposobReprezentacji === "string") sposob = rec.sposobReprezentacji;
    pushPeople(people, rec.sklad, "zarzad", "CZŁONEK ZARZĄDU");
  }
  pushPeople(people, dzial2?.prokurenci, "prokurent", "PROKURENT");

  const lines = [
    `# KRS ${krs}${name ? ` — ${name}` : ""}`,
    "",
    "Odpis aktualny, api-krs.ms.gov.pl.",
  ];
  if (nip) lines.push(`NIP: ${nip}`);
  const sposobClean = scrubPersonalIds(sposob);
  if (sposobClean) lines.push("", `Sposób reprezentacji: ${sposobClean}`);
  const board = people.filter((person) => person.kind === "zarzad");
  const proxies = people.filter((person) => person.kind === "prokurent");
  lines.push("", "## Zarząd");
  if (board.length === 0) lines.push("Brak wpisów.");
  for (const person of board) lines.push(`- ${person.name} — ${person.role}`);
  lines.push("", "## Prokurenci");
  if (proxies.length === 0) lines.push("Brak wpisów.");
  for (const person of proxies) lines.push(`- ${person.name} — ${person.role}`);
  const markdown = scrubPersonalIds(lines.join("\n"));
  return {
    krs,
    name,
    nip,
    people,
    sourceUrl,
    sourceTitle: `KRS ${krs}${name ? ` — ${name}` : ""}`,
    markdown,
  };
}

export async function fetchKrsExtract(
  krs: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<ParsedExtract | null> {
  const id = normalizeKrs(krs, { fromKrsContext: true });
  if (!id) return null;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  for (const rejestr of ["P", "S"] as const) {
    const url = krsExtractUrl(id, rejestr);
    const res = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": SPECTRA_UA },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`KRS HTTP ${res.status}`);
    const parsed = parseKrsOdpis(await res.json(), id, url);
    if (parsed) return parsed;
  }
  return null;
}

interface VatSubject {
  name?: string;
  nip?: string;
  krs?: string | null;
}

async function krsFromNip(
  nip: string,
  opts: { fetchImpl: typeof fetch; timeoutMs: number; now?: Date },
): Promise<{ krs?: string; name?: string; nip?: string; note?: string }> {
  const date = warsawDate(opts.now);
  let lastError = "brak odpowiedzi";
  for (const prefix of getMfVatWlSearchNipPrefixes()) {
    const url = `${prefix}/${nip}?date=${date}`;
    try {
      const res = await opts.fetchImpl(url, {
        headers: { Accept: "application/json", "User-Agent": SPECTRA_UA },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
      if (res.status === 400 || res.status === 404) return { nip, note: CEIDG_LIMIT_NOTE };
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const body = (await res.json()) as { result?: { subject?: VatSubject | null } };
      const subject = body.result?.subject;
      if (!subject) return { nip, note: CEIDG_LIMIT_NOTE };
      const krs =
        typeof subject.krs === "string"
          ? (normalizeKrs(subject.krs, { fromKrsContext: true }) ?? undefined)
          : undefined;
      const name = subject.name?.trim() || undefined;
      if (!krs) return { nip, name, note: CEIDG_LIMIT_NOTE };
      const subjectNip = subject.nip ? normalizeNip(subject.nip) : null;
      return { krs, name, nip: subjectNip ?? nip };
    } catch (err) {
      lastError = err instanceof Error ? err.message : "błąd";
    }
  }
  return {
    nip,
    note: `Wykaz VAT niedostępny (${lastError.slice(0, 80)}). CEIDG nie jest podłączone — podaj numer KRS.`,
  };
}

/** Status for the CapEx KRS row. Transport failures are errors; a missing id is not. */
export function krsDiscoveryStatus(registry: KrsRegistry | null | undefined): {
  status: "live" | "error" | "skipped";
  message: string;
} {
  if (!registry || (!registry.krs && !registry.nip && !registry.note && registry.people.length === 0)) {
    return {
      status: "skipped",
      message: "Nie dotyczy — brak numeru KRS albo NIP w zapytaniu i w treści stron.",
    };
  }
  if (registry.people.length) {
    return {
      status: "live",
      message: `${registry.people.length} osób (zarząd i prokurenci)${registry.krs ? ` · KRS ${registry.krs}` : ""}`,
    };
  }
  const note = registry.note?.trim() || "";
  if (/niedostępn/i.test(note)) return { status: "error", message: note };
  return { status: "skipped", message: note || "Odpis nie zawiera zarządu ani prokurentów." };
}

/** KRS extract, or NIP resolved through the public VAT whitelist. Never calls CEIDG. */
export async function resolveCapexRegistry(input: {
  krs?: string;
  nip?: string;
  companyName?: string;
  /** When false, skip public KRS search-by-name (industry / vague queries). */
  searchByName?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
}): Promise<KrsRegistry> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const totalBudgetMs = input.timeoutMs ?? KRS_REGISTRY_BUDGET_MS;
  const budgetStart = Date.now();
  const budgetRemaining = () => Math.max(0, totalBudgetMs - (Date.now() - budgetStart));
  const sliceMs = () => Math.min(KRS_NAME_SEARCH_TIMEOUT_MS, budgetRemaining());
  const KRS_STEP_MIN_MS = 800;

  let krs = input.krs ? (normalizeKrs(input.krs, { fromKrsContext: true }) ?? undefined) : undefined;
  let nip = input.nip ? (normalizeNip(input.nip) ?? undefined) : undefined;
  let note: string | undefined;
  let whitelistName: string | undefined;

  const maySearchByName =
    input.searchByName !== false &&
    Boolean(input.companyName?.trim()) &&
    !krs &&
    !nip;

  if (maySearchByName && budgetRemaining() >= KRS_STEP_MIN_MS) {
    const found = await searchKrsByCompanyName(input.companyName!, {
      fetchImpl,
      timeoutMs: Math.max(KRS_STEP_MIN_MS, sliceMs()),
    });
    if (found) {
      krs = found.krs;
      whitelistName = found.name;
    }
  }

  if (!krs && !nip) return { people: [], name: whitelistName, note: whitelistName ? undefined : note };

  if (!krs && nip && budgetRemaining() >= KRS_STEP_MIN_MS) {
    const resolved = await krsFromNip(nip, {
      fetchImpl,
      timeoutMs: Math.max(KRS_STEP_MIN_MS, sliceMs()),
      now: input.now,
    });
    krs = resolved.krs;
    nip = resolved.nip ?? nip;
    whitelistName = resolved.name;
    note = resolved.note;
  }

  if (!krs) {
    return { nip, name: whitelistName, people: [], note: note ?? CEIDG_LIMIT_NOTE };
  }

  try {
    const extract = await fetchKrsExtract(krs, {
      fetchImpl,
      timeoutMs: Math.max(KRS_STEP_MIN_MS, sliceMs()),
    });
    if (!extract) {
      return {
        krs,
        nip,
        name: whitelistName,
        people: [],
        note: `Brak odpisu aktualnego dla KRS ${krs} (rejestry P i S).`,
      };
    }
    return {
      krs: extract.krs,
      nip: extract.nip ?? nip,
      name: extract.name || whitelistName,
      people: extract.people,
      sourceUrl: extract.sourceUrl,
      sourceTitle: extract.sourceTitle,
      markdown: extract.markdown,
      note: extract.people.length ? undefined : "Odpis KRS nie zawiera zarządu ani prokurentów.",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "błąd KRS";
    return {
      krs,
      nip,
      name: whitelistName,
      people: [],
      note: `KRS niedostępne (${message.slice(0, 140)})`,
    };
  }
}

export function krsSourceResult(registry: KrsRegistry): SourceResult | null {
  if (!registry.markdown || !registry.sourceUrl) return null;
  const description = registry.people
    .map((person) => `${person.name} — ${person.role}`)
    .join("; ")
    .slice(0, 280);
  return {
    url: registry.sourceUrl,
    title: registry.sourceTitle || `KRS ${registry.krs ?? ""}`.trim(),
    description,
    markdown: registry.markdown,
    textPreview: registry.markdown.replace(/[#>*`[\]]/g, "").slice(0, 600),
    links: [],
    media: [],
    structured: registry.people.map((person) => ({
      key: person.kind === "zarzad" ? "krs.zarzad" : "krs.prokurent",
      value: `${person.name} — ${person.role}`,
      source: "krs",
    })),
    patterns: [],
    interactive: [],
    mobile: { hasAppLinks: false, isMobileOptimized: false },
    wordCount: registry.markdown.split(/\s+/).filter(Boolean).length,
    statusCode: 200,
    contentType: "application/json",
    engines: [],
    fetchedAt: new Date().toISOString(),
  };
}

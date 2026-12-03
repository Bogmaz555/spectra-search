/** Shared legal-form patterns and registry-label stripping for company-name gates and KRS search. */

export const LEGAL_FORM_RE =
  /\b(sp\.\s*z\s*o\.?\s*o\.?|spółka\s+z\s+ograniczon[aą]\s+odpowiedzialności[aą]|sp\.\s*k\.?|sp\.\s*j\.?|sp\.\s*p\.?|s\.?\s*a\.?|spółdzielnia|spółka\s+komandytowa|spółka\s+jawna)\b/i;

export const QUOTED_NAME_RE = /[„""']([^„""']{2,80})[""'']|\"([^\"]{2,80})\"/;

export const GEO_INDUSTRY_STOP = new Set(
  [
    "meble",
    "mebli",
    "biurowe",
    "biurowych",
    "tapicerka",
    "samochodowa",
    "podkarpacie",
    "małopolska",
    "małopolskie",
    "śląsk",
    "śląskie",
    "rzeszów",
    "rzeszow",
    "warszawa",
    "kraków",
    "krakow",
    "gdańsk",
    "wrocław",
    "poznań",
    "łódź",
    "lublin",
    "wadowice",
    "kawa",
    "herbata",
    "żywność",
    "żywnosci",
    "produkty",
    "produkcja",
    "usługi",
    "uslugi",
    "handel",
    "hurt",
    "detal",
    "branża",
    "branza",
    "rynek",
    "rynku",
    "automatyka",
    "robotyzacja",
    "pakowanie",
    "opakowania",
    "bitcoin",
    "ethereum",
    "crypto",
    "okna",
    "drzwi",
    "producent",
    "producenta",
    "producentów",
    "dostawca",
    "dostawcy",
    "firma",
    "firmy",
    "hurtownia",
    "hurtownie",
  ].map((w) => w.toLowerCase()),
);

/** Remove registry labels (keep name tokens for the gate). */
export function stripRegistryLabels(text: string): string {
  return text
    .replace(/\b(nip|krs|regon)\s*[:.\s-]*[\d\s-]+/gi, " ")
    .replace(/\b(nip|krs|regon)\b/gi, " ")
    .replace(/\b\d{10}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Strip legal form for KRS search API — core brand name remains. */
export function stripLegalFormForSearch(name: string): string {
  return name
    .replace(/\bspółka\s+z\s+ograniczon[aą]\s+odpowiedzialności[aą]\b/gi, " ")
    .replace(/\bsp\.\s*z\s*o\.?\s*o\.?\b/gi, " ")
    .replace(/\bsp\.\s*k\.?\b/gi, " ")
    .replace(/\bsp\.\s*j\.?\b/gi, " ")
    .replace(/\bsp\.\s*p\.?\b/gi, " ")
    .replace(/\bs\.\s*a\.?\b/gi, " ")
    .replace(/\bspółka\s+komandytowa\b/gi, " ")
    .replace(/\bspółka\s+jawna\b/gi, " ")
    .replace(/\bspółdzielnia\b/gi, " ")
    .replace(/[.,;:\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whitelist gate: legal form | quotes | capital proper token from original query | explicit NIP/KRS labels.
 */
export function companyNameSignals(originalQuery: string): boolean {
  const original = originalQuery.trim();
  if (original.length < 2) return false;
  if (LEGAL_FORM_RE.test(original)) return true;
  if (QUOTED_NAME_RE.test(original)) return true;
  if (/\b(nip|krs|regon)\s*[:.\s]?\s*\d/i.test(original)) return true;
  if (/\b(nip|krs|regon)\b/i.test(original)) return true;

  const stripped = stripRegistryLabels(original);
  if (!stripped) return false;

  const origTokens = original.split(/\s+/).filter(Boolean);
  const strippedLower = stripped.toLowerCase();
  for (const token of origTokens) {
    if (!/^[\p{Lu}][\p{L}''-]*$/u.test(token)) continue;
    const lower = token.toLowerCase();
    if (GEO_INDUSTRY_STOP.has(lower)) continue;
    if (lower.length < 2) continue;
    if (strippedLower.includes(lower)) return true;
  }
  return false;
}
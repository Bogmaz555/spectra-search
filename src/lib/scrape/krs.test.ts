import assert from "node:assert/strict";
import test from "node:test";
import {
  CEIDG_LIMIT_NOTE,
  extractRegistryIds,
  isValidNip,
  normalizeKrs,
  parseKrsOdpis,
  resolveCapexRegistry,
  searchKrsByCompanyName,
  scrubPersonalIds,
  warsawDate,
} from "./krs.ts";

const FIXTURE = {
  odpis: {
    naglowekA: { numerKRS: "0000123456", rejestr: "RejP" },
    dane: {
      dzial1: {
        danePodmiotu: {
          nazwa: "PRZYKŁAD SPÓŁKA Z O.O.",
          identyfikatory: { nip: "7740001454", regon: "123456785" },
        },
      },
      dzial2: {
        reprezentacja: {
          nazwaOrganu: "ZARZĄD",
          sposobReprezentacji: "KAŻDY CZŁONEK ZARZĄDU SAMODZIELNIE",
          sklad: [
            {
              nazwisko: { nazwiskoICzlon: "KOWALSKI", nazwiskoIICzlon: "NOWAK" },
              imiona: { imie: "JAN", imieDrugie: "ADAM" },
              identyfikator: { pesel: "80010112345" },
              funkcjaWOrganie: "PREZES ZARZĄDU",
              czyZawieszona: false,
            },
            {
              nazwisko: { nazwiskoICzlon: "WIŚNIEWSKA" },
              imiona: { imie: "ANNA" },
              identyfikator: { pesel: "90010112345" },
              funkcjaWOrganie: "CZŁONEK ZARZĄDU",
              czyZawieszona: true,
            },
          ],
        },
        prokurenci: [
          {
            nazwisko: { nazwiskoICzlon: "ZIELIŃSKI" },
            imiona: { imie: "PIOTR" },
            identyfikator: { pesel: "70010112345" },
            rodzajProkury: "PROKURA SAMOISTNA. PESEL:70010112345 oraz PESEL: 80010112345",
          },
        ],
      },
    },
  },
};

test("NIP checksum and KRS padding", () => {
  assert.equal(isValidNip("7740001454"), true);
  assert.equal(isValidNip("1234567890"), false);
  assert.equal(normalizeKrs("28860", { fromKrsContext: true }), "0000028860");
  assert.equal(normalizeKrs("28860"), null);
  assert.equal(normalizeKrs("4"), null);
  assert.equal(normalizeKrs("0000000000"), null);
});

test("labeled KRS and NIP are read from page text", () => {
  const ids = extractRegistryIds(
    "Siedziba. KRS: 0000123456, NIP 774-000-14-54. Faktura 1234567890.",
  );
  assert.equal(ids.krs, "0000123456");
  assert.equal(ids.nip, "7740001454");
  assert.equal(extractRegistryIds("sam numer 7740001454 bez etykiety").nip, undefined);
  assert.deepEqual(extractRegistryIds("x".repeat(3000) + " 7740001454 bez etykiety"), {});
  const maspex = extractRegistryIds("Maspex … NIP 5512617657 … KRS 0000898248");
  assert.equal(maspex.nip, "5512617657");
  assert.equal(maspex.krs, "0000898248");
});

test("KRS search by company name picks best match", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input), "https://wyszukiwarka-krs.ms.gov.pl/api/wyszukiwarka/krs");
    const body = JSON.parse(String(init?.body)) as { nazwa?: string };
    assert.equal(body.nazwa, "Maspex");
    return new Response(
      JSON.stringify({
        content: [
          { krs: "0000898248", nazwa: "Maspex Wadowice Sp. z o.o.", miejscowosc: "Wadowice" },
          { krs: "0000111111", nazwa: "Inna firma SA", miejscowosc: "Kraków" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const hit = await searchKrsByCompanyName("Maspex sp. z o.o.", { fetchImpl });
  assert.equal(hit?.krs, "0000898248");
  assert.match(hit?.name ?? "", /Maspex/i);
});

test("KRS search by company name returns null when tokens do not overlap", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        content: [
          { krs: "0000111111", nazwa: "Zuplty obcy podmiot SA", miejscowosc: "Warszawa" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const hit = await searchKrsByCompanyName("XYZ Niespójna Firma", { fetchImpl });
  assert.equal(hit, null);
});

test("extractRegistryIds does not merge NIP and KRS from separate list items", () => {
  const mixed =
    "Firma A · NIP 5512617657, opis działalności\nFirma B · KRS 0000111111, inna lokalizacja";
  const ids = extractRegistryIds(mixed);
  assert.equal(ids.nip, "5512617657");
  assert.equal(ids.krs, undefined);
});

test("KRS search tie on equal best score returns null", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        content: [
          { krs: "0000898248", nazwa: "Maspex Wadowice Sp. z o.o." },
          { krs: "0000777777", nazwa: "Maspex Food Sp. z o.o." },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const hit = await searchKrsByCompanyName("Maspex", { fetchImpl });
  assert.equal(hit, null);
});

test("KRS search fails open on 403", async () => {
  const fetchImpl: typeof fetch = async () => new Response("blocked", { status: 403 });
  const hit = await searchKrsByCompanyName("Maspex", { fetchImpl });
  assert.equal(hit, null);
});

test("KRS extract keeps board and proxies and drops PESEL", () => {
  const parsed = parseKrsOdpis(FIXTURE, "0000123456", "https://api-krs.ms.gov.pl/example");
  assert.ok(parsed);
  assert.equal(parsed?.name, "PRZYKŁAD SPÓŁKA Z O.O.");
  assert.equal(parsed?.people.filter((person) => person.kind === "zarzad").length, 2);
  assert.equal(
    parsed?.people.find((person) => person.kind === "prokurent")?.name,
    "PIOTR ZIELIŃSKI",
  );
  assert.match(parsed?.people[0]?.name ?? "", /JAN ADAM KOWALSKI NOWAK/);
  assert.match(parsed?.people[1]?.role ?? "", /zawieszone/);
  const blob = JSON.stringify(parsed);
  assert.equal(blob.includes("80010112345"), false);
  assert.equal(blob.includes("70010112345"), false);
  assert.equal(blob.includes("90010112345"), false);
  assert.equal(blob.toLowerCase().includes("pesel"), false);
  assert.match(parsed?.markdown ?? "", /## Zarząd/);
  assert.match(parsed?.markdown ?? "", /## Prokurenci/);
});

test("scrub removes PESEL written into a prokura clause", () => {
  const clean = scrubPersonalIds("PROKURA ŁĄCZNA (PESEL: 82010112345)");
  assert.equal(clean.includes("82010112345"), false);
  assert.equal(clean.toLowerCase().includes("pesel"), false);
});

test("KRS lookup tries register P, then S", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("rejestr=P")) return new Response("{}", { status: 404 });
    if (url.includes("rejestr=S")) {
      return new Response(JSON.stringify(FIXTURE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("no", { status: 500 });
  };
  const registry = await resolveCapexRegistry({ krs: "123456", fetchImpl });
  assert.equal(registry.krs, "0000123456");
  assert.equal(registry.people.length, 3);
  assert.equal(
    calls.some((url) => url.includes("rejestr=P")),
    true,
  );
  assert.equal(
    calls.some((url) => url.includes("rejestr=S")),
    true,
  );
  assert.equal(
    calls.some((url) => url.toLowerCase().includes("ceidg")),
    false,
  );
});

test("NIP without a KRS number stops at the CEIDG limit", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/search/nip/")) {
      return new Response(
        JSON.stringify({
          result: { subject: { name: "JAN NOWAK", nip: "7740001454", krs: null } },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("unexpected", { status: 500 });
  };
  const registry = await resolveCapexRegistry({
    nip: "7740001454",
    fetchImpl,
    now: new Date("2026-11-05T23:30:00Z"),
  });
  assert.equal(registry.people.length, 0);
  assert.equal(registry.krs, undefined);
  assert.equal(registry.note, CEIDG_LIMIT_NOTE);
  assert.match(calls[0] ?? "", /date=2026-11-06/);
  assert.equal(
    calls.some((url) => url.includes("OdpisAktualny")),
    false,
  );
  assert.equal(
    calls.some((url) => url.toLowerCase().includes("ceidg")),
    false,
  );
  assert.equal(warsawDate(new Date("2026-11-05T23:30:00Z")), "2026-11-06");
});

test("NIP on the VAT whitelist is followed by a KRS extract", async () => {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/search/nip/")) {
      return new Response(
        JSON.stringify({
          result: { subject: { name: "PRZYKŁAD", nip: "7740001454", krs: "123456" } },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("OdpisAktualny/0000123456")) {
      return new Response(JSON.stringify(FIXTURE), { status: 200 });
    }
    return new Response("no", { status: 404 });
  };
  const registry = await resolveCapexRegistry({ nip: "774-000-14-54", fetchImpl });
  assert.equal(registry.krs, "0000123456");
  assert.equal(registry.people.length, 3);
  assert.equal(registry.note, undefined);
  assert.equal(
    calls.some((url) => url.toLowerCase().includes("ceidg")),
    false,
  );
});

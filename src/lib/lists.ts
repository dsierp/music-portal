/** Zapytania do list z importu (premiery, best of). */
import { asc, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { genreToSection, MAIN_BY_SLUG } from "./genres";
import { genreImage } from "./genre-art";
import { sectionSortDate } from "./pns-parser";

export const GENRE_LABELS: Record<string, string> = {
  db: "Death / black metal",
  death: "Death metal",
  black: "Black metal",
  prog: "Prog metal / prog rock",
  other: "Inne metal / ciężkie brzmienia",
  jazz: "Jazz",
};
/**
 * Kolejność zapasowa kategorii. Uwaga: o realnej kolejności sekcji decyduje
 * popularność wśród użytkowników (`src/lib/popularity.ts` → FALLBACK_ORDER);
 * ta lista została dla miejsc, które pytają wprost o porządek metalowy.
 * Blok niemetalowy trzyma kolejność z artefaktu („Poza kanonem").
 */
export const GENRE_ORDER = [
  "death", "black", "db", "prog", "other", "jazz",
  "punk", "electronic", "folk", "country", "classical", "hiphop", "pop",
];

/**
 * Etykieta gatunku. Sekcje z importu PNS mają swoje nazwy (db/prog/other/jazz);
 * premiery dobrane z MusicBrainz trzymają w tym polu wprost nazwę stylu
 * („country", „hip hop"), więc dla nich wystarczy ją ładnie pokazać.
 */
/**
 * Import PNS trzyma death i black w jednym worku („db"), ale to dwa różne
 * światy i w zestawieniu były rozbite. Rozdzielamy je po opisie — PNS zaczyna
 * go od gatunku („avant-garde black metal — …", „dysonansowy death metal — …").
 * Gdy z opisu nic nie wynika, zostawiamy wspólną kategorię.
 */
export function splitDb(genre: string, description: string): string {
  if (genre !== "db") return genre;
  const d = description.toLowerCase().replace(/<[^>]+>/g, " ").slice(0, 220);
  const black = d.indexOf("black");
  const death = d.indexOf("death");
  if (black < 0 && death < 0) return "db";
  if (black >= 0 && (death < 0 || black < death)) return "black";
  return "death";
}

/**
 * Kategoria zestawienia dla stylu wybranego przez użytkownika.
 * „technical death metal" → death, „atmospheric black metal" → black,
 * „modern jazz" → jazz, „country" → country (bo tak trzymają je premiery z MB).
 */
export function styleToCategory(style: string): string {
  const s = style.toLowerCase();
  // Profil trzyma teraz wprost slugi głównych kategorii — te przechodzą bez zmian.
  if (MAIN_BY_SLUG.has(s)) return s;
  if (s.includes("black")) return "black";
  if (s.includes("death")) return "death";
  const section = genreToSection(style);
  if (section === "jazz" || section === "prog" || section === "other") return section;
  return s;
}

export function genreLabel(genre: string): string {
  return GENRE_LABELS[genre] ?? MAIN_BY_SLUG.get(genre)?.label ?? genre.charAt(0).toUpperCase() + genre.slice(1);
}

/**
 * Grafika nagłówka sekcji premier. Szukamy pliku po nazwie w
 * public/img/genres (patrz genre-art.ts) — żeby dorzucić własną, wystarczy
 * wrzucić tam plik, bez zmian w kodzie.
 */
export function sectionImage(genre: string): string | null {
  const names: Record<string, string[]> = {
    db: ["death-black-metal", "death metal", "black metal", "metal"],
    death: ["death metal", "metal"],
    black: ["black metal", "metal"],
    prog: ["prog", "progressive rock", "progressive metal"],
    other: ["inne metal", "metal"],
    jazz: ["jazz"],
    // Blok „poza kanonem" — slug kategorii nie zawsze zgadza się z nazwą pliku
    // (hiphop → hip-hop.jpg), więc każdy kod ma tu swoje zejście do szerszej nazwy.
    punk: ["punk", "punk-hardcore", "punk rock"],
    electronic: ["electronic"],
    folk: ["folk", "singer-songwriter", "neofolk"],
    country: ["country", "country-americana"],
    classical: ["classical", "klasyka", "classical-contemporary"],
    hiphop: ["hip-hop", "hip hop"],
    pop: ["pop"],
  };
  const [first, ...rest] = names[genre] ?? [genre];
  return genreImage(first, ...rest);
}
export const FLAG_LABELS: Record<string, string> = { ep: "EP", comp: "kompilacja", reissue: "reedycja", live: "live", instr: "instrumental" };

/**
 * Najnowsze wydania zestawienia — domyślnie dwa: piątek i tydzień po nim.
 *
 * `limit` liczy TERMINY, nie sekcje. Od 11.09.2026 jeden termin ma dwie sekcje
 * (metalowa + „poza kanonem"), więc dawne `.limit(2)` po wierszach pokazywało
 * dwa bloki tego samego dnia i gubiło cały drugi tydzień. Bierzemy więc tyle
 * najnowszych dat, ile poproszono, i wszystkie sekcje z tych dat — blok
 * niemetalowy zawsze pod swoim piątkiem, nie zamiast niego.
 */
/**
 * Stara zapowiedź (kind friday) nie żyje obok pełnego tygodnia (kind week) na
 * ten sam piątek. Import tylko dopisuje, więc zostawała w bazie i podmieniała
 * płytę tygodnia (11.12: Justice zamiast Void Sector Zero) — a poza filtrem
 * gatunków karta znikała.
 */
function bezStarychZapowiedzi<T extends { kind: string; sortDate: Date }>(secs: T[]): T[] {
  const tygodnie = new Set(secs.filter((s) => s.kind === "week").map((s) => s.sortDate.getTime()));
  return secs.filter((s) => !(s.kind === "friday" && tygodnie.has(s.sortDate.getTime())));
}

export async function latestSections(limit = 2, opcje: { tylkoWydane?: boolean } = {}) {
  const wszystkie = bezStarychZapowiedzi(await db.select().from(schema.releaseSections).orderBy(desc(schema.releaseSections.sortDate), asc(schema.releaseSections.kind)));
  /**
   * `tylkoWydane` — dla strony głównej.
   *
   * Premiery prowadzimy do przodu: sekcja na nadchodzący piątek stoi w bazie,
   * zanim cokolwiek wyjdzie. Na liście premier to ma sens (to jest zapowiedź),
   * ale strona główna mówi „Premiery dla Ciebie" i dawała płyty, których nie
   * da się jeszcze posłuchać — guziki Spotify i Tidala prowadziły donikąd.
   * Tutaj bierzemy więc ostatni piątek, który JUŻ był.
   */
  const wydane = opcje.tylkoWydane ? wszystkie.filter((s) => s.sortDate.getTime() <= Date.now()) : wszystkie;
  // Gdyby wszystko było jeszcze przed premierą (świeży import), lepiej pokazać
  // zapowiedź niż pustą stronę.
  const secs = wydane.length ? wydane : wszystkie;
  const terminy = [...new Set(secs.map((s) => s.sortDate.getTime()))].slice(0, limit);
  const wybrane = secs.filter((s) => terminy.includes(s.sortDate.getTime()));
  // NAJNOWSZE NA GÓRZE, a w obrębie jednego terminu: najpierw sekcja główna.
  //
  // Było chronologicznie, od najstarszego — i to był błąd widoczny gołym okiem:
  // nagłówek Premier bierze datę z pierwszej sekcji, więc w piątek 18.09 strona
  // witała napisem „Piątek 11.09.2026", a świeże premiery leżały niżej. Kto
  // wchodzi w piątek, przychodzi po TEN tydzień; zeszły jest tłem.
  return wybrane.sort(
    (a, b) => b.sortDate.getTime() - a.sortDate.getTime() || Number(a.id.endsWith("-poza")) - Number(b.id.endsWith("-poza")),
  );
}

export async function allSections() {
  return bezStarychZapowiedzi(await db.select().from(schema.releaseSections).orderBy(desc(schema.releaseSections.sortDate), asc(schema.releaseSections.kind)));
}

export async function releasesFor(sectionIds: string[]) {
  if (!sectionIds.length) return [];
  return db.select().from(schema.releases).where(inArray(schema.releases.sectionId, sectionIds)).orderBy(asc(schema.releases.position));
}

export async function bestOf(year: string) {
  const y = await db.query.bestOfYears.findFirst({ where: eq(schema.bestOfYears.year, year) });
  const entries = await db.select().from(schema.bestOfEntries).where(eq(schema.bestOfEntries.year, year)).orderBy(asc(schema.bestOfEntries.category), asc(schema.bestOfEntries.rank));
  return { year: y, entries };
}
/**
 * Roczniki od najnowszego, a „wszech czasów" (klucz `wszech`) na końcu.
 * Samo sortowanie po tekście postawiłoby „wszech" PRZED latami, a wtedy
 * strona best of i kafelek na głównej otwierałyby się na kanonie, nie na
 * bieżącym roku.
 */
export async function bestOfYears() {
  const lata = await db.select().from(schema.bestOfYears).orderBy(desc(schema.bestOfYears.year));
  const rok = (y: string) => /^\d{4}$/.test(y);
  // Kolejność chipsów: lata od najnowszego, potem kanon „wszech czasów",
  // potem dekady od najnowszej (klucze „2010s", „1990s"…).
  const dekada = (y: string) => /^\d{4}s$/.test(y);
  return [
    ...lata.filter((y) => rok(y.year)),
    ...lata.filter((y) => y.year === "wszech"),
    ...lata.filter((y) => dekada(y.year)),
    ...lata.filter((y) => !rok(y.year) && !dekada(y.year) && y.year !== "wszech"),
  ];
}
/**
 * Nazwy zapasowe kategorii best of (właściwe idą z tłumaczeń).
 *
 * Od 11.09.2026 artefakt przysyła też siedem kategorii niemetalowych, ale
 * krótszymi listami (5 pozycji, tylko bieżący rok). Dlatego ekran best of NIE
 * bierze już kategorii z tej stałej — bierze je z tego, co faktycznie jest
 * w bazie dla wybranego rocznika. Rocznik 2025 ma pięć kategorii, 2026 —
 * dwanaście, i jedno nie musi wiedzieć o drugim.
 */
export const BEST_CATS: Record<string, string> = {
  death: "Death metal",
  black: "Black metal",
  other: "Inne metal — doom / sludge / thrash / heavy / avant",
  prog: "Prog rock / prog metal",
  jazz: "Jazz",
  punk: "Punk / hardcore",
  electronic: "Elektronika",
  folk: "Folk / autorska piosenka",
  country: "Country / americana",
  classical: "Klasyka",
  hiphop: "Hip-hop",
  pop: "Pop",
};
export const BEST_ORDER = ["death", "black", "other", "prog", "jazz", "punk", "electronic", "folk", "country", "classical", "hiphop", "pop"];

/**
 * Data, kiedy pozycja faktycznie wychodzi.
 *
 * Po co: zestawienie obejmuje także NADCHODZĄCY tydzień, więc połowa listy to
 * płyty, których jeszcze nie ma. Dawanie przy nich przycisków „Spotify" i
 * „Tidal" to zapraszanie w ślepy zaułek — tam ich po prostu nie ma i nie
 * będzie do piątku.
 *
 * Dzień bierzemy z etykiety wiersza („pt 18.09"), a rok z daty sekcji, bo sama
 * etykieta go nie ma. Gdy wiersz nie mówi nic o dniu, zostaje data sekcji.
 */
export function dataPozycji(dayLabel: string | null, sectionDate: string): Date | null {
  const rok = sectionDate.match(/(\d{4})/)?.[1];
  const dzien = dayLabel?.match(/(\d{2})\.(\d{2})/);
  if (dzien && rok) return new Date(Date.UTC(+rok, +dzien[2] - 1, +dzien[1]));
  const d = sectionSortDate(sectionDate);
  return d.getTime() ? d : null;
}

/** Czy ta data jest jeszcze przed nami (dzisiejszy dzień liczy się jako „już jest"). */
export function jeszczeNieWyszla(data: Date | null): boolean {
  if (!data) return false;
  const dzis = new Date();
  const dzisUTC = Date.UTC(dzis.getFullYear(), dzis.getMonth(), dzis.getDate());
  return data.getTime() > dzisUTC;
}

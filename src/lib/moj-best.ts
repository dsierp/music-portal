/**
 * „Mój best of roku" — własna, numerowana lista płyt z danego roku.
 *
 * DLACZEGO NA LISTACH, A NIE W NOWEJ TABELI: lista z `slot` = `best-<rok>`
 * to dokładnie to, czego trzeba — jedna sztuka na osobę i rok (pilnuje tego
 * unikalny indeks user+slot), pozycje z kolejnością, okładki po MBID. Nowa
 * tabela znaczyłaby migrację na produkcji, a ta warstwa już jest i działa.
 * Z „Podróży" takie listy są wyłączone (getMyLists), bo to nie jest podróż.
 *
 * Ranking wszystkich: punkty za miejsce (nr 1 = MAKS, każde niżej o jeden
 * mniej), suma po wszystkich listach. Najprostsza reguła, którą każdy umie
 * sprawdzić w głowie — i ta sama, której używają plebiscyty.
 */
import { and, asc, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "@/db";

/** Ile płyt mieści się na jednej liście. */
export const MAKS = 20;

export const slotRoku = (rok: string) => `best-${rok}`;

/**
 * Rok, który domyślnie układamy. W styczniu wciąż poprzedni — wtedy ludzie
 * domykają podsumowania, a nowy rok ma za sobą dwa tygodnie premier.
 */
export function rokDomyslny(teraz = new Date()): string {
  const r = teraz.getUTCFullYear();
  return String(teraz.getUTCMonth() === 0 ? r - 1 : r);
}

export function rokZParametru(v: string | undefined | null): string {
  return v && /^20\d{2}$/.test(v) ? v : rokDomyslny();
}

export interface PozycjaBest {
  mbid: string;
  label: string;
  position: number;
}

async function listaRoku(userId: string, rok: string) {
  return db.query.lists.findFirst({ where: and(eq(schema.lists.userId, userId), eq(schema.lists.slot, slotRoku(rok))) });
}

export async function mojBest(userId: string, rok: string): Promise<PozycjaBest[]> {
  const lista = await listaRoku(userId, rok);
  if (!lista) return [];
  const rows = await db
    .select({ mbid: schema.listItems.targetMbid, label: schema.listItems.label, position: schema.listItems.position })
    .from(schema.listItems)
    .where(and(eq(schema.listItems.listId, lista.id), eq(schema.listItems.targetType, "ALBUM")))
    .orderBy(asc(schema.listItems.position));
  return rows;
}

/** Przenumerowanie 1..n po każdej zmianie — dziury w numeracji to później kłopot w punktach. */
async function przenumeruj(listId: string, kolejnosc: string[]) {
  for (let i = 0; i < kolejnosc.length; i++) {
    await db
      .update(schema.listItems)
      .set({ position: i + 1 })
      .where(and(eq(schema.listItems.listId, listId), eq(schema.listItems.targetType, "ALBUM"), eq(schema.listItems.targetMbid, kolejnosc[i])));
  }
  await db.update(schema.lists).set({ updatedAt: new Date() }).where(eq(schema.lists.id, listId));
}

export async function dodajDoBest(userId: string, rok: string, mbid: string, label: string, tytulListy: string): Promise<"ok" | "pelna" | "jest"> {
  let lista = await listaRoku(userId, rok);
  if (!lista) {
    const [nowa] = await db
      .insert(schema.lists)
      .values({ userId, title: tytulListy.slice(0, 200), slot: slotRoku(rok) })
      .onConflictDoNothing()
      .returning();
    lista = nowa ?? (await listaRoku(userId, rok));
  }
  if (!lista) return "pelna";
  const obecne = await mojBest(userId, rok);
  if (obecne.some((p) => p.mbid === mbid)) return "jest";
  if (obecne.length >= MAKS) return "pelna";
  await db.insert(schema.listItems).values({
    listId: lista.id,
    targetType: "ALBUM",
    targetMbid: mbid,
    label: label.slice(0, 300),
    position: obecne.length + 1,
  }).onConflictDoNothing();
  await db.update(schema.lists).set({ updatedAt: new Date() }).where(eq(schema.lists.id, lista.id));
  return "ok";
}

export async function usunZBest(userId: string, rok: string, mbid: string) {
  const lista = await listaRoku(userId, rok);
  if (!lista) return;
  await db
    .delete(schema.listItems)
    .where(and(eq(schema.listItems.listId, lista.id), eq(schema.listItems.targetType, "ALBUM"), eq(schema.listItems.targetMbid, mbid)));
  const reszta = await mojBest(userId, rok);
  await przenumeruj(lista.id, reszta.map((p) => p.mbid));
}

/** Przesunięcie o jedno miejsce w górę (-1) albo w dół (+1), albo na konkretne miejsce. */
export async function przesunWBest(userId: string, rok: string, mbid: string, cel: { o?: -1 | 1; na?: number }) {
  const lista = await listaRoku(userId, rok);
  if (!lista) return;
  const kolejnosc = (await mojBest(userId, rok)).map((p) => p.mbid);
  const i = kolejnosc.indexOf(mbid);
  if (i < 0) return;
  let j = cel.na != null ? cel.na - 1 : i + (cel.o ?? 0);
  j = Math.max(0, Math.min(kolejnosc.length - 1, j));
  if (j === i) return;
  kolejnosc.splice(i, 1);
  kolejnosc.splice(j, 0, mbid);
  await przenumeruj(lista.id, kolejnosc);
}

export interface Podpowiedz {
  mbid: string;
  label: string;
  /** skąd ją wzięliśmy — do podpisu pod kafelkiem */
  dlaczego: "ocena" | "ulubiona" | "grana";
  ocena?: number;
  ile?: number;
}

/**
 * Które z tych płyt są z danego roku.
 *
 * Trzy źródła, bo żadne nie jest pełne: kopia MusicBrainz (data pierwszego
 * wydania — ale zrzut bywa sprzed paru miesięcy i najświeższych płyt nie
 * zna), premiery portalu z tego roku i redakcyjny best of tego roku. Płyta
 * z listopada, której nie ma jeszcze w kopii, i tak jest w premierach.
 */
async function zRoku(mbids: string[], rok: string): Promise<Set<string>> {
  const tak = new Set<string>();
  if (!mbids.length) return tak;
  const uuid = mbids.filter((m) => /^[0-9a-f-]{36}$/i.test(m));
  try {
    const w = (await db.execute(
      sql`select gid::text as mbid from mb.plyta where gid = any(${`{${uuid.join(",")}}`}::uuid[]) and left(coalesce(doc->>'first-release-date',''), 4) = ${rok}`,
    )) as unknown as { rows: { mbid: string }[] };
    for (const r of w.rows ?? []) tak.add(r.mbid);
  } catch {
    // kopii może nie być — zostają dwa pozostałe źródła
  }
  const premiery = await db
    .select({ mbid: schema.releases.mbid })
    .from(schema.releases)
    .innerJoin(schema.releaseSections, eq(schema.releaseSections.id, schema.releases.sectionId))
    .where(and(inArray(schema.releases.mbid, mbids), sql`extract(year from ${schema.releaseSections.sortDate}) = ${Number(rok)}`))
    .catch(() => []);
  for (const r of premiery) if (r.mbid) tak.add(r.mbid);
  const best = await db
    .select({ mbid: schema.bestOfEntries.mbid })
    .from(schema.bestOfEntries)
    .where(and(inArray(schema.bestOfEntries.mbid, mbids), eq(schema.bestOfEntries.year, rok)))
    .catch(() => []);
  for (const r of best) if (r.mbid) tak.add(r.mbid);
  return tak;
}

/**
 * Podpowiedzi: to, co człowiek sam już o tym roku powiedział portalowi —
 * oceny, ★, najczęściej grane — ograniczone do płyt z tego roku i bez tych,
 * które już są na liście. Lista ma się układać z gotowych klocków, a nie
 * z pustej wyszukiwarki.
 */
export async function podpowiedziBest(userId: string, rok: string, juz: Set<string>, ile = 24): Promise<Podpowiedz[]> {
  const [oceny, lubiane, grane] = await Promise.all([
    db
      .select({ mbid: schema.ratings.targetMbid, label: schema.ratings.label, score: schema.ratings.score })
      .from(schema.ratings)
      .where(and(eq(schema.ratings.userId, userId), eq(schema.ratings.targetType, "ALBUM")))
      .catch(() => []),
    db
      .select({ mbid: schema.likedAlbums.mbid, title: schema.likedAlbums.title, artist: schema.likedAlbums.artistName })
      .from(schema.likedAlbums)
      .where(and(eq(schema.likedAlbums.userId, userId), eq(schema.likedAlbums.kind, "like")))
      .catch(() => []),
    db
      .select({
        mbid: sql<string>`max(${schema.plays.mbid})`,
        artist: sql<string>`max(${schema.plays.artist})`,
        album: sql<string>`max(${schema.plays.album})`,
        n: sql<number>`count(*)`,
      })
      .from(schema.plays)
      .where(and(eq(schema.plays.userId, userId), sql`${schema.plays.mbid} is not null`))
      .groupBy(schema.plays.mbid)
      .catch(() => []),
  ]);

  const wg = new Map<string, Podpowiedz & { waga: number }>();
  const dodaj = (p: Podpowiedz, waga: number) => {
    if (!p.mbid || juz.has(p.mbid)) return;
    const było = wg.get(p.mbid);
    if (!było || waga > było.waga) wg.set(p.mbid, { ...p, waga, ocena: p.ocena ?? było?.ocena, ile: p.ile ?? było?.ile });
    else wg.set(p.mbid, { ...było, ocena: było.ocena ?? p.ocena, ile: było.ile ?? p.ile });
  };
  for (const o of oceny) if (o.label) dodaj({ mbid: o.mbid, label: o.label, dlaczego: "ocena", ocena: o.score }, 100 + o.score * 10);
  for (const l of lubiane) dodaj({ mbid: l.mbid, label: `${l.artist} – ${l.title}`, dlaczego: "ulubiona" }, 150);
  for (const g of grane) if (g.mbid && g.album) dodaj({ mbid: g.mbid, label: `${g.artist} – ${g.album}`, dlaczego: "grana", ile: Number(g.n) }, 50 + Math.min(Number(g.n), 40));

  const kandydaci = [...wg.values()];
  const roczne = await zRoku(kandydaci.map((k) => k.mbid), rok);
  return kandydaci
    .filter((k) => roczne.has(k.mbid))
    .sort((a, b) => b.waga - a.waga)
    .slice(0, ile)
    .map((k) => ({ mbid: k.mbid, label: k.label, dlaczego: k.dlaczego, ocena: k.ocena, ile: k.ile }));
}

export interface WynikPlebiscytu {
  mbid: string;
  label: string;
  punkty: number;
  list: number;
  srednia: number;
  najwyzej: number;
}

/** Ranking ze wszystkich list tego roku. Anonimowy: liczby, bez tego, kto co wpisał. */
export async function plebiscyt(rok: string): Promise<{ wyniki: WynikPlebiscytu[]; glosujacych: number }> {
  const rows = await db
    .select({
      listId: schema.listItems.listId,
      mbid: schema.listItems.targetMbid,
      label: schema.listItems.label,
      position: schema.listItems.position,
    })
    .from(schema.listItems)
    .innerJoin(schema.lists, eq(schema.lists.id, schema.listItems.listId))
    .where(and(eq(schema.lists.slot, slotRoku(rok)), eq(schema.listItems.targetType, "ALBUM")))
    .catch(() => []);
  const listy = new Set(rows.map((r) => r.listId));
  const wg = new Map<string, { label: string; punkty: number; pozycje: number[] }>();
  for (const r of rows) {
    if (r.position < 1 || r.position > MAKS) continue;
    const w = wg.get(r.mbid) ?? { label: r.label, punkty: 0, pozycje: [] };
    w.punkty += MAKS + 1 - r.position;
    w.pozycje.push(r.position);
    wg.set(r.mbid, w);
  }
  const wyniki = [...wg.entries()]
    .map(([mbid, w]) => ({
      mbid,
      label: w.label,
      punkty: w.punkty,
      list: w.pozycje.length,
      srednia: Math.round((w.pozycje.reduce((a, b) => a + b, 0) / w.pozycje.length) * 10) / 10,
      najwyzej: Math.min(...w.pozycje),
    }))
    .sort((a, b) => b.punkty - a.punkty || b.list - a.list || a.srednia - b.srednia);
  return { wyniki, glosujacych: listy.size };
}

/** Lata, dla których ktokolwiek ułożył listę — do przełącznika lat. */
export async function lataPlebiscytu(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ slot: schema.lists.slot })
    .from(schema.lists)
    .where(like(schema.lists.slot, "best-%"))
    .catch(() => []);
  return rows
    .map((r) => (r.slot ?? "").slice(5))
    .filter((r) => /^20\d{2}$/.test(r))
    .sort()
    .reverse();
}

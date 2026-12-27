import type { Metadata } from "next";
import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { getUserLocale } from "@/lib/user-data";
import { MAKS, lataPlebiscytu, mojBest, plebiscyt, rokZParametru } from "@/lib/moj-best";
import { rozbijEtykiete } from "@/lib/names";
import { Cover } from "@/components/cover";
import { i18n } from "@/lib/t";
import { fmt } from "@/lib/i18n";

export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }): Promise<Metadata> {
  const { t } = await i18n();
  return { title: fmt(t.mybest.usersTitle, { rok: rokZParametru((await searchParams).rok) }) };
}
export const dynamic = "force-dynamic";

/**
 * Best of roku według użytkowników — suma punktów ze wszystkich „Moich best of".
 *
 * Anonimowo: widać płytę, punkty, na ilu listach jest, średnie i najwyższe
 * miejsce. Kto co wpisał — nie. Przy Twoich płytach stoi Twoje miejsce,
 * żeby było widać, gdzie się zgadzasz z resztą.
 */
export default async function BestUzytkownikowPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const rok = rokZParametru((await searchParams).rok);
  const user = await currentUser().catch(() => null);
  const { t } = await i18n(user ? await getUserLocale(user.id).catch(() => null) : null);
  const m = t.mybest;

  const [{ wyniki, glosujacych }, lata, moje] = await Promise.all([
    plebiscyt(rok).catch(() => ({ wyniki: [], glosujacych: 0 })),
    lataPlebiscytu().catch(() => []),
    user ? mojBest(user.id, rok).catch(() => []) : Promise.resolve([]),
  ]);
  const mojeMiejsce = new Map(moje.map((p, i) => [p.mbid, i + 1]));
  const przelacznik = [...new Set([rok, ...lata])].sort().reverse();

  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-4xl">{fmt(m.usersTitle, { rok })}</h1>
        <p className="mt-2 max-w-2xl text-sm text-text2">{fmt(m.usersIntro, { maks: MAKS })}</p>
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          {przelacznik.map((r) => (
            <Link key={r} href={`/best-of/uzytkownicy?rok=${r}`} className={`chip whitespace-nowrap ${r === rok ? "chip-on" : ""}`}>
              {r}
            </Link>
          ))}
          <span className="ml-3 text-sm text-muted">{fmt(m.usersVoters, { n: glosujacych })}</span>
          <Link href={`/moj-best?rok=${rok}`} className="ml-3 text-sm text-muted underline hover:text-accent2">
            {fmt(m.linkMine, { rok })}
          </Link>
        </div>
      </header>

      {wyniki.length === 0 ? (
        <p className="card text-sm text-muted">{fmt(m.usersEmpty, { rok })}</p>
      ) : (
        <ol className="space-y-2">
          {wyniki.map((w, i) => {
            const { artist, title } = rozbijEtykiete(w.label);
            const moje = mojeMiejsce.get(w.mbid);
            return (
              <li key={w.mbid} className="card flex items-center gap-3 py-2">
                <span className="w-8 shrink-0 text-right font-mono text-lg tabular-nums text-accent2">{i + 1}</span>
                <Link href={`/album/${w.mbid}`} className="shrink-0">
                  <Cover mbid={w.mbid} size={48} noCoverLabel={t.album.noCoverLabel} />
                </Link>
                <Link href={`/album/${w.mbid}`} className="min-w-0 flex-1 hover:text-accent2">
                  <div className="truncate font-semibold">{title || w.label}</div>
                  <div className="truncate text-sm text-muted">
                    {artist}
                    {moje ? ` · ${fmt(m.onList, { rok, miejsce: moje })}` : ""}
                  </div>
                </Link>
                <dl className="grid shrink-0 grid-cols-2 gap-x-4 text-right text-xs tabular-nums text-muted sm:grid-cols-4">
                  <div>
                    <dt className="sr-only">{m.colPoints}</dt>
                    <dd><b className="text-base text-text">{w.punkty}</b> {m.colPoints}</dd>
                  </div>
                  <div>
                    <dt className="sr-only">{m.colLists}</dt>
                    <dd>{w.list} {m.colLists}</dd>
                  </div>
                  <div className="hidden sm:block">
                    <dt className="inline">{m.colAvg} </dt>
                    <dd className="inline">{w.srednia}</dd>
                  </div>
                  <div className="hidden sm:block">
                    <dt className="inline">{m.colBest} </dt>
                    <dd className="inline">#{w.najwyzej}</dd>
                  </div>
                </dl>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

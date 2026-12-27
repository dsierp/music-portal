import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { getUserLocale } from "@/lib/user-data";
import { MAKS, mojBest, podpowiedziBest, rokDomyslny, rokZParametru } from "@/lib/moj-best";
import { rozbijEtykiete } from "@/lib/names";
import { Cover } from "@/components/cover";
import { bestDodajAction, bestPrzesunAction, bestUsunAction } from "@/app/actions";
import { i18n } from "@/lib/t";
import { fmt } from "@/lib/i18n";

export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }): Promise<Metadata> {
  const { t } = await i18n();
  return { title: fmt(t.mybest.title, { rok: rokZParametru((await searchParams).rok) }) };
}
export const dynamic = "force-dynamic";

/**
 * „Mój best of roku" — numerowana lista płyt, układana z podpowiedzi.
 *
 * Zwykłe formularze (bez przeciągania): działa bez JavaScriptu, na telefonie
 * i z klawiatury. Strzałki o jedno miejsce plus pole „na miejsce" do dużych
 * skoków — przeciąganie dwudziestu pozycji palcem i tak nikomu nie wychodzi.
 */
export default async function MojBestPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const rok = rokZParametru(sp.rok);
  const user = await currentUser();
  if (!user) redirect(`/login?callbackUrl=${encodeURIComponent(`/moj-best?rok=${rok}`)}`);
  const { t } = await i18n(await getUserLocale(user.id).catch(() => null));
  const m = t.mybest;

  const lista = await mojBest(user.id, rok).catch(() => []);
  const podpowiedzi = await podpowiedziBest(user.id, rok, new Set(lista.map((p) => p.mbid))).catch(() => []);
  const pelna = lista.length >= MAKS;
  const biezacy = Number(rokDomyslny());
  const lata = [biezacy, biezacy - 1, biezacy - 2].map(String);

  return (
    <div className="space-y-10">
      <header>
        <h1 className="text-4xl">{fmt(m.title, { rok })}</h1>
        <p className="mt-2 max-w-2xl text-sm text-text2">{fmt(m.intro, { maks: MAKS })}</p>
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          {lata.map((r) => (
            <Link key={r} href={`/moj-best?rok=${r}`} className={`chip whitespace-nowrap ${r === rok ? "chip-on" : ""}`}>
              {r}
            </Link>
          ))}
          <Link href={`/best-of/uzytkownicy?rok=${rok}`} className="ml-3 text-sm text-muted underline hover:text-accent2">
            {m.linkUsers}
          </Link>
        </div>
      </header>

      <section>
        {lista.length === 0 ? (
          <p className="card text-sm text-muted">{m.empty}</p>
        ) : (
          <ol className="space-y-2">
            {lista.map((p, i) => {
              const { artist, title } = rozbijEtykiete(p.label);
              return (
                <li key={p.mbid} className="card flex items-center gap-3 py-2">
                  <span className="w-8 shrink-0 text-right font-mono text-lg tabular-nums text-accent2">{i + 1}</span>
                  <Link href={`/album/${p.mbid}`} className="shrink-0">
                    <Cover mbid={p.mbid} size={48} noCoverLabel={t.album.noCoverLabel} />
                  </Link>
                  <Link href={`/album/${p.mbid}`} className="min-w-0 flex-1 hover:text-accent2">
                    <div className="truncate font-semibold">{title || p.label}</div>
                    {artist && <div className="truncate text-sm text-muted">{artist}</div>}
                  </Link>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                    <form action={bestPrzesunAction}>
                      <input type="hidden" name="rok" value={rok} />
                      <input type="hidden" name="mbid" value={p.mbid} />
                      <input type="hidden" name="o" value="-1" />
                      <button className="btn px-2" disabled={i === 0} title={m.up} aria-label={m.up}>↑</button>
                    </form>
                    <form action={bestPrzesunAction}>
                      <input type="hidden" name="rok" value={rok} />
                      <input type="hidden" name="mbid" value={p.mbid} />
                      <input type="hidden" name="o" value="1" />
                      <button className="btn px-2" disabled={i === lista.length - 1} title={m.down} aria-label={m.down}>↓</button>
                    </form>
                    <form action={bestPrzesunAction} className="hidden items-center gap-1 sm:flex">
                      <input type="hidden" name="rok" value={rok} />
                      <input type="hidden" name="mbid" value={p.mbid} />
                      <input
                        name="na"
                        type="number"
                        min={1}
                        max={lista.length}
                        placeholder="#"
                        aria-label={m.moveTo}
                        title={m.moveTo}
                        className="input w-14 px-2 py-1 text-sm"
                      />
                    </form>
                    <form action={bestUsunAction}>
                      <input type="hidden" name="rok" value={rok} />
                      <input type="hidden" name="mbid" value={p.mbid} />
                      <button className="btn px-2" title={m.remove} aria-label={m.remove}>✕</button>
                    </form>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {pelna && <p className="mt-3 text-sm text-muted">{fmt(m.full, { maks: MAKS })}</p>}
      </section>

      <section>
        <h2 className="text-3xl">{m.suggestions}</h2>
        <p className="mt-1 text-sm text-muted">{fmt(m.suggestionsIntro, { rok })}</p>
        {podpowiedzi.length === 0 ? (
          <p className="mt-3 text-sm text-muted">{fmt(m.suggestionsEmpty, { rok })}</p>
        ) : (
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {podpowiedzi.map((p) => {
              const { artist, title } = rozbijEtykiete(p.label);
              const dlaczego =
                p.dlaczego === "ocena"
                  ? fmt(m.whyRated, { ocena: p.ocena ?? "" })
                  : p.dlaczego === "ulubiona"
                    ? m.whyLiked
                    : fmt(m.whyPlayed, { ile: p.ile ?? "" });
              return (
                <li key={p.mbid} className="card flex items-center gap-3 py-2">
                  <Link href={`/album/${p.mbid}`} className="shrink-0">
                    <Cover mbid={p.mbid} size={44} noCoverLabel={t.album.noCoverLabel} />
                  </Link>
                  <Link href={`/album/${p.mbid}`} className="min-w-0 flex-1 hover:text-accent2">
                    <div className="truncate font-semibold">{title || p.label}</div>
                    <div className="truncate text-xs text-muted">
                      {artist}
                      {artist ? " · " : ""}
                      {dlaczego}
                    </div>
                  </Link>
                  {!pelna && (
                    <form action={bestDodajAction} className="shrink-0">
                      <input type="hidden" name="rok" value={rok} />
                      <input type="hidden" name="mbid" value={p.mbid} />
                      <input type="hidden" name="label" value={p.label} />
                      <button className="btn whitespace-nowrap">{m.add}</button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

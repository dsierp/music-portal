import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getAlbum, getArtist, getDiscography, isMusicianRole, fmtLength, MbError } from "@/lib/musicbrainz";
import { wikiAlbumRatings, wikiFromLinks, wikiPersonnel } from "@/lib/wikipedia";
import { nameKeys } from "@/lib/names";
import { MbUnavailable } from "@/components/mb-unavailable";
import { ScreenHelp } from "@/components/screen-help";
import { currentUser } from "@/lib/auth";
import { albumSentiment, commentTree, getMyLists, likeCount, listsWith, ratingAverages, ratingSummary, wDoPosluchania } from "@/lib/user-data";
import { AddToList } from "@/components/add-to-list";
import { MAKS, mojBest, rokDomyslny } from "@/lib/moj-best";
import { DoPosluchania } from "@/components/do-posluchania";
import { bestDodajAction, toggleFavorite, toggleLike } from "@/app/actions";
import { LinksRow, ReviewLinks } from "@/components/links";
import { getExternalRatings } from "@/lib/externalRatings";
import { dbSafe } from "@/lib/db-safe";
import { DbWarning } from "@/components/db-warning";
import { RatingsBar } from "@/components/ratings-bar";
import { RatingPanel } from "@/components/rating";
import { Comments } from "@/components/comments";
import { AlbumCard, CreditLinks, typeLabel } from "@/components/cards";
import { Cover } from "@/components/cover";
import { YoutubeVideos } from "@/components/youtube";
import { Teledyski } from "@/components/teledyski";
import { LineupTimeline } from "@/components/lineup-timeline";
import { Suspense } from "react";
import type { Dict } from "@/lib/dict";
import { i18n } from "@/lib/t";
import { fmt, formatDate, formatNumber, plural, wikiLangs } from "@/lib/i18n";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f-]{36}$/;
const EMPTY_SUMMARY = { avg: null, count: 0, histogram: new Array(11).fill(0) as number[], mine: null };

export async function generateMetadata({ params }: { params: Promise<{ mbid: string }> }): Promise<Metadata> {
  const { mbid } = await params;
  if (!UUID.test(mbid)) return {};
  try {
    const a = await getAlbum(mbid);
    return { title: `${a.artistText} – ${a.title}` };
  } catch {
    return {};
  }
}

export default async function AlbumPage({
  params,
  searchParams,
}: {
  params: Promise<{ mbid: string }>;
  searchParams: Promise<{ nielubie?: string }>;
}) {
  const { mbid } = await params;
  // ?nielubie=<mbid artysty> — pytanie zadane po odrzuceniu płyty. Trzymamy je
  // w adresie, bo dzięki temu przeżywa przeładowanie i nie wymaga javascriptu.
  const pytanieOArtyste = (await searchParams).nielubie ?? "";
  if (!UUID.test(mbid)) notFound();
  const { locale, t } = await i18n();
  let album;
  try {
    album = await getAlbum(mbid);
  } catch (e) {
    if (e instanceof MbError && e.status === 404) notFound();
    // 503/limit zapytań: spokojny komunikat zamiast czerwonego ekranu.
    if (e instanceof MbError) return <MbUnavailable what={t.album.mbUnavailableWhat} />;
    throw e;
  }
  const user = await currentUser();
  const mainArtist = album.credit[0];
  /**
   * Adresy Spotify i Tidala NIE są już tu podmieniane.
   *
   * Kiedyś stała tu łatka: gdy MusicBrainz nie miał adresu płyty, podstawialiśmy
   * własną trasę `/go/spotify` — ale tylko dla Spotify i tylko na tym ekranie.
   * Dziś oba serwisy prowadzą przez jeden wspólny guzik (`components/serwisy.tsx`
   * → `/go/serwis`), który sam wybiera drogę i zapisuje wyjście w dzienniku.
   * Łatka była więc trzecim mechanizmem robiącym to samo gorzej.
   */
  const linki = album.links;
  // Dane z bazy przez dbSafe: gdy lokalna baza padnie, strona ma dalej pokazać
  // to, co pochodzi z MusicBrainz/Wikipedii, a nie zamienić się w ekran błędu.
  const [summaryS, treeS, likedS, likesS, wiki, more, externalRatings, pressRatings, band] = await Promise.all([
    dbSafe(ratingSummary("ALBUM", mbid, user?.id), EMPTY_SUMMARY),
    dbSafe(commentTree("ALBUM", mbid), []),
    dbSafe(user ? albumSentiment(user.id, mbid) : Promise.resolve(null), null as "like" | "dislike" | null),
    dbSafe(likeCount(mbid), 0),
    wikiFromLinks(album.links, wikiLangs(locale)).catch(() => null),
    mainArtist ? getDiscography(mainArtist.mbid).catch(() => []) : Promise.resolve([]),
    getExternalRatings(album.links).catch(() => []),
    wikiAlbumRatings(album.links, wikiLangs(locale)).catch(() => []),
    // skład zespołu = źródło MBID-ów dla nazwisk z Wikipedii (żeby dało się w nie kliknąć)
    mainArtist ? getArtist(mainArtist.mbid).catch(() => null) : Promise.resolve(null),
  ]);
  const summary = summaryS.value;
  const tree = treeS.value;
  const liked = likedS.value;
  const likes = likesS.value;
  const others = more.filter((a) => a.mbid !== mbid && a.primaryType === "Album" && !a.secondaryTypes.length).slice(0, 8);

  /**
   * TEN SAM TYTUŁ DRUGI RAZ W MUSICBRAINZ.
   *
   * Morgoth: „Resurrection Absurd / The Eternal Fall" figuruje tam dwa razy —
   * raz jako wydanie z 1990, raz jako osobna grupa dla wznowienia Century
   * Media z 2013. Portal pokazuje to, co w danej grupie stoi, więc płyta
   * z 1990 wyświetlała się jako „album 2013" i wyglądało to na naszą pomyłkę.
   * Nie zgadujemy, który wpis jest właściwy — to praca dla redaktorów
   * MusicBrainz — ale mówimy, że drugi istnieje, i prowadzimy do niego.
   *
   * Dopasowanie po tytule ze zignorowaniem kolejności części po ukośniku:
   * „A / B" i „B / A" to dla ludzi ta sama składanka, dla bazy dwa napisy.
   * Liczymy z dyskografii, która i tak jest już wczytana — zero zapytań.
   */
  const kluczTytulu = (x: string) =>
    x
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .split("/")
      .map((cz) => cz.replace(/[^a-z0-9]+/g, " ").trim())
      .filter(Boolean)
      .sort()
      .join(" | ");
  const tenSamTytul = kluczTytulu(album.title);
  const blizniaki = more
    .filter((x) => x.mbid !== mbid && kluczTytulu(x.title) === tenSamTytul)
    .slice(0, 3);
  /**
   * ROK BIERZEMY Z NAJWCZEŚNIEJSZEGO WYSTĄPIENIA TEGO TYTUŁU.
   *
   * Przy Morgothu wpis, na który trafia portal, to wznowienie z 2013 — więc
   * nagłówek mówił „album 2013" o materiale z 1990. Data pierwszego wydania
   * grupy jest prawdziwa dla TEJ grupy, ale nieprawdziwa dla płyty, o którą
   * człowiekowi chodzi. Skoro widzimy drugi wpis z tym samym tytułem
   * i wcześniejszą datą, to on mówi, kiedy ta rzecz wyszła po raz pierwszy.
   * Datę samego wydania z tego wpisu zostawiamy niżej, w linijce „wydano" —
   * nic nie ukrywamy, tylko porządkujemy, co jest czym.
   */
  const rocznik = (x: { year: string | null }) => (x.year && /^\d{4}$/.test(x.year) ? x.year : null);
  const rokNajwczesniejszy = [album, ...blizniaki]
    .map(rocznik)
    .filter((r): r is string => !!r)
    .sort()[0] ?? album.year;
  const rokZWpisu = rocznik(album);
  const rokInny = !!rokNajwczesniejszy && !!rokZWpisu && rokNajwczesniejszy !== rokZWpisu;
  const [mojeListy, naListach, wKolejce] = user
    ? await Promise.all([
        getMyLists(user.id).catch(() => []),
        listsWith(user.id, "ALBUM", mbid).catch(() => []),
        wDoPosluchania(user.id, "ALBUM", mbid).catch(() => false),
      ])
    : [[] as Awaited<ReturnType<typeof getMyLists>>, [] as string[], false];
  // „Do mojego best of" — tylko przy płytach z roku, który właśnie się układa,
  // albo gdy płyta już na tej liście jest (wtedy pokazujemy jej miejsce).
  const rokBest = rokDomyslny();
  const mojBestRoku = user ? await mojBest(user.id, rokBest).catch(() => []) : [];
  const miejsceWBest = mojBestRoku.findIndex((p) => p.mbid === mbid) + 1;
  const pokazBest = !!user && (miejsceWBest > 0 || (rokNajwczesniejszy === rokBest && mojBestRoku.length < MAKS));
  const otherRatingsS = await dbSafe(ratingAverages("ALBUM", others.map((a) => a.mbid)), new Map<string, { avg: number; count: number }>());
  const otherRatings = otherRatingsS.value;
  const dbDown = summaryS.failed || treeS.failed || likedS.failed || likesS.failed || otherRatingsS.failed;
  const musicians = album.credits.filter((c) => c.roles.some(isMusicianRole));
  const staff = album.credits.filter((c) => !c.roles.some(isMusicianRole));
  // Okładka to osobna kategoria, nie „produkcja i inne": autor okładki bywa
  // powodem, dla którego sięga się po płytę, i jest pełnoprawnym węzłem podróży
  // — z jego strony widać wszystkie płyty, które oprawił.
  const COVER_ROLES = /design|illustration|art direction|graphic|photograph|artwork/i;
  const coverArtists = staff.filter((c) => c.roles.some((r) => COVER_ROLES.test(r)));
  const discs = [...new Set(album.tracks.map((tr) => tr.disc))];
  // MusicBrainz nierzadko nie ma jeszcze składu na poziomie nagrań — wtedy bierzemy
  // listę z sekcji "Skład"/"Personnel" na Wikipedii.
  const wikiCredits = !musicians.length && wiki ? await wikiPersonnel(wiki.lang, wiki.title).catch(() => null) : null;
  // Skład zespołu Z CZASU tej płyty — z dat członkostwa, czyli z tego samego
  // źródła, z którego rysuje się oś czasu na stronie zespołu.
  //
  // Po co, skoro wyżej są credits: MusicBrainz opisuje nagrania wybiórczo i przy
  // wielu płytach zna jedno nazwisko (tu: wokalistę), podczas gdy Metal-Archives
  // pokazuje pełną piątkę. Daty członkostwa MB ma komplet, więc dokładamy je jako
  // osobną, wyraźnie podpisaną listę — to nie są credits z okładki i nie udajemy,
  // że są.
  const albumDate = album.firstReleaseDate ?? null;
  /**
   * SKŁAD Z CZASU PŁYTY TO TYLKO CI Z DATAMI.
   *
   * Wcześniej wpadali tu również ludzie bez żadnej daty — wystarczyło, że
   * MusicBrainz ma ich za obecnych. Wychodziła z tego nieścisłość na jednej
   * stronie: nagłówek „Zespół w tym czasie" wymieniał czterech muzyków z „?–",
   * a wykres niżej rysował ich przerywaną ramką jako „nie wiadomo kiedy"
   * i pokazywał w tym roku zupełnie inny skład. Kto nie ma ani jednej daty,
   * nie da się umieścić w czasie — więc nie twierdzimy, że wtedy grał;
   * wymieniamy go osobno, pod listą.
   */
  const zDatami = (band?.members ?? []).filter((m) => m.begin || m.end);
  const bezDatWszyscy = (band?.members ?? []).filter((m) => !m.begin && !m.end);
  const lineupThen = (() => {
    if (!zDatami.length || !albumDate) return [];
    const inRange = zDatami.filter((m) => {
      if (m.begin && m.begin > albumDate) return false;
      if (m.end && m.end < albumDate) return false;
      return true;
    });
    const already = new Set(musicians.map((c) => c.mbid));
    return inRange.filter((m) => !already.has(m.mbid));
  })();
  // Bez dat: wymieniamy z nazwiska, ale bez udawania, że to skład z tego roku.
  const bezDat = (() => {
    if (!albumDate) return [];
    const already = new Set(musicians.map((c) => c.mbid));
    return bezDatWszyscy.filter((m) => !already.has(m.mbid)).slice(0, 12);
  })();
  // …i dopasowujemy nazwiska do MBID-ów (członkowie zespołu + credits z MB), żeby
  // dało się w nie kliknąć — bez tego "podróż" po składach urywa się na tej stronie.
  const knownPeople = new Map<string, string>();
  for (const m of [...(band?.members ?? []), ...(band?.memberOf ?? [])]) {
    for (const k of nameKeys(m.name)) knownPeople.set(k, m.mbid);
  }
  for (const c of album.credits) for (const k of nameKeys(c.name)) knownPeople.set(k, c.mbid);
  const findPerson = (name: string) => nameKeys(name).map((k) => knownPeople.get(k)).find(Boolean) ?? null;

  // Kto stoi wyżej, w składzie zespołu — żeby nie pokazywać go drugi raz
  // w kredytach poniżej. Porównujemy po nazwisku, bo credits z Wikipedii
  // nie mają MBID-ów.
  const wSkladzie = new Set(lineupThen.map((m) => m.name.toLowerCase()));

  return (
    <>
    {dbDown && <DbWarning />}
    <div className="grid gap-8 lg:grid-cols-[1fr_340px]">
      <div>
        <header className="flex flex-col gap-4 sm:flex-row">
          <div className="shrink-0">
            <Cover mbid={mbid} size={176} className="shadow-lg" noCoverLabel={t.album.noCoverLabel} />
            {/* Cover Art Archive trzyma też oryginał — bywa wielki i wart obejrzenia. */}
            <a
              href={`https://coverartarchive.org/release-group/${mbid}/front`}
              target="_blank"
              rel="noopener"
              className="mt-1 block text-center font-mono text-[10px] text-faint hover:text-accent2"
            >
              {t.album.fullSizeCover}
            </a>
          </div>
          <div className="min-w-0">
            <div className="label">
              {typeLabel(album)}{rokNajwczesniejszy ? ` · ${rokNajwczesniejszy}` : ""}
              {rokInny && <span className="ml-2 text-faint">{fmt(t.album.thisEntryYear, { year: rokZWpisu! })}</span>}
            </div>
            <h1 className="text-4xl leading-tight">{album.title}</h1>
            <div className="mt-1 text-xl text-text2"><CreditLinks credit={album.credit} /></div>
            {album.disambiguation && <div className="text-sm text-muted">{album.disambiguation}</div>}
            <div className="mt-2 flex flex-wrap gap-x-3 font-mono text-xs text-muted">
              {album.releaseDate && <span>{fmt(t.album.releasedOn, { date: formatDate(album.releaseDate, locale) })}</span>}
              {album.labels.length > 0 && <span>{album.labels.join(", ")}</span>}
            </div>
            {blizniaki.length > 0 && (
              <p className="mt-2 text-xs text-faint">
                {t.album.duplicateNote}{" "}
                {blizniaki.map((x, i) => (
                  <span key={x.mbid}>
                    {i > 0 && ", "}
                    <Link href={`/album/${x.mbid}`} className="underline hover:text-accent2">
                      {x.title}{x.year ? ` (${x.year})` : ""}
                    </Link>
                  </span>
                ))}
              </p>
            )}
            {album.genres.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {album.genres.map((g) => <Link key={g} href={`/szukaj?q=${encodeURIComponent(g)}`} className="chip">{g}</Link>)}
              </div>
            )}
            {coverArtists.length > 0 && (
              <p className="mt-2 text-sm">
                <span className="label mr-1">{t.album.coverLabel}</span>
                {coverArtists.map((c, i) => (
                  <span key={c.mbid}>
                    {i > 0 && ", "}
                    <Link href={`/artist/${c.mbid}`} className="hover:text-accent2 hover:underline">{c.name}</Link>
                    <span className="ml-1 font-mono text-[10px] text-faint">{c.roles.join(", ")}</span>
                  </span>
                ))}
              </p>
            )}
            <div className="mt-3"><LinksRow links={linki} wikiUrl={wiki?.url} mbid={mbid} typ="release-group" etykieta={`${album.artistText} – ${album.title}`} /></div>
            <div className="mt-3 flex items-center gap-3">
              {user ? (
                // Dwa przyciski, nie jeden przełącznik: „lubię" i „nie moja bajka"
                // to nie są dwa końce jednej skali — większość płyt zostaje bez
                // znaku i tak ma być.
                <>
                  <form action={toggleLike}>
                    <input type="hidden" name="mbid" value={mbid} />
                    <input type="hidden" name="current" value={liked ?? ""} />
                    <input type="hidden" name="kind" value="like" />
                    <input type="hidden" name="title" value={album.title} />
                    <input type="hidden" name="artistName" value={album.artistText} />
                    <input type="hidden" name="artistMbid" value={mainArtist?.mbid ?? ""} />
                    <button className={`btn ${liked === "like" ? "btn-accent" : ""}`}>
                      {liked === "like" ? t.album.likeActive : t.album.likeAdd}
                    </button>
                  </form>
                  <form action={toggleLike}>
                    <input type="hidden" name="mbid" value={mbid} />
                    <input type="hidden" name="current" value={liked ?? ""} />
                    <input type="hidden" name="kind" value="dislike" />
                    <input type="hidden" name="title" value={album.title} />
                    <input type="hidden" name="artistName" value={album.artistText} />
                    <input type="hidden" name="artistMbid" value={mainArtist?.mbid ?? ""} />
                    <button className={`btn ${liked === "dislike" ? "btn-warn" : ""}`}>
                      {liked === "dislike" ? t.album.dislikeActive : t.album.dislikeAdd}
                    </button>
                  </form>
                </>
              ) : (
                <Link href={`/login?callbackUrl=/album/${mbid}`} className="btn">{t.album.likeAdd}</Link>
              )}
              {user && (
                <DoPosluchania
                  type="ALBUM"
                  mbid={mbid}
                  label={`${album.artistText} – ${album.title}`}
                  jest={wKolejce}
                  t={{ add: t.lists.laterAdd, on: t.lists.laterOn, remove: t.lists.laterRemove }}
                />
              )}
              {pokazBest &&
                (miejsceWBest > 0 ? (
                  <Link href={`/moj-best?rok=${rokBest}`} className="btn btn-warn">
                    {fmt(t.mybest.onList, { rok: rokBest, miejsce: miejsceWBest })}
                  </Link>
                ) : (
                  <form action={bestDodajAction}>
                    <input type="hidden" name="rok" value={rokBest} />
                    <input type="hidden" name="mbid" value={mbid} />
                    <input type="hidden" name="label" value={`${album.artistText} – ${album.title}`} />
                    <button className="btn">{fmt(t.mybest.addButton, { rok: rokBest })}</button>
                  </form>
                ))}
              {user && (
                <AddToList
                  type="ALBUM"
                  mbid={mbid}
                  label={`${album.artistText} – ${album.title}`}
                  lists={mojeListy}
                  already={naListach}
                  t={{
                    addTo: t.lists.addTo,
                    pick: t.lists.pickList,
                    newList: t.lists.orNewList,
                    newPlaceholder: t.lists.newListPlaceholder,
                    add: t.lists.addToSubmit,
                    onList: t.lists.onLists,
                  }}
                />
              )}
              {/* Stąd w nieznane, z gotowym pytaniem. Płyta, którą właśnie
                  oglądasz, jest najlepszym możliwym punktem wyjścia — a bez
                  tego trzeba było iść do osobnej zakładki i przepisywać nazwę
                  ręcznie. Pytanie ląduje w polu, więc da się je poprawić przed
                  wysłaniem. */}
              {user && (
                <Link
                  href={`/rozmowa?opis=${encodeURIComponent(fmt(t.chat.similarAlbum, { what: `${album.artistText} – ${album.title}` }))}`}
                  className="btn"
                >
                  {t.chat.findSimilar}
                </Link>
              )}
              {likes > 0 && <span className="font-mono text-xs text-muted">{plural(locale, likes, t.album.likesCount)}</span>}
            </div>
            <ScreenHelp screen="plyta" />
            {/* Odrzuciłeś płytę — pytamy o artystę, bo to zwykle „nie mój
                klimat", a nie „ta jedna płyta wyszła słabo". Pytanie znika samo
                po odpowiedzi albo po przejściu dalej. */}
            {user && pytanieOArtyste && pytanieOArtyste === (mainArtist?.mbid ?? "") && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-rule bg-surface2 px-3 py-2 text-sm">
                <span>{fmt(t.album.dislikeArtistAsk, { name: mainArtist?.name ?? album.artistText })}</span>
                <form action={toggleFavorite}>
                  <input type="hidden" name="mbid" value={mainArtist?.mbid ?? ""} />
                  <input type="hidden" name="kind" value="dislike" />
                  <input type="hidden" name="current" value="" />
                  <input type="hidden" name="name" value={mainArtist?.name ?? album.artistText} />
                  <input type="hidden" name="back" value={`/album/${mbid}`} />
                  <button className="btn btn-warn">{t.album.dislikeArtistYes}</button>
                </form>
                <Link href={`/album/${mbid}`} className="text-xs text-muted underline">{t.album.dislikeArtistNo}</Link>
              </div>
            )}
          </div>
        </header>

        <RatingsBar mbRating={album.mbRating} press={pressRatings} external={externalRatings} links={album.links} />

        {wiki && (
          <section className="mt-6 text-sm text-text2">
            <p>{wiki.extract}</p>
            <a href={wiki.url} target="_blank" rel="noopener" className="text-xs text-muted hover:text-accent2">{fmt(t.common.wikipediaLink, { lang: wiki.lang })}</a>
          </section>
        )}

        {/* KOLEJNOŚĆ TEJ STRONY jest odpowiedzią na pytania w tej kolejności,
            w jakiej się je zadaje: najpierw „co tu jest" (utwory), potem „kto
            to zagrał" (skład tej płyty), a na końcu „jak to się ma do reszty
            historii zespołu" (oś czasu). Wcześniej oś szła pierwsza — czyli
            portal odpowiadał na pytanie trzecie, zanim padło pierwsze. */}
        {album.tracks.length > 0 && (
          <section className="mt-8">
            <h2 className="mb-2 text-2xl">{t.album.tracksHeading}</h2>
            {/* Tempo dochodzi osobnym strumieniem: to pytanie do Deezera, a lista
                utworów ma się pokazać natychmiast, nawet gdy on milczy. */}
            <Suspense fallback={<ListaUtworow album={album} discs={discs} t={t} tempo={null} />}>
              <ListaUtworowZTempem album={album} discs={discs} t={t} />
            </Suspense>
          </section>
        )}

        <section className="mt-8">
          <h2 className="mb-2 text-2xl">{t.album.lineupHeading}</h2>
          {lineupThen.length > 0 && (
            <div className="mb-5">
              <h3 className="label mb-1">{t.album.currentLineupHeading}</h3>
              <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {lineupThen.map((m) => (
                  <li key={m.mbid} className="flex items-baseline gap-2">
                    <Link href={`/artist/${m.mbid}`} className="font-medium hover:text-accent2 hover:underline">{m.name}</Link>
                    {m.roles.length > 0 && <span className="text-muted">{m.roles.join(", ")}</span>}
                    <span className="font-mono text-[10px] text-faint">
                      {m.begin?.slice(0, 4) ?? "?"}–{m.current ? "" : (m.end?.slice(0, 4) ?? "?")}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-faint">{t.album.currentLineupNote}</p>
            </div>
          )}
          {bezDat.length > 0 && (
            <p className="mb-5 text-xs text-faint">
              {t.album.lineupNoDates}{" "}
              {bezDat.map((m, i) => (
                <span key={m.mbid || m.name}>
                  {i > 0 && ", "}
                  {m.mbid ? (
                    <Link href={`/artist/${m.mbid}`} className="hover:text-accent2 hover:underline">{m.name}</Link>
                  ) : (
                    m.name
                  )}
                </span>
              ))}
            </p>
          )}
          {musicians.length ? (
            <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
              {musicians.map((c) => (
                <li key={c.mbid} className="flex items-baseline gap-2 text-sm">
                  <Link href={`/artist/${c.mbid}`} className="font-medium hover:text-accent2 hover:underline">{c.name}</Link>
                  <span className="text-muted">{c.roles.filter(isMusicianRole).join(", ")}</span>
                  {!c.onAllTracks && c.trackCount > 0 && <span className="font-mono text-[10px] text-faint">{c.trackCount}/{album.tracks.length} {t.album.trackCountSuffix}</span>}
                </li>
              ))}
            </ul>
          ) : wikiCredits?.length ? (
            <div>
              <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {wikiCredits.filter((line) => !wSkladzie.has(line.name.toLowerCase())).map((line, i) => {
                  const personMbid = findPerson(line.name);
                  return (
                    <li key={i} className="flex items-baseline gap-2">
                      {personMbid ? (
                        <Link href={`/artist/${personMbid}`} className="font-medium hover:text-accent2 hover:underline">{line.name}</Link>
                      ) : (
                        // Nie znamy MBID — ale nazwisko i tak ma prowadzić dalej,
                        // więc kierujemy do wyszukiwarki portalu.
                        <Link href={`/go/mb?typ=artist&nazwa=${encodeURIComponent(line.name)}`} className="font-medium text-text2 decoration-dotted hover:text-accent2 hover:underline" title={t.album.searchInPortalTitle}>{line.name}</Link>
                      )}
                      {line.roles && <span className="text-muted">{line.roles}</span>}
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2 text-xs text-faint">
                {t.album.wikiCreditsPrefix} <a href={wiki?.url} target="_blank" rel="noopener" className="underline hover:text-accent2">Wikipedia</a>{t.album.wikiCreditsSuffix}
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted">
              {t.album.noLineupPrefix} {mainArtist && <Link href={`/artist/${mainArtist.mbid}`} className="underline">{mainArtist.name}</Link>} {t.album.noLineupMembers} {album.links.metalArchives && <a href={album.links.metalArchives} className="underline" target="_blank" rel="noopener">Metal-Archives</a>}{album.links.allmusic && <a href={album.links.allmusic} className="underline" target="_blank" rel="noopener">AllMusic</a>}.
            </p>
          )}

          {staff.length > 0 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-muted hover:text-accent2">{fmt(t.album.staffSummary, { n: formatNumber(staff.length, locale) })}</summary>
              <ul className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                {staff.map((c) => (
                  <li key={c.mbid} className="flex items-baseline gap-2">
                    <Link href={`/artist/${c.mbid}`} className="hover:text-accent2 hover:underline">{c.name}</Link>
                    <span className="text-muted">{c.roles.join(", ")}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>


        {/* Oś czasu składu zespołu — tu, przy płycie, bo pytanie „kto to
            nagrywał" pada właśnie na tej stronie. Dane już mamy (skład zespołu
            i dyskografia lecą w tym samym Promise.all), więc nic nie kosztuje;
            pionowe kreski to płyty, więc widać, gdzie w historii zespołu
            siedzi ta, na którą patrzysz. */}
        {band && band.members.length > 0 && (
          <section className="mt-8">
            <h2 className="mb-2 text-2xl">{t.album.lineupChartHeading}</h2>
            <LineupTimeline
              /* Także muzycy sesyjni: MusicBrainz trzyma ich jako „supporting
                 musician", nie członkostwo, i odsiewaliśmy ich przed wykresem.
                 Przy Terrorizerze znikał przez to Sam Molina, który śpiewa
                 i gra na basie na tej właśnie płycie. Wykres umie ich pokazać
                 cieńszym paskiem i podpisem „sesyjnie" — i to jest uczciwsze
                 niż wymazanie ich z historii zespołu. */
              members={band.members}
              albums={more}
              locale={locale}
              t={t.artist.timeline}
              biezacaPlyta={mbid}
            />
          </section>
        )}

        {/* Teledyski z tej płyty. Osobnym strumieniem, bo to jedno dodatkowe
            pytanie do MusicBrainz, a strona ma się pokazać bez czekania. */}
        <Suspense fallback={null}>
          <TeledyskiPlyty rgMbid={mbid} artysta={album.artistText} tracks={album.tracks} t={t} />
        </Suspense>

        <YoutubeVideos query={`${album.artistText} ${album.title}`} />

        {others.length > 0 && mainArtist && (
          <section className="mt-8">
            <h2 className="mb-2 text-2xl">{t.album.morePrefix} <Link href={`/artist/${mainArtist.mbid}`} className="hover:text-accent2">{mainArtist.name}</Link></h2>
            <div className="grid gap-2 sm:grid-cols-2">
              {others.map((a) => <AlbumCard key={a.mbid} album={a} rating={otherRatings.get(a.mbid)} />)}
            </div>
          </section>
        )}
      </div>

      <aside className="flex flex-col gap-4">
        <RatingPanel type="ALBUM" mbid={mbid} summary={summary} loggedIn={!!user} label={`${album.artistText} – ${album.title}`} />
        <div className="card p-4">
          <ReviewLinks links={album.links} ratings={externalRatings} />
        </div>
        <Comments type="ALBUM" mbid={mbid} tree={tree} userId={user?.id ?? null} />
        <p className="text-xs text-faint">
          <a href={`https://musicbrainz.org/release-group/${mbid}`} target="_blank" rel="noopener" className="hover:text-accent2">MusicBrainz</a> · {t.album.mbLinkFooterSuffix}
        </p>
      </aside>
    </div>
    </>
  );
}

/**
 * Teledyski przypisane do tej płyty.
 *
 * Dwa źródła zlewamy w jedno: odnośniki wiszące przy ścieżkach (przychodzą
 * z tym samym zapytaniem, co lista utworów — za darmo) i nagrania oznaczone
 * w MusicBrainz jako wideo. Klucz to tytuł, bo to ten sam kawałek widziany
 * z dwóch stron.
 */
async function TeledyskiPlyty({
  rgMbid,
  artysta,
  tracks,
  t,
}: {
  rgMbid: string;
  artysta: string;
  tracks: { title: string; recordingMbid: string; youtube?: string | null }[];
  t: Dict;
}) {
  const { teledyskiPlyty } = await import("@/lib/teledyski");
  const zMb = await teledyskiPlyty(rgMbid).catch(() => []);
  const wg = new Map<string, { mbid: string; title: string; rok: string | null; url: string | null }>();
  for (const v of zMb) wg.set(v.title.toLowerCase(), v);
  for (const tr of tracks) {
    if (!tr.youtube) continue;
    const k = tr.title.toLowerCase();
    const jest = wg.get(k);
    if (jest) wg.set(k, { ...jest, url: jest.url ?? tr.youtube });
    else wg.set(k, { mbid: tr.recordingMbid, title: tr.title, rok: null, url: tr.youtube });
  }
  const items = [...wg.values()];
  if (!items.length) return null;
  return <Teledyski items={items} artysta={artysta} t={{ title: t.common.videosTitle, search: t.common.videosSearch }} />;
}

/**
 * Lista utworów — z tempem albo bez.
 *
 * Rozdzielona na dwa komponenty świadomie: ten rysuje, a ten niżej pyta.
 * Dzięki temu strona pokazuje utwory od razu, a kolumna z BPM dokleja się,
 * gdy Deezer odpowie — i nie ma jej wcale, gdy nie odpowiada.
 */
function ListaUtworow({
  album,
  discs,
  t,
  tempo,
}: {
  album: { tracks: { title: string; recordingMbid: string; position: number; number: string; disc: number; lengthMs: number | null }[] };
  discs: number[];
  t: Dict;
  tempo: Map<string, number> | null;
}) {
  return (
    <>
      {discs.map((d) => (
        <ol key={d} className="mb-3 text-sm">
          {discs.length > 1 && <div className="label my-1">{fmt(t.album.discLabel, { n: d })}</div>}
          {album.tracks.filter((tr) => tr.disc === d).map((tr) => {
            const bpm = tempo?.get(tr.title.trim().toLowerCase());
            return (
              <li key={tr.recordingMbid + tr.position} className="flex gap-3 border-b border-rule/60 py-1">
                <span className="w-6 text-right font-mono text-xs text-faint">{tr.number}</span>
                <span className="flex-1">{tr.title}</span>
                {/* „ok.", bo to pomiar automatu, nie metronom z sesji. */}
                {bpm ? (
                  <span className="font-mono text-xs text-accent2" title={t.album.bpmNote}>
                    {fmt(t.album.bpmValue, { n: bpm })}
                  </span>
                ) : (
                  tempo && <span className="font-mono text-xs text-faint">–</span>
                )}
                <span className="font-mono text-xs text-muted">{fmtLength(tr.lengthMs)}</span>
              </li>
            );
          })}
        </ol>
      ))}
    </>
  );
}

async function ListaUtworowZTempem({
  album,
  discs,
  t,
}: {
  album: { artistText: string; title: string; tracks: { title: string; recordingMbid: string; position: number; number: string; disc: number; lengthMs: number | null }[] };
  discs: number[];
  t: Dict;
}) {
  const { bpmPlyty } = await import("@/lib/bpm");
  const dane = await bpmPlyty(album.artistText, album.title).catch(() => null);
  const tempo = dane?.utwory.length
    ? new Map(dane.utwory.filter((u) => u.bpm).map((u) => [u.tytul.trim().toLowerCase(), u.bpm!]))
    : null;
  return (
    <>
      {dane?.mediana && (
        <p className="mb-2 font-mono text-xs text-muted">
          {fmt(t.album.bpmMedian, { n: dane.mediana })}{" "}
          <span className="text-faint">{fmt(t.album.bpmCoverage, { znane: dane.znane, all: dane.utwory.length })}</span>
        </p>
      )}
      <ListaUtworow album={album} discs={discs} t={tempo ? t : t} tempo={tempo} />
    </>
  );
}

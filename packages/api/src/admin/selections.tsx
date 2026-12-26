import { Hono, type Context } from "hono";
import type { Child } from "hono/jsx";
import { eq } from "drizzle-orm";
import { db, schema } from "@rozhlas/core";
import { countParts, countShows, ownPartTitle, splitTitle } from "../../../web/src/scripts/format.ts";
import {
  adminListSelections,
  adminGetSelection,
  adminGetSelectionItems,
  adminCreateSelection,
  adminUpdateSelection,
  adminDeleteSelection,
  adminReorderSelection,
  adminAddItem,
  adminRemoveItem,
  adminReorderItem,
  adminSearchShows,
  adminGetShow,
  adminShowParts,
  adminSetSelectionThumbnail,
  type SelectionRow,
} from "../queries.ts";
import { day, dots } from "./format.ts";
import { back, Control, Cover, DeleteForm, direction, Empty, Icon, Move, page, PageHead, SearchField, showUrl, SITE_URL, State, TakeButton, Taken } from "./layout.tsx";
import { applyThumbnail, ThumbnailField, thumbnailUrl, type Thumbnail } from "./thumbnail.tsx";

// Admin CRUD for editorial selections ("Výběry"), at /admin/selections: a title, a description, a
// picture and an ordered list of shows (whole, or one díl of them). A new one isn't on the web until
// it's put there, so that it can be composed in peace. Mutations are POST → redirect.

const ROOT = "/admin/selections";

type Items = Awaited<ReturnType<typeof adminGetSelectionItems>>;

/** What can be done with the selection as a whole: put it on the web, or see it there. */
function Publish({ sel, count, preview = true }: { sel: SelectionRow; count: number; preview?: boolean }) {
  const action = `${ROOT}/${sel.id}/publish`;
  return (
    <div id="publish" class="page-head__actions" data-live>
      {sel.published ? (
        <>
          <a id="on-web" class="btn" href={`${SITE_URL}/vyber/${sel.slug}`} target="_blank" rel="noopener">
            Výběr na webu
            <Icon name="external" cls="icon--s" />
          </a>
          <form method="post" action={action} data-swap>
            <button class="btn btn--quiet">Skrýt z webu</button>
          </form>
        </>
      ) : count ? (
        <>
          <form method="post" action={action} data-swap>
            <input type="hidden" name="published" value="1" />
            <button id="on-web" class="btn btn--strong">Zobrazit na webu</button>
          </form>
          {preview ? (
            <a class="btn" href={`${ROOT}/${sel.id}/preview`}>
              Náhled
            </a>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** "3. díl: Prstýnek", or just "3. díl" when its title only repeats the show's. */
function partLabel(showTitle: string, idx: number, partTitle: string | null): string {
  const own = ownPartTitle(showTitle, partTitle);
  return own ? `${idx}. díl: ${own}` : `${idx}. díl`;
}

// ---- pages ----

function DeleteSelection({ sel, count, iconOnly }: { sel: SelectionRow; count: number; iconOnly?: boolean }) {
  return (
    <DeleteForm
      action={`${ROOT}/${sel.id}/delete`}
      label="Smazat výběr"
      question={`Smazat výběr „${sel.title}“?`}
      consequence={count ? `Zmizí celý seznam (${countShows(count)}) i s pořadím. Samotné pořady na webu zůstanou.` : "Výběr je prázdný, o nic jiného nepřijdete."}
      iconOnly={iconOnly}
    />
  );
}

function ListPage({ rows }: { rows: Awaited<ReturnType<typeof adminListSelections>> }) {
  return (
    <>
      <PageHead title="Výběry" lead="Sestavené seznamy pořadů. V tomhle pořadí jsou na hlavní stránce webu, pod doporučeními.">
        {rows.length ? (
          <a class="btn btn--l btn--strong" href={`${ROOT}/new`}>
            <Icon name="plus" cls="icon--s" />
            Nový výběr
          </a>
        ) : null}
      </PageHead>
      <div id="list" data-live>
        {rows.length ? (
          <ul class="rows">
            {rows.map((s, i) => (
              <li class="row" id={`sel-${s.id}`}>
                <Cover url={s.artworkUrl} />
                <div class="row__text">
                  <a class="row__link" href={`${ROOT}/${s.id}`}>
                    {s.title}
                  </a>
                  <p class="row__meta">{dots([countShows(s.itemCount), `/vyber/${s.slug}`])}</p>
                </div>
                <div class="row__end">
                  <State published={s.published} problem={s.published && !s.itemCount ? "Bez pořadů" : null} />
                  <Move action={`${ROOT}/${s.id}/reorder`} id={`sel-${s.id}`} what={s.title} first={i === 0} last={i === rows.length - 1} />
                  <DeleteSelection sel={s} count={s.itemCount} iconOnly />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="Zatím žádné výběry" text="Výběr je seznam pořadů, které k sobě patří, třeba na dlouhý večer." action={{ href: `${ROOT}/new`, label: "Založit výběr" }} />
        )}
      </div>
    </>
  );
}

/** Name, description and picture: the same for a new selection and an existing one. */
function Details({ sel }: { sel?: SelectionRow }) {
  return (
    <form class="form" method="post" action={sel ? `${ROOT}/${sel.id}` : ROOT} enctype="multipart/form-data">
      <Control label="Název" id="title">
        <input class="input" type="text" id="title" name="title" value={sel?.title ?? ""} required maxlength={120} autocomplete="off" />
      </Control>
      <Control label="Popis" id="description" hint="Nepovinný, na webu je pod názvem.">
        <textarea class="input" id="description" name="description" rows={3} aria-describedby="description-hint">
          {sel?.description ?? ""}
        </textarea>
      </Control>
      <ThumbnailField current={sel} shown={sel ? thumbnailUrl(sel) : null} automatic="Nepovinný, na webu je na stránce výběru vedle názvu." />
      <div class="form__end">
        <button class="btn btn--l btn--strong">{sel ? "Uložit" : "Založit výběr"}</button>
      </div>
    </form>
  );
}

function NewPage() {
  return (
    <div class="narrow">
      <PageHead title="Nový výběr" to={{ href: ROOT, label: "Výběry" }} lead="Pořady do něj přidáte, až bude založený." />
      <Details />
    </div>
  );
}

interface Picker {
  q?: string;
  /** Found shows, when something was searched for. */
  results?: Awaited<ReturnType<typeof adminSearchShows>>;
  /** The show whose díl is being picked. */
  show?: NonNullable<Awaited<ReturnType<typeof adminGetShow>>>;
  parts?: Awaited<ReturnType<typeof adminShowParts>>;
}

function EditPage({ sel, items, picker }: { sel: SelectionRow; items: Items; picker: Picker }) {
  return (
    <>
      <PageHead
        title={sel.title}
        to={{ href: ROOT, label: "Výběry" }}
        lead={
          <span id="state" class="page-head__state" data-live>
            <State published={sel.published} problem={sel.published && !items.length ? "Bez pořadů" : null} />
            {dots([countShows(items.length), `/vyber/${sel.slug}`])}
          </span>
        }
      >
        <Publish sel={sel} count={items.length} />
      </PageHead>
      <div class="editor">
        <div class="editor__main">
          <section id="items" data-live aria-label="Pořady ve výběru">
            <h2>Pořady</h2>
            {items.length ? (
              <ol class="rows">
                {items.map((it, i) => {
                  const t = splitTitle(it.title);
                  return (
                    <li class="row" id={`item-${it.id}`} style={`view-transition-name:item-${it.id}`}>
                      <Cover url={it.artworkUrl} />
                      <div class="row__text">
                        <a class="row__link" href={showUrl(it.slug)} title={it.title} target="_blank" rel="noopener">
                          {t.name}
                        </a>
                        <p class="row__meta">{dots([it.partIdx == null ? "celý pořad" : partLabel(it.title, it.partIdx, it.partTitle), t.by, it.showName])}</p>
                      </div>
                      <div class="row__end">
                        <Move action={`${ROOT}/items/${it.id}/reorder`} id={`item-${it.id}`} what={t.name} first={i === 0} last={i === items.length - 1} />
                        <form method="post" action={`${ROOT}/items/${it.id}/remove`} data-swap>
                          <button class="icon-btn" title="Odebrat z výběru" aria-label={`Odebrat z výběru: ${t.name}`}>
                            <Icon name="close" />
                          </button>
                        </form>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p class="muted">
                {sel.published ? "Výběr je prázdný, a tak se na webu neukazuje. Najděte pořad níže." : "Výběr je zatím prázdný. Najděte první pořad níže, potom půjde výběr zobrazit na webu."}
              </p>
            )}
          </section>
          <section id="add" aria-label="Přidat pořad">
            <h2>Přidat pořad</h2>
            <SearchField id="search" action={`${ROOT}/${sel.id}#add`} q={picker.q} label="Název, autor nebo téma" />
            <div id="results" data-live>
              <PickerResults sel={sel} items={items} picker={picker} />
            </div>
          </section>
        </div>
        <div class="editor__side">
          <h2 class="vh">Údaje o výběru</h2>
          <Details sel={sel} />
          <div class="apart">
            <DeleteSelection sel={sel} count={items.length} />
          </div>
        </div>
      </div>
    </>
  );
}

function PickerResults({ sel, items, picker: { q, results, show, parts } }: { sel: SelectionRow; items: Items; picker: Picker }) {
  const here = (query: Record<string, string>) => `${ROOT}/${sel.id}?${new URLSearchParams({ ...(q ? { q } : {}), ...query })}#add`;
  const add = `${ROOT}/${sel.id}/items`;
  if (show && parts) {
    const t = splitTitle(show.title);
    return (
      <form class="form" method="post" action={add} data-swap>
        <input type="hidden" name="showId" value={String(show.id)} />
        <div class="row">
          <Cover url={show.artworkUrl} />
          <div class="row__text">
            <strong title={show.title}>{t.name}</strong>
            <p class="row__meta">{dots([t.by, show.showName])}</p>
          </div>
        </div>
        <Control label="Co přidat" id="partId">
          <select class="input" id="partId" name="partId">
            <option value="">Celý pořad</option>
            {parts.map((p) => (
              <option value={String(p.id)}>{partLabel(show.title, p.idx, p.title)}</option>
            ))}
          </select>
        </Control>
        <div class="form__end">
          <button class="btn btn--strong">Přidat do výběru</button>
          <a class="btn btn--quiet" href={here({})} data-swap>
            Zpět na výsledky
          </a>
        </div>
      </form>
    );
  }
  if (!results) return null;
  if (!results.length) return <p class="muted">Nic takového v archivu není. Zkuste jen část názvu nebo příjmení autora.</p>;
  const whole = new Set(items.filter((it) => it.partId == null).map((it) => it.showId));
  return (
    <ul class="rows rows--found">
      {results.map((r) => {
        const t = splitTitle(r.title);
        return (
          <li class="row">
            <Cover url={r.artworkUrl} />
            <div class="row__text">
              <strong title={r.title}>{t.name}</strong>
              <p class="row__meta">{dots([t.by, r.showName, r.publishedAt && day(r.publishedAt), r.partCount > 1 && countParts(r.partCount)])}</p>
              {r.partCount > 1 ? (
                <a class="row__more" href={here({ showId: String(r.id) })} data-swap aria-label={`Přidat jen jeden díl: ${t.name}`}>
                  Přidat jen jeden díl
                </a>
              ) : null}
            </div>
            <div class="row__end">
              {whole.has(r.id) ? (
                <Taken id={`take-${r.id}`} label="Přidáno" />
              ) : (
                <form method="post" action={add} data-swap>
                  <input type="hidden" name="showId" value={String(r.id)} />
                  <TakeButton id={`take-${r.id}`} label="Přidat" what={t.name} />
                </form>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** The selection as the public site will show it. */
function PreviewPage({ sel, items }: { sel: SelectionRow; items: Items }) {
  return (
    <>
      <PageHead title={sel.title} lead={sel.description} to={{ href: `${ROOT}/${sel.id}`, label: "Zpět na úpravy" }}>
        <Publish sel={sel} count={items.length} preview={false} />
      </PageHead>
      {items.length ? (
        <div class="show-grid">
          {items.map((it) => {
            const t = splitTitle(it.title);
            return (
              <article class="show-card">
                <div class="show-card__art">
                  <Cover url={it.artworkUrl} />
                </div>
                <div class="show-card__text">
                  <h3 class="show-card__title">
                    <a class="show-card__link" href={showUrl(it.slug)} target="_blank" rel="noopener">
                      <span role="none" title={it.title}>{t.name}</span>
                    </a>
                  </h3>
                  <p class="show-card__meta">{dots([it.partIdx != null && `${it.partIdx}. díl`, t.by, it.showName])}</p>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <p class="muted">Výběr je zatím prázdný.</p>
      )}
    </>
  );
}

// ---- routes ----

function parseSel(body: Record<string, unknown>) {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" && body.description.trim() ? body.description.trim() : null;
  return { title, description };
}

const saveThumbnail = (id: number, body: Record<string, unknown>, current: Thumbnail) =>
  applyThumbnail(`sel-${id}`, body, current, (t) => adminSetSelectionThumbnail(id, { cid: t.thumbnailCid, url: t.thumbnailUrl }));

export const adminSelections = new Hono();

const show = (c: Context, title: string, body: Child) => page(c, { title, section: "selections" }, body);

adminSelections.get("/", async (c) => show(c, "Výběry", <ListPage rows={await adminListSelections()} />));

adminSelections.get("/new", (c) => show(c, "Nový výběr", <NewPage />));

adminSelections.post("/", async (c) => {
  const body = await c.req.parseBody();
  const data = parseSel(body);
  if (!data.title) return back(c, `${ROOT}/new`);
  const id = await adminCreateSelection(data);
  const error = await saveThumbnail(id, body, { thumbnailUrl: null, thumbnailCid: null });
  return back(c, `${ROOT}/${id}`, error ? { error } : { flash: "Výběr je založený" });
});

adminSelections.get("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const sel = await adminGetSelection(id);
  if (!sel) return back(c, ROOT);
  const items = await adminGetSelectionItems(id);
  const q = c.req.query("q")?.trim();
  const picked = c.req.query("showId") ? await adminGetShow(Number(c.req.query("showId"))) : null;
  const picker: Picker = picked ? { q, show: picked, parts: await adminShowParts(picked.id) } : { q, results: q ? await adminSearchShows(q) : undefined };
  return show(c, sel.title, <EditPage sel={sel} items={items} picker={picker} />);
});

adminSelections.get("/:id/preview", async (c) => {
  const sel = await adminGetSelection(Number(c.req.param("id")));
  if (!sel) return back(c, ROOT);
  return show(c, `Náhled: ${sel.title}`, <PreviewPage sel={sel} items={await adminGetSelectionItems(sel.id)} />);
});

adminSelections.post("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const body = await c.req.parseBody();
  const data = parseSel(body);
  const sel = await adminGetSelection(id);
  if (!sel) return back(c, ROOT);
  if (!data.title) return back(c, `${ROOT}/${id}`, { error: "Výběr musí mít název. Nic se neuložilo." });
  await adminUpdateSelection(id, data);
  const error = await saveThumbnail(id, body, sel);
  return back(c, `${ROOT}/${id}`, error ? { error } : { flash: "Uloženo" });
});

adminSelections.post("/:id/publish", async (c) => {
  const id = Number(c.req.param("id"));
  const published = (await c.req.parseBody()).published === "1";
  if (published && !(await adminGetSelectionItems(id)).length) return back(c, `${ROOT}/${id}`, { error: "Výběr zatím nemá žádné pořady." });
  await adminUpdateSelection(id, { published });
  return back(c, `${ROOT}/${id}`, { flash: published ? "Výběr je teď na hlavní stránce webu" : "Výběr už na webu není" });
});

adminSelections.post("/:id/delete", async (c) => {
  await adminDeleteSelection(Number(c.req.param("id")));
  return back(c, ROOT, { flash: "Výběr je smazaný" });
});

adminSelections.post("/:id/reorder", async (c) => {
  const id = Number(c.req.param("id"));
  await adminReorderSelection(id, await direction(c));
  return back(c, `${ROOT}#sel-${id}`);
});

adminSelections.post("/:id/items", async (c) => {
  const id = Number(c.req.param("id"));
  const body = await c.req.parseBody();
  const showId = Number(body.showId);
  const partId = body.partId && String(body.partId).trim() ? Number(body.partId) : null;
  const add = `${ROOT}/${id}#add`;
  if (!Number.isFinite(showId)) return back(c, add);
  try {
    if (await adminAddItem(id, showId, partId)) return back(c, add, { flash: (await adminGetSelection(id))?.published ? "Přidáno do výběru" : "Přidáno. Na webu výběr zatím není." });
    return back(c, add, { error: partId == null ? "Tento pořad už ve výběru je." : "Tento díl už ve výběru je." });
  } catch {
    return back(c, add, { error: "Pořad se nepodařilo přidat." }); // e.g. a show or díl that is gone
  }
});

/** Which selection an item is in, for the way back. */
async function selectionOf(itemId: number): Promise<number | null> {
  const [r] = await db
    .select({ sid: schema.selectionItems.selectionId })
    .from(schema.selectionItems)
    .where(eq(schema.selectionItems.id, itemId))
    .limit(1);
  return r?.sid ?? null;
}

adminSelections.post("/items/:itemId/remove", async (c) => {
  const itemId = Number(c.req.param("itemId"));
  const selId = await selectionOf(itemId); // before it's gone
  await adminRemoveItem(itemId);
  return back(c, selId ? `${ROOT}/${selId}#items` : ROOT, { flash: "Odebráno z výběru" });
});

adminSelections.post("/items/:itemId/reorder", async (c) => {
  const itemId = Number(c.req.param("itemId"));
  const selId = await selectionOf(itemId);
  await adminReorderItem(itemId, await direction(c));
  return back(c, selId ? `${ROOT}/${selId}#item-${itemId}` : ROOT);
});

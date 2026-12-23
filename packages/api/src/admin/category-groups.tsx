import { Hono, type Context } from "hono";
import type { Child } from "hono/jsx";
import { countOf, countShows, formatCount } from "../../../web/src/scripts/format.ts";
import {
  adminListCategoryGroups,
  adminGetCategoryGroup,
  adminGetGroupProgrammes,
  adminCreateCategoryGroup,
  adminUpdateCategoryGroup,
  adminDeleteCategoryGroup,
  adminReorderCategoryGroup,
  adminSetGroupProgrammes,
  adminSetCategoryGroupThumbnail,
  listProgrammes,
  type CategoryGroupRow,
} from "../queries.ts";
import { dots } from "./format.ts";
import { back, Control, Cover, DeleteForm, Empty, Icon, Move, page, PageHead, SITE_URL, State } from "./layout.tsx";
import { applyThumbnail, ThumbnailField, thumbnailUrl } from "./thumbnail.tsx";

// Admin CRUD for category groups (the "Kategorie" tiles on the public site), at
// /admin/category-groups. A group = name/description/picture + a checkbox set of programmes
// (shows.show_name). Mutations are POST → redirect.

const ROOT = "/admin/category-groups";

const countProgrammes = (n: number) => countOf(n, "rubrika", "rubriky", "rubrik");

// ---- pages ----

function DeleteGroup({ grp, iconOnly }: { grp: CategoryGroupRow; iconOnly?: boolean }) {
  return (
    <DeleteForm
      action={`${ROOT}/${grp.id}/delete`}
      label="Smazat kategorii"
      question={`Smazat kategorii „${grp.title}“?`}
      consequence="Zmizí dlaždice na webu i výběr rubrik. Pořady v nich zůstanou."
      iconOnly={iconOnly}
    />
  );
}

function ListPage({ rows }: { rows: Awaited<ReturnType<typeof adminListCategoryGroups>> }) {
  return (
    <>
      <PageHead title="Kategorie" lead="Dlaždice na webu, každá spojuje několik rubrik. Na webu jsou v tomhle pořadí.">
        {rows.length ? (
          <a class="btn btn--l btn--strong" href={`${ROOT}/new`}>
            <Icon name="plus" cls="icon--s" />
            Nová kategorie
          </a>
        ) : null}
      </PageHead>
      <div id="list" data-live>
        {rows.length ? (
          <ul class="rows">
            {rows.map((g, i) => (
              <li class="row" id={`grp-${g.id}`}>
                <Cover url={g.artworkUrl} />
                <div class="row__text">
                  <a class="row__link" href={`${ROOT}/${g.id}`}>
                    {g.title}
                  </a>
                  <p class="row__meta">{dots([countShows(g.showCount), countProgrammes(g.programmeCount), `/kategorie/${g.slug}`])}</p>
                </div>
                <div class="row__end">
                  <State published={g.published} problem={g.published && !g.showCount ? "Bez pořadů" : null} />
                  <Move action={`${ROOT}/${g.id}/reorder`} id={`grp-${g.id}`} what={g.title} first={i === 0} last={i === rows.length - 1} />
                  <DeleteGroup grp={g} iconOnly />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="Zatím žádné kategorie" text="Kategorie spojí několik rubrik do jedné dlaždice, třeba všechny pohádky." action={{ href: `${ROOT}/new`, label: "Založit kategorii" }} />
        )}
      </div>
    </>
  );
}

type Programmes = Awaited<ReturnType<typeof listProgrammes>>;

function EditPage({ grp, programmes, selected }: { grp: CategoryGroupRow; programmes: Programmes; selected: Set<string> }) {
  const named = programmes.flatMap((p) => (p.programme ? [{ name: p.programme, count: p.count }] : []));
  // The picked ones first, both parts by size.
  const ordered = [...named.filter((p) => selected.has(p.name)), ...named.filter((p) => !selected.has(p.name))];
  const shows = named.reduce((n, p) => n + (selected.has(p.name) ? p.count : 0), 0);
  const canPublish = selected.size > 0 || grp.published;
  return (
    <>
      <PageHead
        title={grp.title}
        to={{ href: ROOT, label: "Kategorie" }}
        lead={
          <span class="page-head__state">
            <State published={grp.published} problem={grp.published && !shows ? "Bez pořadů" : null} />
            {`/kategorie/${grp.slug}`}
          </span>
        }
      >
        {grp.published && shows ? (
          <a class="btn" href={`${SITE_URL}/kategorie/${grp.slug}`} target="_blank" rel="noopener">
            Kategorie na webu
            <Icon name="external" cls="icon--s" />
          </a>
        ) : null}
      </PageHead>
      <form method="post" action={`${ROOT}/${grp.id}`} enctype="multipart/form-data">
        <div class="editor">
          <div class="editor__side form">
            <Control label="Název" id="title">
              <input class="input" type="text" id="title" name="title" value={grp.title} required maxlength={120} autocomplete="off" />
            </Control>
            <Control label="Popis" id="description" hint="Nepovinný, na webu je pod názvem.">
              <textarea class="input" id="description" name="description" rows={3} aria-describedby="description-hint">
                {grp.description ?? ""}
              </textarea>
            </Control>
            <ThumbnailField current={grp} shown={thumbnailUrl(grp)} automatic="Bez obrázku je na dlaždici jen stupnice z loga." />
            <div>
              <label class="check">
                <input type="checkbox" id="published" name="published" value="1" checked={grp.published} disabled={!canPublish} />
                Zobrazit na webu
              </label>
              {canPublish ? null : (
                <p class="hint" id="published-hint">
                  Půjde to, až vyberete aspoň jednu rubriku.
                </p>
              )}
            </div>
          </div>
          <fieldset class="editor__main picks" id="picks">
            <legend>Rubriky</legend>
            <p class="picks__sum" id="picks-sum" role="status">
              {dots([`Vybráno ${countProgrammes(selected.size)}`, countShows(shows)])}
            </p>
            <label class="field field--s picks__filter" hidden>
              <Icon name="search" cls="icon--s" />
              <input type="search" id="picks-filter" placeholder="Filtrovat rubriky" aria-label="Filtrovat rubriky" autocomplete="off" />
            </label>
            <ul class="picks__list">
              {ordered.map((p) => (
                <li>
                  <label class="check">
                    <input type="checkbox" name="programme" value={p.name} checked={selected.has(p.name)} data-shows={String(p.count)} />
                    <span>{p.name}</span>
                    <span class="muted">{formatCount(p.count)}</span>
                  </label>
                </li>
              ))}
            </ul>
            <p class="muted" id="picks-none" hidden>
              Taková rubrika v archivu není.
            </p>
          </fieldset>
        </div>
        <div class="save-bar">
          <button class="btn btn--l btn--strong">Uložit</button>
        </div>
      </form>
      <div class="apart">
        <DeleteGroup grp={grp} />
      </div>
    </>
  );
}

function NewPage() {
  return (
    <div class="narrow">
      <PageHead title="Nová kategorie" to={{ href: ROOT, label: "Kategorie" }} lead="Rubriky a obrázek k ní přidáte, až bude založená." />
      <form class="form" method="post" action={ROOT}>
        <Control label="Název" id="title">
          <input class="input" type="text" id="title" name="title" required maxlength={120} autocomplete="off" />
        </Control>
        <div class="form__end">
          <button class="btn btn--l btn--strong">Založit kategorii</button>
        </div>
      </form>
    </div>
  );
}

// ---- routes ----

function checkedProgrammes(body: Record<string, unknown>): string[] {
  const v = body.programme;
  const arr = v == null ? [] : Array.isArray(v) ? v : [v];
  return arr.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export const adminCategoryGroups = new Hono();

const show = (c: Context, title: string, body: Child) => page(c, { title, section: "categories" }, body);

adminCategoryGroups.get("/", async (c) => show(c, "Kategorie", <ListPage rows={await adminListCategoryGroups()} />));

adminCategoryGroups.get("/new", (c) => show(c, "Nová kategorie", <NewPage />));

adminCategoryGroups.post("/", async (c) => {
  const title = text((await c.req.parseBody()).title);
  if (!title) return back(c, `${ROOT}/new`);
  const id = await adminCreateCategoryGroup({ title, description: null, thumbnailUrl: null, published: false });
  return back(c, `${ROOT}/${id}`, { flash: "Kategorie je založená" });
});

adminCategoryGroups.get("/:id", async (c) => {
  const grp = await adminGetCategoryGroup(Number(c.req.param("id")));
  if (!grp) return back(c, ROOT);
  const selected = new Set(await adminGetGroupProgrammes(grp.id));
  return show(c, grp.title, <EditPage grp={grp} programmes={await listProgrammes()} selected={selected} />);
});

adminCategoryGroups.post("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const grp = await adminGetCategoryGroup(id);
  if (!grp) return back(c, ROOT);
  const body = await c.req.parseBody({ all: true });
  const title = text(body.title);
  if (!title) return back(c, `${ROOT}/${id}`, { error: "Kategorie musí mít název. Nic se neuložilo." });
  const programmes = checkedProgrammes(body);
  await adminSetGroupProgrammes(id, programmes);
  const wanted = body.published === "1" || body.published === "on";
  const tooSoon = wanted && !programmes.length;
  await adminUpdateCategoryGroup(id, { title, description: text(body.description) || null, thumbnailUrl: grp.thumbnailUrl, published: wanted && !tooSoon });
  const error =
    (await applyThumbnail(`cg-${id}`, body, grp, (t) => adminSetCategoryGroupThumbnail(id, t))) ??
    (tooSoon ? "Kategorie zatím nejde zveřejnit, nemá žádné rubriky. Ostatní změny jsou uložené." : undefined);
  return back(c, `${ROOT}/${id}`, error ? { error } : { flash: "Uloženo" });
});

adminCategoryGroups.post("/:id/delete", async (c) => {
  await adminDeleteCategoryGroup(Number(c.req.param("id")));
  return back(c, ROOT, { flash: "Kategorie je smazaná" });
});

adminCategoryGroups.post("/:id/reorder", async (c) => {
  const id = Number(c.req.param("id"));
  await adminReorderCategoryGroup(id, (await c.req.parseBody()).dir === "1" ? 1 : -1);
  return back(c, `${ROOT}#grp-${id}`);
});

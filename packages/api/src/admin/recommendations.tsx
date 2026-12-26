import { Hono, type Context } from "hono";
import type { Child } from "hono/jsx";
import { splitTitle } from "../../../web/src/scripts/format.ts";
import {
  adminListRecommendations,
  adminGetRecommendation,
  adminCreateRecommendation,
  adminUpdateRecommendation,
  adminDeleteRecommendation,
  adminReorderRecommendation,
  adminSearchShows,
  type AdminShow,
  type RecommendationAdminRow,
} from "../queries.ts";
import { day, dots, shortDay } from "./format.ts";
import { back, Control, Cover, DeleteForm, direction, Empty, Icon, Move, page, PageHead, SearchField, showUrl, State, TakeButton, Taken } from "./layout.tsx";

// Admin CRUD for editorial recommendations ("Co k poslechu"), at /admin/recommendations. A
// recommendation = an existing show + an optional "why listen" note; created by picking a show,
// then the note/publish are edited. The list is in the order the site shows them in; a new one goes
// first. Mutations are POST → redirect.

const ROOT = "/admin/recommendations";

// ---- pages ----

function DeleteRecommendation({ rec, iconOnly }: { rec: RecommendationAdminRow; iconOnly?: boolean }) {
  return (
    <DeleteForm
      action={`${ROOT}/${rec.id}/delete`}
      label="Smazat doporučení"
      question={`Smazat doporučení „${splitTitle(rec.title).name}“?`}
      consequence="Zmizí ze sekce Co k poslechu i s poznámkou. Samotný pořad na webu zůstane."
      iconOnly={iconOnly}
    />
  );
}

function ListPage({ rows }: { rows: RecommendationAdminRow[] }) {
  return (
    <>
      <PageHead title="Doporučení" lead="Na webu v sekci Co k poslechu, v tomhle pořadí. Na hlavní stránce je prvních pět.">
        {rows.length ? (
          <a class="btn btn--l btn--strong" href={`${ROOT}/new`}>
            <Icon name="plus" cls="icon--s" />
            Nové doporučení
          </a>
        ) : null}
      </PageHead>
      <div id="list" data-live>
        {rows.length ? (
          <ul class="rows">
            {rows.map((r, i) => {
              const t = splitTitle(r.title);
              return (
                <li class="row" id={`rec-${r.id}`}>
                  <Cover url={r.artworkUrl} />
                  <div class="row__text">
                    <a class="row__link" href={`${ROOT}/${r.id}`} title={r.title}>
                      {t.name}
                    </a>
                    <p class="row__meta">{dots([t.by, r.showName, `přidáno ${shortDay(r.createdAt)}`])}</p>
                    {r.description ? <p class="row__note">{r.description}</p> : null}
                  </div>
                  <div class="row__end">
                    <State published={r.published} problem={r.published && !r.playable ? "Nejde přehrát" : null} />
                    <Move action={`${ROOT}/${r.id}/reorder`} id={`rec-${r.id}`} what={t.name} first={i === 0} last={i === rows.length - 1} />
                    <DeleteRecommendation rec={r} iconOnly />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty title="Zatím nic nedoporučujete" text="Vyberte pořad, který stojí za poslech, a připište proč." action={{ href: `${ROOT}/new`, label: "Vybrat pořad" }} />
        )}
      </div>
    </>
  );
}

/** Pick a show to recommend. Those already there lead to their own page instead. */
function NewPage({ q, results, taken }: { q: string; results: AdminShow[]; taken: Map<number, number> }) {
  return (
    <div class="narrow">
      <PageHead title="Nové doporučení" to={{ href: ROOT, label: "Doporučení" }} lead="Vyberte pořad. Proč stojí za poslech, doplníte v dalším kroku." />
      <SearchField id="search" action={`${ROOT}/new`} q={q} label="Název, autor nebo téma" />
      <section id="results" data-live aria-label="Pořady na výběr">
        <h2>{q ? `Nalezeno k „${q}“` : "Nejnovější pořady"}</h2>
        {results.length ? (
          <ul class="rows rows--found">
            {results.map((r) => {
              const t = splitTitle(r.title);
              const id = taken.get(r.id);
              return (
                <li class="row">
                  <Cover url={r.artworkUrl} />
                  <div class="row__text">
                    <strong title={r.title}>{t.name}</strong>
                    <p class="row__meta">{dots([t.by, r.showName, r.publishedAt && day(r.publishedAt)])}</p>
                  </div>
                  <div class="row__end">
                    {id ? (
                      <a href={`${ROOT}/${id}`} aria-label={`Doporučeno, upravit: ${t.name}`}>
                        <Taken label="Doporučeno" />
                      </a>
                    ) : (
                      <form method="post" action={ROOT}>
                        <input type="hidden" name="showId" value={String(r.id)} />
                        <TakeButton label="Doporučit" what={t.name} />
                      </form>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p class="muted">Nic takového v archivu není. Zkuste jen část názvu nebo příjmení autora.</p>
        )}
      </section>
    </div>
  );
}

/** Edit: the show is fixed; edit the "why listen" note + published flag. */
function EditPage({ rec }: { rec: RecommendationAdminRow }) {
  const t = splitTitle(rec.title);
  return (
    <div class="narrow">
      <a class="back" href={ROOT}>
        <Icon name="left" cls="icon--s" />
        Doporučení
      </a>
      <header class="subject">
        <Cover url={rec.artworkUrl} />
        <div>
          <h1>
            {t.by ? <span class="show__by">{t.by}</span> : null}
            {t.name}
          </h1>
          <p class="muted">{dots([rec.showName, `přidáno ${shortDay(rec.createdAt)}`])}</p>
          <a class="btn" href={showUrl(rec.slug)} target="_blank" rel="noopener">
            Pořad na webu
            <Icon name="external" cls="icon--s" />
          </a>
        </div>
      </header>
      {rec.playable ? null : (
        <p class="alert">
          <Icon name="warning" />
          Pořad teď nemá přehratelnou nahrávku. Na webu se ukáže, ale nepůjde pustit.
        </p>
      )}
      <form class="form" method="post" action={`${ROOT}/${rec.id}`}>
        <Control label="Proč to poslouchat" id="description" hint="Nepovinné, nejvýš 300 znaků. Na webu je hned pod názvem.">
          <textarea class="input" id="description" name="description" rows={4} maxlength={300} aria-describedby="description-hint">
            {rec.description ?? ""}
          </textarea>
        </Control>
        <label class="check">
          <input type="checkbox" name="published" value="1" checked={rec.published} />
          Zobrazit na webu
        </label>
        <div class="form__end">
          <button class="btn btn--l btn--strong">Uložit</button>
        </div>
      </form>
      <div class="apart">
        <DeleteRecommendation rec={rec} />
      </div>
    </div>
  );
}

// ---- routes ----

function parseRec(body: Record<string, unknown>) {
  const description = typeof body.description === "string" && body.description.trim() ? body.description.trim().slice(0, 300) : null;
  const published = body.published === "1" || body.published === "on";
  return { description, published };
}

export const adminRecommendations = new Hono();

const show = (c: Context, title: string, body: Child) => page(c, { title, section: "recommendations" }, body);

adminRecommendations.get("/", async (c) => show(c, "Doporučení", <ListPage rows={await adminListRecommendations()} />));

adminRecommendations.get("/new", async (c) => {
  const q = c.req.query("q")?.trim() ?? "";
  const taken = new Map((await adminListRecommendations()).map((r) => [r.showId, r.id]));
  return show(c, "Nové doporučení", <NewPage q={q} results={await adminSearchShows(q)} taken={taken} />);
});

// Create from a picked show (empty note, published immediately).
adminRecommendations.post("/", async (c) => {
  const showId = Number((await c.req.parseBody()).showId);
  if (!Number.isFinite(showId)) return back(c, `${ROOT}/new`);
  const id = await adminCreateRecommendation(showId, null, true);
  if (id == null) return back(c, `${ROOT}/new`, { error: "Tento pořad už mezi doporučeními je." });
  return back(c, `${ROOT}/${id}`, { flash: "Doporučeno, už je to na webu" });
});

adminRecommendations.get("/:id", async (c) => {
  const rec = await adminGetRecommendation(Number(c.req.param("id")));
  if (!rec) return back(c, ROOT);
  return show(c, splitTitle(rec.title).name, <EditPage rec={rec} />);
});

adminRecommendations.post("/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!(await adminGetRecommendation(id))) return back(c, ROOT);
  await adminUpdateRecommendation(id, parseRec(await c.req.parseBody()));
  return back(c, `${ROOT}/${id}`, { flash: "Uloženo" });
});

adminRecommendations.post("/:id/delete", async (c) => {
  await adminDeleteRecommendation(Number(c.req.param("id")));
  return back(c, ROOT, { flash: "Doporučení je smazané" });
});

adminRecommendations.post("/:id/reorder", async (c) => {
  const id = Number(c.req.param("id"));
  await adminReorderRecommendation(id, await direction(c));
  return back(c, `${ROOT}#rec-${id}`);
});

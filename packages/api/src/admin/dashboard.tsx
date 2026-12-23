import { Hono } from "hono";
import { config } from "@rozhlas/core";
import { formatCount, plural, splitTitle } from "../../../web/src/scripts/format.ts";
import { ago, clock, countRecordings, countRuns, dayTime, dots, evenSchedule, formatBytes, fullTime, percent, pragueHour, splitSource, took } from "./format.ts";
import { Cover, Icon, page, showUrl, Time } from "./layout.tsx";
import { QUEUE_LABELS } from "./queues.ts";
import { dashboardData, RECENT_MS, type CatalogStats, type DashboardData, type QueueStat, type RunRow, type SourceStat } from "./stats.ts";

// The overview at /admin: is everything running, what came in lately, what the archive holds.
// client.ts keeps it fresh while it's open.

const REFRESH_SEC = 30;
/** The sources take turns through the day; an hour without a run means nobody is running them. */
const SILENCE_MS = 3_600_000;

const queueUrl = (name: string, status?: string) => `/admin/jobs/queue/${name}${status ? `?status=${status}` : ""}`;
const sourceName = (r: { sourceKey: string; title: string | null }) => splitSource(r.title ?? r.sourceKey).name;
const jobsFailed = (n: number) => `${plural(n, "selhala", "selhaly", "selhalo")} ${formatCount(n)} ${plural(n, "úloha", "úlohy", "úloh")}`;

// ---- is everything running ----

interface Problem {
  text: string;
  link?: { href: string; label: string };
}

function findProblems(d: DashboardData, now: Date): Problem[] {
  const out: Problem[] = [];
  if (!d.lastRunAt || now.getTime() - d.lastRunAt.getTime() > SILENCE_MS)
    out.push({ text: d.lastRunAt ? `Zdroje se neprocházejí, naposledy ${dayTime(d.lastRunAt, now)}. Worker nejspíš neběží.` : "Zdroje se ještě nikdy neprocházely." });
  const failed = d.runs.filter((r) => r.status === "error");
  if (failed.length) {
    const names = [...new Set(failed.map(sourceName))];
    out.push({
      text: `Chybou ${plural(failed.length, "skončil", "skončily", "skončilo")} ${countRuns(failed.length)}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? " a další" : ""}.`,
      link: { href: "#behy", label: "Zobrazit běhy" },
    });
  }
  for (const q of d.queues) if (q.failedLately) out.push({ text: `${QUEUE_LABELS[q.name]}: ${jobsFailed(q.failedLately)}.`, link: { href: queueUrl(q.name, "failed"), label: "Zobrazit úlohy" } });
  return out;
}

function Health({ d, now }: { d: DashboardData; now: Date }) {
  const problems = findProblems(d, now);
  const n = problems.length;
  const fresh = d.runs.reduce((sum, r) => sum + r.succeeded, 0);
  return (
    <section id="health" data-live>
      <h1>{n ? `${n} ${plural(n, "věc", "věci", "věcí")} k prověření` : "Všechno běží"}</h1>
      <p class="lead">
        Za 24 hodin {plural(d.runs.length, "proběhl", "proběhly", "proběhlo")} {countRuns(d.runs.length)} a {plural(fresh, "přibyla", "přibyly", "přibylo")} {countRecordings(fresh)}.
        {d.lastRunAt ? ` Poslední běh ${ago(d.lastRunAt, now)}.` : ""}
      </p>
      {n ? (
        <ul class="problems">
          {problems.map((p) => (
            <li>
              <Icon name="warning" />
              <p>
                {p.text} {p.link ? <a href={p.link.href}>{p.link.label}</a> : null}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {d.runs.length ? <RunScale runs={d.runs} now={now} /> : null}
    </section>
  );
}

const newCount = (n: number) => `${formatCount(n)} ${plural(n, "nová", "nové", "nových")}`;

/** The last 24 hours on the tuning scale: a tick for every run, the needle is now. Long ticks
 *  brought something or failed; those are also in the list of runs below. */
function RunScale({ runs, now }: { runs: RunRow[]; now: Date }) {
  const start = now.getTime() - RECENT_MS;
  const x = (at: number) => `${(((at - start) / RECENT_MS) * 100).toFixed(2)}%`;
  const hours = Array.from({ length: 24 }, (_, i) => (Math.floor(now.getTime() / 3_600_000) - i) * 3_600_000).filter((t) => t > start);
  // Every sixth hour has a label, unless it would run into the edge or into "teď".
  const labels = hours.filter((t) => pragueHour(t) % 6 === 0 && (t - start) / RECENT_MS > 0.06 && (t - start) / RECENT_MS < 0.87);
  const kind = (r: RunRow) => (r.status === "error" ? "failed" : r.succeeded ? "news" : "quiet");
  const top = { failed: 0, news: 12, quiet: 34 };
  const tip = (r: RunRow) => `${clock(r.startedAt)} ${sourceName(r)}: ${r.status === "error" ? "chyba" : newCount(r.succeeded)}`;
  return (
    <figure class="runs">
      <div class="runs__plot">
        <svg role="img" aria-label={`Běhy za posledních 24 hodin: ${countRuns(runs.length)}, z toho ${runs.filter((r) => kind(r) === "news").length} s novinkami a ${runs.filter((r) => kind(r) === "failed").length} s chybou.`}>
          {hours.map((t) => (
            <line x1={x(t)} x2={x(t)} y1="50" y2={pragueHour(t) % 6 ? "54" : "58"} />
          ))}
          {/* the quiet ones first, so that nothing covers the rest */}
          {[...runs]
            .sort((a, b) => top[kind(b)] - top[kind(a)])
            .map((r) => (
              <line class={`runs__${kind(r)}`} x1={x(r.startedAt.getTime())} x2={x(r.startedAt.getTime())} y1={String(top[kind(r)])} y2="46" data-tip={kind(r) === "quiet" ? undefined : tip(r)} />
            ))}
        </svg>
        <span class="runs__needle"></span>
        <p class="runs__tip" hidden></p>
      </div>
      <div class="runs__labels" aria-hidden="true">
        {labels.map((t) => (
          <span style={`left:${x(t)}`}>{clock(t)}</span>
        ))}
        <span class="runs__now">teď</span>
      </div>
      <figcaption>Každá čárka je jeden běh. Vysoké přinesly něco nového, červené skončily chybou.</figcaption>
    </figure>
  );
}

// ---- what came in lately ----

function RunItem({ r, now }: { r: RunRow; now: Date }) {
  const failed = r.status === "error";
  return (
    <li>
      <div>
        <strong>{sourceName(r)}</strong>
        <p>
          {dots([
            dayTime(r.startedAt, now),
            r.finishedAt && `trval ${took(r.startedAt, r.finishedAt)}`,
            r.finishedAt && !failed && `prošel ${formatCount(r.discovered)} ${plural(r.discovered, "pořad", "pořady", "pořadů")}`,
          ])}
        </p>
        {r.error ? <p class="danger">{r.error}</p> : null}
      </div>
      {failed ? (
        <span class="danger">
          <Icon name="warning" cls="icon--s" />
          Chyba
        </span>
      ) : (
        <span>{r.status === "running" ? "Běží" : newCount(r.succeeded)}</span>
      )}
    </li>
  );
}

function Runs({ runs, now }: { runs: RunRow[]; now: Date }) {
  const notable = runs.filter((r) => r.succeeded || r.status !== "ok");
  const quiet = runs.length - notable.length;
  const [first, rest] = [notable.slice(0, 8), notable.slice(8)];
  const others = !runs.length ? "Za posledních 24 hodin žádný neproběhl." : notable.length ? `Ostatní běhy (${formatCount(quiet)}) nic nového nepřinesly.` : `Za posledních 24 hodin (${countRuns(quiet)}) nic nového nepřibylo.`;
  return (
    <section id="behy" data-live>
      <h2>Co přinesly běhy</h2>
      <ul class="list">
        {first.map((r) => (
          <RunItem r={r} now={now} />
        ))}
      </ul>
      {rest.length ? (
        <details>
          <summary>
            {plural(rest.length, "Ještě jeden běh", `Další ${rest.length} běhy`, `Dalších ${rest.length} běhů`)}
          </summary>
          <ul class="list">
            {rest.map((r) => (
              <RunItem r={r} now={now} />
            ))}
          </ul>
        </details>
      ) : null}
      {quiet || !runs.length ? <p class="muted">{others}</p> : null}
    </section>
  );
}

function QueueItem({ q }: { q: QueueStat }) {
  const busy = [q.active && `${formatCount(q.active)} běží`, q.waiting && `${formatCount(q.waiting)} čeká`].filter(Boolean).join(", ");
  const rest = [q.delayed && `${formatCount(q.delayed)} naplánováno`, q.completed && `${formatCount(q.completed)} hotovo`];
  return (
    <li>
      <div>
        <a class="row__link" href={queueUrl(q.name)}>
          {QUEUE_LABELS[q.name]}
        </a>
        <p>{dots([q.name, ...rest.map((x) => x || null)])}</p>
      </div>
      {q.failed ? (
        <a class="danger" href={queueUrl(q.name, "failed")}>
          <Icon name="warning" cls="icon--s" />
          {formatCount(q.failed)} selhalo
        </a>
      ) : null}
      {busy ? <span>{busy}</span> : q.failed ? null : <span class="muted">Klid</span>}
    </li>
  );
}

function Lately({ d, now }: { d: DashboardData; now: Date }) {
  return (
    <>
      <div class="split">
        <Runs runs={d.runs} now={now} />
        <section id="fronty" data-live>
          <h2>Fronty</h2>
          <ul class="list">
            {d.queues.map((q) => (
              <QueueItem q={q} />
            ))}
          </ul>
        </section>
      </div>
      <div class="split">
        <section id="porady" data-live>
          <h2>Naposledy přidané pořady</h2>
          <ul class="rows">
            {d.recentShows.map((s) => {
              const t = splitTitle(s.title);
              return (
                <li class="row">
                  <Cover url={s.artworkUrl} />
                  <div class="row__text">
                    <a class="row__link" href={showUrl(s.slug)} title={s.title} target="_blank" rel="noopener">
                      {t.name}
                    </a>
                    <p class="row__meta">{dots([t.by, s.showName ?? s.sourceKey, ago(s.createdAt, now)])}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
        <section id="nahravky" data-live>
          <h2>Naposledy uložené nahrávky</h2>
          <ul class="list">
            {d.recentPins.map((p) => (
              <li>
                <div>
                  <a class="row__link" href={showUrl(p.slug)} title={p.title} target="_blank" rel="noopener">
                    {splitTitle(p.title).name}
                  </a>
                  <p>{dots([ago(p.at, now), !p.streamable && "přehrávání ještě neověřeno"])}</p>
                </div>
                <span>{formatBytes(p.sizeBytes)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

// ---- the archive ----

function Figures({ c }: { c: CatalogStats }) {
  const rows: [string, string, string][] = [
    ["Pořady", formatCount(c.shows), `${formatCount(c.showsStreamable)} jde přehrát`],
    ["Nahrávky", formatCount(c.audioTotal), c.audioPending ? `${formatCount(c.audioPending)} čeká na stažení` : "všechny stažené"],
    ["Úložiště", formatBytes(c.storageBytes), "nahrávky v IPFS"],
    ["Ve vyhledávání podle významu", percent(c.embedded, c.shows), `${formatCount(c.embedded)} pořadů`],
  ];
  return (
    <dl class="figures">
      {rows.map(([label, value, note]) => (
        <div>
          <dt>{label}</dt>
          <dd>
            {value}
            <span>{note}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Sources({ sources, now }: { sources: SourceStat[]; now: Date }) {
  const byName = new Intl.Collator("cs").compare;
  const rows = sources
    .map((s) => ({ ...s, ...splitSource(s.title ?? s.key), plan: s.schedule ? evenSchedule(s.schedule, now) : null }))
    .sort((a, b) => byName(a.name, b.name));
  // They all run equally often, so it's said once; a row only says when it differs.
  const usual = rows.find((s) => s.plan)?.plan?.everyHours;
  return (
    <section id="zdroje" data-live>
      <div class="head">
        <h2>Zdroje</h2>
        <span class="muted">
          {rows.length}
          {usual ? `, každý se prochází po ${usual} hodinách` : ""}
        </span>
      </div>
      <table class="table">
        <thead>
          <tr>
            <th scope="col">Zdroj</th>
            <th scope="col">Stanice</th>
            <th scope="col">Klíč</th>
            <th scope="col" class="num">
              Pořadů
            </th>
            <th scope="col">Poslední běh</th>
            <th scope="col">Další běh</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr>
              <th scope="row">{s.name}</th>
              <td class="table__station">{s.station}</td>
              <td class="wide-only">{s.key}</td>
              <td class="num">{formatCount(s.shows)}</td>
              <td class="table__last">{s.lastRunAt ? <Time at={s.lastRunAt} /> : "ještě neběžel"}</td>
              <td class="wide-only" title={s.schedule ? `${s.schedule} (UTC)` : undefined}>
                {!s.enabled ? "vypnuto" : !s.schedule ? "jen ručně" : s.plan ? dots([clock(s.plan.next), s.plan.everyHours !== usual && `po ${s.plan.everyHours} h`]) : s.schedule}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Overview({ d }: { d: DashboardData }) {
  const now = new Date(d.generatedAt);
  return (
    <div data-refresh={String(REFRESH_SEC)}>
      <Health d={d} now={now} />
      <Lately d={d} now={now} />
      <section id="archiv" data-live>
        <h2>Archiv</h2>
        <Figures c={d.catalog} />
      </section>
      <Sources sources={d.sources} now={now} />
      <footer class="tech">
        <p id="fresh" data-live>
          Údaje z {fullTime(now)}
        </p>
        <details>
          <summary>Technické údaje</summary>
          <dl>
            <dt>Databáze</dt>
            <dd>{config.DATABASE_PATH}</dd>
            <dt>Brána IPFS</dt>
            <dd>{config.IPFS_GATEWAY_URL}</dd>
          </dl>
        </details>
      </footer>
    </div>
  );
}

export const adminDashboard = new Hono();

adminDashboard.get("/", async (c) => page(c, { title: "Přehled", section: "overview", refreshSec: REFRESH_SEC }, <Overview d={await dashboardData()} />));

adminDashboard.get("/stats.json", async (c) => c.json(await dashboardData()));

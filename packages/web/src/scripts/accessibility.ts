// /pristupnost: how to use the site with a screen reader and a keyboard, and what isn't good yet.
// Everybody reads only about what they have: without playback (auth.ts) the player is left out.

import { locked } from "./auth.ts";
import type { ViewResult } from "./views.ts";

const ISSUES = "https://github.com/rozhlas-org/rozhlas.org/issues";

const block = (title: string, items: (string | false)[]): string =>
  `<h2>${title}</h2><ul role="list">${items.filter(Boolean).map((i) => `<li>${i}</li>`).join("")}</ul>`;

export function accessibilityView(): ViewResult {
  const plays = !locked();
  const title = "Přístupnost";
  return {
    title,
    html:
      `<section class="prose"><h1>${title}</h1>` +
      `<p class="lead">Chceme, aby se web dal stejně dobře ovládat myší, prstem, klávesnicí, odečítačem obrazovky i hlasem. Řídíme se pravidly WCAG 2.2 na úrovni AA.</p>` +
      block("S odečítačem obrazovky", [
        plays
          ? "Každá stránka začíná odkazy Přeskočit na obsah a Přeskočit na přehrávač."
          : "Každá stránka začíná odkazem Přeskočit na obsah.",
        `Názvy pořadů v seznamech jsou nadpisy, přecházíte mezi nimi třeba klávesou H. ${plays ? "Pod názvem najdete tlačítka Přehrát, Přidat do fronty a Oblíbené." : "Pod názvem najdete tlačítko Oblíbené."}`,
        "Po hledání se dostanete rovnou na nadpis s počtem výsledků. Když se vrátíte zpět, pokračujete na odkazu, ze kterého jste odešli.",
        plays && "Přepis je rozdělený do odstavců. Každý začíná tlačítkem s časem, které od toho místa pustí nahrávku.",
      ]) +
      (plays
        ? block("Přehrávač", [
            "Je na konci každé stránky a hraje dál, i když přejdete jinam.",
            "Na posuvníku Pozice v nahrávce se šipkami posouváte o 5 sekund, klávesami Page Up a Page Down o minutu. S odečítačem v telefonu přejeďte prstem nahoru nebo dolů.",
            "Rychlost nastavíte od 0,75 do 2 a prohlížeč si ji pamatuje.",
            "Fungují i tlačítka na sluchátkách, na klávesnici a na zamčené obrazovce telefonu.",
          ])
        : "") +
      block("Zobrazení", [
        "Světlý nebo tmavý motiv zvolíte tlačítkem v záhlaví, jinak se řídí systémem.",
        "Web respektuje větší písmo, vyšší kontrast a omezení pohybu nastavené v systému nebo v prohlížeči.",
      ]) +
      block("Co zatím není dobré", [
        plays && "Přepisy píše počítač. Jsou v nich chyby, nepoznáte z nich, kdo mluví, a má je jen část pořadů.",
        "Názvy a popisy přebíráme od Českého rozhlasu, včetně zkratek a překlepů.",
        "Obálky nemají slovní popis. Název pořadu stojí vždy vedle nich.",
      ]) +
      `<h2>Něco vám nejde ovládat?</h2><p>Napište nám, na které stránce to je a jaký odečítač a prohlížeč používáte: <a href="${ISSUES}">hlášení chyb na GitHubu</a>. Je k tomu potřeba účet na GitHubu.</p></section>`,
  };
}

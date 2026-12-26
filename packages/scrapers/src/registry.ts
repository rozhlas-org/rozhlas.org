import type { Scraper } from "./types.ts";
import { iradioScraper } from "./iradio/index.ts";
import { cetbaScraper } from "./cetba/index.ts";
import { waveAudiobooksScraper } from "./wave/index.ts";
import { pohadkaScraper } from "./pohadka/index.ts";
import { juniorPribehyScraper } from "./junior/index.ts";
import { poctenickoScraper } from "./poctenicko/index.ts";
import { historiePlusScraper } from "./historie-plus/index.ts";
import { pribehyKalendareScraper } from "./pribehy-kalendare/index.ts";
import { hraNaSobotuScraper } from "./hra-na-sobotu/index.ts";
import { hraNaNedeliScraper } from "./hra-na-nedeli/index.ts";
import { pribehy20StoletiScraper } from "./pribehy-20-stoleti/index.ts";
import { osudoveZenyScraper } from "./osudove-zeny/index.ts";
import { historieZlocinuScraper } from "./historie-zlocinu/index.ts";
import { zednariScraper } from "./zednari/index.ts";
import { jihoceskaVlastivedaScraper } from "./jihoceska-vlastiveda/index.ts";
import { tadyToZnamScraper } from "./tady-to-znam/index.ts";
import { toulkyPrvniRepublikouScraper } from "./toulky-prvni-republikou/index.ts";
import { ziliByliScraper } from "./zili-byli/index.ts";
import { coVUcebnicichNebyloScraper } from "./co-v-ucebnicich-nebylo/index.ts";
import { setkaniSLiteraturouScraper } from "./setkani-s-literaturou/index.ts";
import { nedelniVlnaPardubiceScraper } from "./nedelni-vlna-pardubice/index.ts";
import { vyletyScraper } from "./vylety/index.ts";
import { prahaJeNejScraper } from "./praha-je-nej/index.ts";
import { momentyScraper } from "./momenty/index.ts";
import { korenyScraper } from "./koreny/index.ts";
import { osobnostPlusScraper } from "./osobnost-plus/index.ts";
import { serialRadiozurnaluScraper } from "./serial-radiozurnalu/index.ts";
import { souzvukScraper } from "./souzvuk/index.ts";
import { jakToByloDoopravdyScraper } from "./jak-to-bylo-doopravdy/index.ts";
import { hlasyPametiScraper } from "./hlasy-pameti/index.ts";
import { akademieScraper } from "./akademie/index.ts";
import { exLibrisScraper } from "./ex-libris/index.ts";
import { slavniSeverocesiScraper } from "./slavni-severocesi/index.ts";
import { pribehyZVysocinyScraper } from "./pribehy-z-vysociny/index.ts";
import { pribehySeveroceskychMestAObciScraper } from "./pribehy-severoceskych-mest-a-obci/index.ts";
import { stredoceskePribehyScraper } from "./stredoceske-pribehy/index.ts";
import { kriminalkaScraper } from "./kriminalka/index.ts";
import { jihoceskeOdpoledneScraper } from "./jihoceske-odpoledne/index.ts";
import { povidkaNaSobotuScraper } from "./povidka-na-sobotu/index.ts";
import { letniCteniScraper } from "./letni-cteni/index.ts";
import { cteniNaNedeliScraper } from "./cteni-na-nedeli/index.ts";
import { korenyJihocestiScraper } from "./koreny-jihocesti/index.ts";
import { tipMujrozhlasScraper } from "./tip-mujrozhlas/index.ts";
import { pokracovaniZaPetMinutScraper } from "./pokracovani-za-pet-minut/index.ts";
import { rozhlasovaHraScraper } from "./rozhlasova-hra/index.ts";
import { betonovyLidiScraper } from "./betonovy-lidi/index.ts";
import { stopyFaktaTajemstviScraper } from "./stopy-fakta-tajemstvi/index.ts";
import { dokumentPlusScraper } from "./dokument-plus/index.ts";
import { epsteinuvOstrovScraper } from "./epsteinuv-ostrov/index.ts";
import { mizeniScraper } from "./mizeni/index.ts";

/** page-key → strategy. Register new sources here (PLAN §5). */
export const SCRAPERS: Record<string, Scraper> = {
  [cetbaScraper.key]: cetbaScraper, // četba/literature (Vltava)
  [pohadkaScraper.key]: pohadkaScraper, // pohádky — fairy tales (Dvojka)
  [juniorPribehyScraper.key]: juniorPribehyScraper, // příběhy a pohádky (Rádio Junior)
  [poctenickoScraper.key]: poctenickoScraper, // Počteníčko — serialized readings
  [historiePlusScraper.key]: historiePlusScraper, // Historie Plus
  [pribehyKalendareScraper.key]: pribehyKalendareScraper, // Příběhy z kalendáře
  [hraNaSobotuScraper.key]: hraNaSobotuScraper, // Hra na sobotu — Saturday radio drama
  [hraNaNedeliScraper.key]: hraNaNedeliScraper, // Hra na neděli
  [pribehy20StoletiScraper.key]: pribehy20StoletiScraper, // Příběhy 20. století
  [osudoveZenyScraper.key]: osudoveZenyScraper, // Osudové ženy
  [historieZlocinuScraper.key]: historieZlocinuScraper, // Historie českého zločinu
  [zednariScraper.key]: zednariScraper, // Zednáři
  [jihoceskaVlastivedaScraper.key]: jihoceskaVlastivedaScraper, // Jihočeská vlastivěda
  [tadyToZnamScraper.key]: tadyToZnamScraper, // Tady to znám
  [toulkyPrvniRepublikouScraper.key]: toulkyPrvniRepublikouScraper, // Toulky první republikou
  [ziliByliScraper.key]: ziliByliScraper, // ŽiliByli
  [coVUcebnicichNebyloScraper.key]: coVUcebnicichNebyloScraper, // Co v učebnicích nebylo
  [setkaniSLiteraturouScraper.key]: setkaniSLiteraturouScraper, // Setkání s literaturou
  [nedelniVlnaPardubiceScraper.key]: nedelniVlnaPardubiceScraper, // Na nedělní vlně z Pardubic
  [vyletyScraper.key]: vyletyScraper, // Výlety
  [prahaJeNejScraper.key]: prahaJeNejScraper, // Praha je NEJ!
  [momentyScraper.key]: momentyScraper, // Momenty
  [korenyScraper.key]: korenyScraper, // Kořeny
  [osobnostPlusScraper.key]: osobnostPlusScraper, // Osobnost Plus
  [serialRadiozurnaluScraper.key]: serialRadiozurnaluScraper, // Seriál Radiožurnálu
  [souzvukScraper.key]: souzvukScraper, // Souzvuk (backfill; transcription off)
  [jakToByloDoopravdyScraper.key]: jakToByloDoopravdyScraper, // Jak to bylo doopravdy (backfill; transcription off)
  [hlasyPametiScraper.key]: hlasyPametiScraper, // Hlasy paměti (Plus; transcription off for now)
  [akademieScraper.key]: akademieScraper, // Akademie (Vltava; transcription off for now)
  [exLibrisScraper.key]: exLibrisScraper, // Ex libris (Plus; transcription off for now)
  [slavniSeverocesiScraper.key]: slavniSeverocesiScraper, // Slavní Severočeši (Sever)
  [pribehyZVysocinyScraper.key]: pribehyZVysocinyScraper, // Příběhy z Vysočiny (Vysočina)
  [pribehySeveroceskychMestAObciScraper.key]: pribehySeveroceskychMestAObciScraper, // Příběhy severočeských měst a obcí (Sever)
  [stredoceskePribehyScraper.key]: stredoceskePribehyScraper, // Středočeské příběhy (Střední Čechy)
  [kriminalkaScraper.key]: kriminalkaScraper, // Kriminálka (true-crime podcast)
  [jihoceskeOdpoledneScraper.key]: jihoceskeOdpoledneScraper, // Jihočeské odpoledne (České Budějovice)
  [povidkaNaSobotuScraper.key]: povidkaNaSobotuScraper, // Povídka na sobotu (regional short stories)
  [letniCteniScraper.key]: letniCteniScraper, // Letní čtení (České Budějovice)
  [cteniNaNedeliScraper.key]: cteniNaNedeliScraper, // Čtení na neděli (České Budějovice)
  [korenyJihocestiScraper.key]: korenyJihocestiScraper, // Kořeny – jihočeské rodiny (České Budějovice)
  [tipMujrozhlasScraper.key]: tipMujrozhlasScraper, // Tip mujRozhlas (cross-station curation)
  [pokracovaniZaPetMinutScraper.key]: pokracovaniZaPetMinutScraper, // Pokračování za pět minut (Vltava)
  [rozhlasovaHraScraper.key]: rozhlasovaHraScraper, // Rozhlasová hra (Dvojka radio drama)
  [betonovyLidiScraper.key]: betonovyLidiScraper, // Vladimir 518: Betonový lidi (Vltava docuseries)
  [stopyFaktaTajemstviScraper.key]: stopyFaktaTajemstviScraper, // Stopy, fakta, tajemství... (Dvojka, Stanislav Motl)
  [dokumentPlusScraper.key]: dokumentPlusScraper, // Dokument Plus (Plus documentaries)
  [epsteinuvOstrovScraper.key]: epsteinuvOstrovScraper, // Epsteinův ostrov (Plus, one-time, unscheduled)
  [mizeniScraper.key]: mizeniScraper, // Mizení (Vltava, one-time, unscheduled)
  [waveAudiobooksScraper.key]: waveAudiobooksScraper, // audiobooks (Radio Wave)
  [iradioScraper.key]: iradioScraper, // generic podcasts
};

export function getScraper(key: string): Scraper {
  const s = SCRAPERS[key];
  if (!s) throw new Error(`No scraper registered for key "${key}"`);
  return s;
}

export function listScrapers(): Scraper[] {
  return Object.values(SCRAPERS);
}

// Who made a show. Czech Radio has a field for whoever wrote the work, which only some programmes fill
// in. The rest is text: labels at the end of a description ("Hrají: … Napsal: … Režie: …", one
// paragraph by the time we store it), sentences ("Čte Igor Bareš.") and, in some programmes, the author
// before the colon of a title.
import { slugify } from "./util.ts";

export type Role = "author" | "performer" | "director";

export interface Credits {
  /** Authors of the work go before those of its radio version. `written` is the name as the text has
   *  it; there is none when only the source's own field names them. */
  people: { name: string; role: Role; written?: string }[];
  /** The description without the credits at its end. */
  about: string;
  /** Those credits, a label on each line; "" for a sentence that follows them. */
  lines: { label: string; text: string }[];
}

// The same person under two names: a typo that keeps coming back, initials, a second surname.
const SAME_PERSON: Record<string, string> = {
  "a-s-puskin": "alexandr-sergejevic-puskin",
  "adela-kabacakova": "adela-kubacakova",
  "alena-morstajnova": "alena-mornstajnova",
  "alena-sasinova": "alena-sasinova-polarczyk",
  "alexandr-stepanovic-grin": "alexandr-grin",
  "antonie-martinec-formanova": "antonie-formanova",
  "antonin-hart": "antonin-hardt",
  "aro-tuuve": "tuuve-aro",
  "bela-schenkova": "izabela-schenkova",
  "dalibor-fonda": "dalibor-funda",
  "daniel-bamas": "daniel-bambas",
  "denika-baresova": "denisa-baresova",
  "dina-imbragimova": "dina-ibragimova",
  "dita-mandova-vojnarova": "dita-vojnarova",
  "dominick-benedikt-hajek": "dominick-benedikt",
  "eva-klesnil-sinkovicova": "eva-sinkovicova",
  "f-s-fitzgerald": "francis-scott-fitzgerald",
  "f-x-salda": "frantisek-xaver-salda",
  "frantisek-hazlik": "frantisek-hanzlik",
  "frantisk-nepil": "frantisek-nepil",
  "fridrich-vasil": "vasil-fridrich",
  "gaston-subrt": "gaston-subert",
  "h-g-wells": "herbert-george-wells",
  "hana-leheckova": "hana-d-leheckova",
  "hana-mikolasova": "hana-mikolaskova",
  "hans-strobl": "karl-hans-strobl",
  "ignat-herrman": "ignat-herrmann",
  "isabela-schenkova": "izabela-schenkova",
  "ivana-anderlova": "ivana-andrlova",
  "ivana-dencevova": "ivana-chmel-dencevova",
  "jakub-folvacny": "jakub-folvarcny",
  "jakub-folvarecny": "jakub-folvarcny",
  "jana-andersikova": "jana-andresikova",
  "jana-hlavackova": "jana-hlavacova",
  "jana-juraskova": "anna-juraskova",
  "jaroslav-haidler": "jaroslav-achab-haidler",
  "jindrich-heller": "jindrich-bedrich-heller",
  "jiri-miroslav-valusek": "jiri-valusek",
  "josef-kejchal": "josef-pejchal",
  "julije-stachivska": "julija-stachivska",
  "justyna-hrazdilova": "justyna-hrazdirova",
  "klara-oltova": "klara-sedlackova-oltova",
  "klara-sedlackova": "klara-sedlackova-oltova",
  "krystof-rymsky": "krystof-rimsky",
  "l-mrkvicka": "ladislav-mrkvicka",
  "lechnyr-ondrej": "ondrej-lechnyr",
  "ljuba-skorepova": "luba-skorepova",
  "luas-hlavica": "lukas-hlavica",
  "lubos-konir": "lubomir-konir",
  "lucia-schneiderova": "lucie-schneiderova",
  "lukas-hlavice": "lukas-hlavica",
  "lukas-prikazsky": "lukas-prikazky",
  "magdalena-gracerova-chrzova": "magdalena-chrzova",
  "marel-pospichal": "marek-pospichal",
  "marie-krepelkova": "maria-krepelkova",
  "marie-luisa-maresova": "luisa-marie-maresova",
  "mary-w-shelleyova": "mary-shelleyova",
  "michaela-jendekova": "michala-jendruchova",
  "milostav-konig": "miloslav-konig",
  "miroslav-huska": "miroslav-hruska",
  "miroslav-mejzlik": "miloslav-mejzlik",
  "miroslava-slavka-hozova": "miroslava-hozova",
  "miroslava-spankova-hozova": "miroslava-hozova",
  "n-v-gogol": "nikolaj-vasiljevic-gogol",
  "nadezda-chrobokova-tomicova": "nadezda-chrobokova",
  "nadezda-fortova-havova": "nadezda-havova",
  "natalie-deakova": "natalia-deakova",
  "natalie-drabiscakova": "natalia-drabiscakova",
  "natalie-drebiscakova": "natalia-drabiscakova",
  "natasa-gacova-noskova": "natasa-noskova-gacova",
  "olga-kasticka-zimmermannova": "olga-kasticka",
  "olga-kastricka": "olga-kasticka",
  "olga-zimmermannova-kasticka": "olga-kasticka",
  "olivie-coco-rafajova": "coco-rafajova",
  "pavel-sokup": "pavel-soukup",
  "pavla-beretov": "pavla-beretova",
  "petera-gabor": "peter-gabor",
  "petr-cervink": "petr-cervinka",
  "petr-gabor": "peter-gabor",
  "petr-pelzner": "petr-pelzer",
  "robert-miklous": "robert-miklus",
  "simona-poslerova": "simona-postlerova",
  "simona-vrbicka-koptova": "simona-vrbicka",
  "stefan-josef-kubin": "josef-stefan-kubin",
  "stephan-grabinski": "stefan-grabinski",
  "theodor-slama": "teodor-slama",
  "vera-eliasova": "vera-eliaskova",
  "vera-hudackova-barochova": "vera-barochova",
  "vera-zasterova-sasinkova": "vera-zasterova",
  "veronika-kubarova": "veronika-khek-kubarova",
  "vladimir-rusko": "vlado-rusko",
  "vlasta-hrtlova": "vlasta-hartlova",
  "vojta-dyk": "vojtech-dyk",
  "zdena-prochazkova": "zdenka-prochazkova",
  "zdenka-pustkova": "zdenka-psutkova",
  "zdnka-sajfertova": "zdenka-sajfertova",
  "zuzana-kajnarova-ricarova": "zuzana-kajnarova",
  "zuzana-ricarova": "zuzana-kajnarova",
};

/** What identifies a person: the name without accents, so Tatjana and Taťjana Medvecká are one. */
export function personSlug(name: string): string {
  const slug = slugify(name);
  return SAME_PERSON[slug] ?? slug;
}

/** One letter more, less or another. */
function typo(a: string, b: string): boolean {
  if (Math.min(a.length, b.length) < 5) return false; // Petr and Petra are two
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

/** One author of one show under two names: "A. S. Puškin" and "Alexandr Sergejevič Puškin", "Lucia
 *  Magašvári" and "Lucia Dolejší Magašvári", "Marion Brasch" and "Marion Braschová", or a typo. */
function sameName(a: string, b: string): boolean {
  const [short, long] = [a, b].map((name) => personSlug(name).split("-")).sort((x, y) => x.length - y.length) as [string[], string[]];
  const [s, l] = [short.pop()!, long.pop()!];
  const firstNames = (alike: (x: string, y: string) => boolean): boolean => {
    let i = 0;
    return short.every((x) => {
      while (i < long.length && !alike(x, long[i]!)) i++;
      return i++ < long.length;
    });
  };
  if (s === l) return firstNames((x, y) => x === y || (x.length === 1 || y.length === 1 ? x[0] === y[0] : typo(x, y)));
  return (typo(s, l) || s === `${l}ova` || l === `${s}ova`) && firstNames((x, y) => x === y);
}

// ---- names ----

// A label without its colon isn't a part of the name before it ("Čte Pavel Batěk Režie Jan …"),
// nor is the beginning of the next paragraph ("Hrají: … Dana Černá Ve hře se vyskytují …").
const HEAD =
  "Režie|Scénář|Napsal[aiy]?|Autor(?:ka|ky)?|Autoři|Hraj[eí]|Účinkuj[eí]|Čte|Čtou|Vypráví|Osoby|Obsazení|Připravil[aiy]?|Přeložil[aiy]?|" +
  "Překlad|Dramaturgie|Dramatizace|Hudba|Zvuk\\p{Ll}*|Produkce|Natočeno|Premiéra|Repríza|Tvůrčí|Dále|Host|Pro|Rozhlasov[áé]|Pořad|Poslouchejte|Poslechněte|" +
  "Ve|Jak|Hra|Pan|Psáno|Přivedla|Večerní|Minout|Prahy|\\p{Lu}{2,}";
// "Karel", "D.", "Margoliová-Kovályová", "Süe-čchin"
const WORD = `(?!(?:${HEAD})(?!\\p{L}))\\p{Lu}(?:[\\p{L}'’]+(?:-[\\p{L}'’]+)*|\\.)`;
// Only another -á may follow -ová ("Klára Sedláčková Oltová", but "Režie Markéta Jahodová Jan Neruda: …").
const GAP = " (?:(?<!ová )|(?=\\p{Lu}[\\p{L}'’-]*á(?!\\p{L})))";
const PARTICLE = "(?:von|van|de|der|den|da|di|du|la|le|del|af|al|el)";
const NAME =
  `(?<![\\p{L}\\p{N}])${WORD}(?:(?: ${PARTICLE}){0,2}${GAP}${WORD}){1,4}` +
  "(?: (?:st|ml)\\.|(?<=ová) ?[-–] ?\\p{Lu}\\p{L}*ová)?";
const NAMES = `${NAME}(?:(?:, | a | nebo | & )${NAME})*`;
const first = new RegExp(NAME, "u");
const every = new RegExp(NAME, "gu");

// Capitals next to each other that aren't a person. "Dana a Mirek Vaňurovi" are two, but neither
// of them is called that; "editor díla Inky Machulkové" isn't about her.
const NOT_A_PERSON =
  /(?:^|\s)(?:Česk|Rozhlas|Radi[oa]|Divadl|Orchestr|Filharmoni|Symfoni|Soubor|Sbor|Kvartet|Archiv|Ústav|Univerzit|Akademi|Galeri|Muze|Národní|Nakladatelství|Ensemble|Quartet|Girls|Band)|ovi$|ové$|^(?:\p{Lu}\. ?)+$/u;
const isPerson = (name: string): boolean => !NOT_A_PERSON.test(name);
const namesIn = (text: string): string[] => (text.match(every) ?? []).filter(isPerson);

/** The people listed after a label. */
function listed(text: string): string[] {
  // The list ends with "a další" or with a sentence; "ml.", "dr." and initials don't end one.
  const end = text.search(/ a další(?!\p{L})|\. (?=Dále )|(?<=\p{Ll}{2})(?<!(?:^|[ (])(?:st|ml|nar|zem|[Dd]r|[Ii]ng|[Mm]gr|[Dd]oc|[Pp]rof))\. (?=\p{Lu})/u);
  // "Herec (role)" as well as "Role (herec)": the actors are on the side with more full names.
  const outside: string[] = [];
  const inside: string[] = [];
  let depth = 0;
  for (const [item] of (end < 0 ? text : text.slice(0, end)).matchAll(/[()]|(?:(?! a | nebo | & )[^,;/()])+/gu)) {
    if (item === "(") depth++;
    else if (item === ")") depth = Math.max(0, depth - 1);
    else {
      // One person in an item: what follows the name says more about them ("ze Státního archivu").
      const name = item.match(first)?.[0];
      if (name && isPerson(name)) (depth ? inside : outside).push(name);
    }
  }
  return inside.length > outside.length ? inside : outside;
}

// ---- labels ----

// "Režie:", "Zvukový mistr:", "Napsala a režírovala:". Only the first word has a capital, otherwise
// "Režie: Dana Vaňurová Premiéra: …" would lose a surname.
const LABEL =
  /(?<![\p{L}\p{N}])(?:((?:Pro )?\p{Lu}\p{L}*,?(?: \p{Ll}\p{L}*,?){0,5}) ?:(?= |$)|(Natočeno|Premiéra|Repríza)(?= (?:v roce )?\d)|(Tvůrčí skupina)(?= \p{Lu}))/gu;
// The credits begin with one of these; what comes before may use a colon for other things.
const KNOWN =
  /^(?:Režie|Režíroval|Napsal|Auto[rř]|Scénář|Námět|Předloha|Text|Dále|Účink|Hraj|Hrál|Osoby|Obsazení|Čte|Čtou|Četl|Vypráv|Recit|Zpív|Připravil|Překlad|Přeložil|Drama|Rozhlasov|Úprava|Upravil|Pro |Zvuk|Mistr|Hudba|Hudební|Produkce|Kreativní|Koment|Odborn|Technick|Host|Moder|Redak|Natočeno|Premiéra|Repríza|Tvůrčí)/u;
// A list of sources is full of colons.
const SOURCES = /^(?:Použit|Literatura|Zdroj|Prameny)/u;

// At the beginning, after an "a" or at the end: "Vypráví", "Dramaturgie a režie", "Ukázky čte", but
// not "Jak se zpívá v jedné písni".
const inLabel = (words: string): RegExp => new RegExp(`(?:^|, | a )(?:${words})|(?<!\\p{L})(?:${words})\\p{L}*$`, "u");
const PERFORMING = inLabel("účink|hraj|hrál[iy]|obsazení|čte(?!n)|čtou|četl|vypr[aá]v|recit|interpret|zpív|hlavní(?:ch)? rol|host|hovoří|komentuje|komentář$");
const DIRECTING = inLabel("režie|režíroval|režijně");

function rolesOf(label: string): Role[] {
  const l = label.toLowerCase();
  const roles: Role[] = [];
  if (/^(?:napsal|auto[rř]|scénář|námět|předloha|literární předloha|texty?(?: a |$))/u.test(l) && !/projekt/u.test(l)) roles.push("author");
  if (PERFORMING.test(l)) roles.push("performer");
  if (DIRECTING.test(l) && !/(?:asistent\p{L}*|zvuková|hudební) režie|ozvučení/u.test(l)) roles.push("director");
  return roles;
}

// ---- sentences and titles ----

const sentence = (words: string, after = ""): RegExp => new RegExp(`(?<!\\p{L})(?:${words}) (${NAMES})${after}`, "gu");
const SENTENCES: [RegExp, Role[]][] = [
  [sentence("[Čč]te|[Čč]tou|[Úú]činkuj[eí]|[Hh]raj[eí]|V hlavní(?:ch)? rol(?:i|ích)"), ["performer"]],
  [sentence("[Vv]ypráví", "(?=[.,]| \\||$)"), ["performer"]],
  // "Na motivy Boženy Němcové napsal František Pavlíček": elsewhere the verb quotes somebody.
  [sentence("(?:[Nn]a (?:\\p{L}+ )?motivy [^?!|]{3,90}? |[Pp]ohádku |[Pp]ro rozhlas )napsal[aiy]?"), ["author"]],
  [sentence("Napsal[aiy]?", `(?=[.,]| (?:${HEAD})(?!\\p{L})|$)`), ["author"]],
  [sentence("[Nn]apsal[aiy]? [ai] režíroval[aiy]?"), ["author", "director"]],
  [sentence("(?:[Pp]řipravil|[Uu]pravil)[aiy]? [ai] režíroval[aiy]?|(?<=, )režíroval[aiy]?"), ["director"]],
  [sentence("Režie", "(?=[.,]|$)"), ["director"]],
];
// They talk about the works of others: who plays in a film or has written a book.
const ABOUT_OTHERS = new Set(["Mozaika", "Středočeská mozaika", "Ex libris", "Sedmé nebe", "Jazzové dopoledne", "Osobnost Plus", "Seriál Radiožurnálu"]);

// Programmes whose titles begin with the author: "Karel Čapek: Krakatit". Elsewhere it's a guest,
// a musician or a topic ("Výstava Gerti Deutsch: …").
const AUTHOR_FIRST = new Set([
  "Audioknihy Radia Wave", "Čtení na neděli", "Čtení na pokračování", "Čtenářský deník", "Četba na pokračování", "Četba s hvězdičkou",
  "Esej", "Historické povídky", "Hororové povídky", "Hra na neděli", "Hra na sobotu", "Hra pro pamětníky", "Letní čtení",
  "Názory a argumenty", "Počteníčko", "Pohádka", "Pokračování za pět minut", "Povídka", "Povídka na sobotu", "Povídky klasiků",
  "Radiokniha", "Radioseriál", "Rozhlasová hra (Dvojka)", "Setkání s literaturou", "Sobotní drama", "Souzvuk", "Svět poezie",
  "Tip mujRozhlas", "Večerní drama", "Vltavské speciály",
]);
const BYLINE = new RegExp(`(?:^|[.?!…] )(?:Dvakrát )?(${NAMES}(?: ze? ${WORD})?): `, "u");

// Where the source's field is wrong: a programme with the same name at everything, and an editor who
// is there in place of an author now and then.
const ONE_FOR_ALL = "Radiodokument";
const EDITOR = "petra-hyncikova";

// Several stories in one show, each with its credits: "Natočeno: 1993 Hermann Hesse: Vlk Účinkuje: …"
const NEXT_STORY = new RegExp(`(?<=(?:Natočeno|Premiéra):? (?:v roce )?(?:\\d{1,2}\\. ?(?:\\d{1,2}\\.|\\p{Ll}+) ?)?\\d{4}\\.? )(${NAMES}):(?= )`, "gu");
const FIRST_STORY = new RegExp(`(?<=^|[.?!…] )(${NAMES}): [^:]{1,90}$`, "u");

// "Premiéra: 6. 9. 2023 V pořadu jsou použity citace…", "Produkce: Petra Petříčková Pořad je doplněn…"
const SENTENCE_AFTER =
  /^((?:v roce )?\d{4}(?=\.? \p{Lu})|\d{1,2}\. ?(?:\d{1,2}\.|\p{Ll}+) ?\d{4}(?=\.? \p{Lu})|.+?(?= (?:Pokud|Pořad|V pořadu) \p{Ll}))\.? (.+)$/u;

/** Read the people and the credits out of what is stored about a show. */
export function readCredits(show: { title: string; description?: string | null; showName?: string | null; workAuthors?: string | null }): Credits {
  const text = (show.description ?? "").normalize("NFC");
  const programme = show.showName ?? "";
  const people = new Map<string, Credits["people"][number]>();
  const put = (name: string, role: Role, written?: string) => {
    const key = `${role} ${personSlug(name)}`;
    const had = people.get(key);
    if (had) had.written ??= written;
    else people.set(key, { name, role, written });
  };
  const byline = AUTHOR_FIRST.has(programme) ? show.title.match(BYLINE)?.[1] : undefined;
  const titled = byline ? (/ ze? /.test(byline) ? [byline] : namesIn(byline)) : [];
  // The field has the whole name where a text has initials or a typo. If it agrees with none in the
  // title, it's wrong: a translator, or a typo.
  const field = programme === ONE_FOR_ALL ? [] : (show.workAuthors ?? "").split(", ").filter((name) => name && isPerson(name) && personSlug(name) !== EDITOR);
  const given = !titled.length || field.some((f) => titled.some((t) => sameName(f, t))) ? field : [];
  const authors = [...given];
  const add = (names: string[], roles: Role[]) => {
    for (const role of roles)
      for (const written of names) {
        const name = (role === "author" && authors.find((a) => sameName(a, written))) || written;
        if (role === "author") authors.push(name);
        put(name, role, written);
      }
  };

  add(titled, ["author"]);
  for (const name of given) put(name, "author");

  const stories = [...text.matchAll(NEXT_STORY)];
  const bylines = new Set(stories.map((m) => m.index + m[0].length)); // these colons don't end a label
  const labels = [...text.matchAll(LABEL)]
    .map((m) => ({ label: (m[1] ?? m[2] ?? m[3])!, at: m.index, end: m.index + m[0].length }))
    .filter((l) => !bylines.has(l.end) && (KNOWN.test(l.label) || !/^\p{L}+,/u.test(l.label)));
  const sources = labels.findIndex((l) => SOURCES.test(l.label));
  if (sources >= 0) labels.length = sources + 1;
  const lines = labels.map(({ label, end }, i) => ({ label, text: text.slice(end, labels[i + 1]?.at).trim() }));
  let start = -1; // the line the credits begin with
  lines.forEach((line, i) => {
    const roles = rolesOf(line.label);
    const names = roles.length ? listed(line.text) : [];
    add(names, roles);
    if (names.length && start < 0) for (start = i; KNOWN.test(lines[start - 1]?.label ?? "") && lines[start - 1]!.text.length < 200; ) start--;
  });

  if (!ABOUT_OTHERS.has(programme)) {
    const said = `${show.title} | ${sources < 0 ? text : text.slice(0, labels[sources]!.at)}`;
    for (const [verb, roles] of SENTENCES) for (const m of said.matchAll(verb)) add(namesIn(m[1]!), roles);
  }

  if (start < 0) return { people: [...people.values()], about: text, lines: [] };
  const apart = lines.slice(start).flatMap((l) => {
    const m = l.text.match(SENTENCE_AFTER);
    return m ? [{ ...l, text: m[1]! }, { label: "", text: m[2]! }] : [l];
  });
  let about = text.slice(0, labels[start]!.at).trim();
  const story = stories.length ? about.match(FIRST_STORY) : null;
  if (story) {
    apart.unshift({ label: "", text: story[0] });
    about = about.slice(0, story.index).trim();
  }
  for (const m of story ? [story, ...stories] : stories) add(namesIn(m[1]!), ["author"]);
  return { people: [...people.values()], about, lines: apart };
}

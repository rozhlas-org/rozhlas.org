import { describe, expect, test } from "bun:test";
import { personSlug, readCredits } from "../src/credits.ts";

// All texts are Czech Radio's own, as they are stored: one paragraph, typos included.
const read = (description: string, title = "", showName = "", workAuthors?: string) => {
  const c = readCredits({ title, description, showName, workAuthors });
  const by = (role: string) => c.people.filter((p) => p.role === role).map((p) => p.name);
  return { ...c, author: by("author"), performer: by("performer"), director: by("director") };
};

describe("labels", () => {
  test("credits leave the description and get a line each", () => {
    const c = read(
      "Případ není vhodný pro citlivé osoby. Mirek Vaňura Autor: Mirek Vaňura Dramaturgie: Dana a Mirek Vaňurovi Zvukový mistr: Leoš Sedláček Režie: Dana Vaňurová Premiéra: 6. 9. 2023 V pořadu jsou použity citace z materiálu Policie ČR.",
    );
    expect(c.author).toEqual(["Mirek Vaňura"]);
    expect(c.director).toEqual(["Dana Vaňurová"]);
    expect(c.performer).toEqual([]);
    expect(c.about).toBe("Případ není vhodný pro citlivé osoby. Mirek Vaňura");
    expect(c.lines).toEqual([
      { label: "Autor", text: "Mirek Vaňura" },
      { label: "Dramaturgie", text: "Dana a Mirek Vaňurovi" },
      { label: "Zvukový mistr", text: "Leoš Sedláček" },
      { label: "Režie", text: "Dana Vaňurová" },
      { label: "Premiéra", text: "6. 9. 2023" },
      { label: "", text: "V pořadu jsou použity citace z materiálu Policie ČR." },
    ]);
  });

  test("an actor with a role in brackets, and a role with the actor in them", () => {
    expect(
      read(
        "Osoby a obsazení: Dana Syslová (babička), Antonie Barešová (Adélka), Beáta Kaňoková (Hana Maříková), Václav Vašák (Jiří Mařík) a Daniel Krejčík (Felix Podlipanský) Napsal: Vít Vencl Dramaturgie: Martin Velíšek",
      ),
    ).toMatchObject({ performer: ["Dana Syslová", "Antonie Barešová", "Beáta Kaňoková", "Václav Vašák", "Daniel Krejčík"], author: ["Vít Vencl"] });
    expect(read("Osoby a obsazení: Maršál (Zdeněk Štěpánek), Dvorní rada profesor Sigelius (Bedřich Karen), Dr. Galén (František Smolík), Baron Krieg (Jan Pivec)").performer).toEqual([
      "Zdeněk Štěpánek", "Bedřich Karen", "František Smolík", "Jan Pivec",
    ]);
    expect(
      read("Osoby a obsazení: Vilém Ujc / Hynek Jejda (Ivan Řezáč), Jarmila Ujcová, jeho žena (Simona Stašová), vypravěč (Přemysl Rut), dítě (Magdaléna Rutová). Dále účinkují David Beneš, Martin Jurajda")
        .performer,
    ).toEqual(["Ivan Řezáč", "Simona Stašová", "Přemysl Rut", "Magdaléna Rutová", "David Beneš", "Martin Jurajda"]);
    // "dr." doesn't end the list
    expect(read("Osoby a obsazení: dr. Kleine (René Přibil), Grossová, zdravotní sestra (Martina Samková), dr. Koch (Jiří Chmelař) Režie: Miroslav Buriánek").performer).toEqual([
      "René Přibil", "Martina Samková", "Jiří Chmelař",
    ]);
  });

  test("a name keeps its st. or ml. and loses the profession and the workplace", () => {
    expect(read("Účinkuje: historik Jakub Rákosník Hrají: Adéla Kubačáková, Otakar Brousek ml., Jan Vondráček Připravila: Ivana Chmel Denčevová Režie: Michal Bureš")).toMatchObject({
      performer: ["Jakub Rákosník", "Adéla Kubačáková", "Otakar Brousek ml.", "Jan Vondráček"],
      author: [],
      director: ["Michal Bureš"],
    });
    expect(read("Vypráví: Lucie Vavříčková ze Státního oblastního archivu v Litoměřicích Napsala: Bronislava Janečková")).toMatchObject({
      performer: ["Lucie Vavříčková"],
      author: ["Bronislava Janečková"],
    });
    expect(read("Vypráví: Michal Jareš, literární historik, básník a editor díla Inky Machulkové Připravila: Eva Dvořáková").performer).toEqual(["Michal Jareš"]);
  });

  test("one label, two roles", () => {
    expect(read("Texty a interpretace: Dan Bárta Dramaturgie a režie: Klára Fleyberková")).toMatchObject({ author: ["Dan Bárta"], performer: ["Dan Bárta"], director: ["Klára Fleyberková"] });
    expect(read("Ukázky čte: Ivo Theimer Výběr hudby a režie: Hana Kofránková")).toMatchObject({ performer: ["Ivo Theimer"], director: ["Hana Kofránková"] });
    expect(read("Autorka, koncept a režie: Eva Nachmilnerová Zvukový mistr: Radek Veselý")).toMatchObject({ author: ["Eva Nachmilnerová"], director: ["Eva Nachmilnerová"] });
    expect(read("Účinkují: Karel Richter a Karel Fořt Překlad, dramatizace a režie: Josef Červinka")).toMatchObject({ performer: ["Karel Richter", "Karel Fořt"], director: ["Josef Červinka"] });
  });

  test("several stories, each with its author and credits", () => {
    const c = read(
      "Poslechněte si povídky online. Gottfried Keller: Kovář svého štěstí Účinkuje: Stanislav Šárský Natočeno: 1993 Charles Ferdinand Ramuz: Člověk Účinkují: Jan Vlasák a Simona Postlerová Premiéra: 2. července 2026 Friedrich Dürrenmatt: Tunel Účinkuje: Bořivoj Navrátil",
    );
    expect(c).toMatchObject({
      author: ["Gottfried Keller", "Charles Ferdinand Ramuz", "Friedrich Dürrenmatt"],
      performer: ["Stanislav Šárský", "Jan Vlasák", "Simona Postlerová", "Bořivoj Navrátil"],
      about: "Poslechněte si povídky online.",
    });
    expect(c.lines.slice(0, 5)).toEqual([
      { label: "", text: "Gottfried Keller: Kovář svého štěstí" },
      { label: "Účinkuje", text: "Stanislav Šárský" },
      { label: "Natočeno", text: "1993" },
      { label: "", text: "Charles Ferdinand Ramuz: Člověk" },
      { label: "Účinkují", text: "Jan Vlasák a Simona Postlerová" },
    ]);
  });

  test("the end of a list", () => {
    expect(read("Hrají: Kryštof Hádek, Petr Pelzer, Ilja Racek a další Režie: Dimitrij Dudík Natočeno: 2008").performer).toEqual(["Kryštof Hádek", "Petr Pelzer", "Ilja Racek"]);
    expect(read("Hrají: Jan Vondráček, Dana Černá Ve hře se vyskytují vulgarismy Čte: Markéta Jahodová Všechny básně byly natočeny v roce 2010.").performer).toEqual([
      "Jan Vondráček", "Dana Černá", "Markéta Jahodová",
    ]);
    expect(read("Napsal: Jiří Horčička na motivy knížky Jiřího Trnky Dramaturgie: Eva Košlerová").author).toEqual(["Jiří Horčička"]);
    expect(read("Režie: Tereza Reková Pro Český rozhlas upravil: Jakub Horáček")).toMatchObject({ director: ["Tereza Reková"], lines: [{}, { label: "Pro Český rozhlas upravil" }] });
  });

  test("labels that aren't credits", () => {
    expect(read("Režie: Michal Bureš Premiéra: 7. 9. 2018 Použitá literatura a zdroje: Vřešťál, Zdeněk: Ne nerez nerezne. Praha: Galén 2009. Autor: Jan Novák").author).toEqual([]);
    expect(read("Jak se zpívá v jedné písni: města mohou doufat v pomoc Buddhy... David Jakš").people).toEqual([]);
    expect(read("Autorka projektu: Bronislava Janečková Připravil: Dominik Mačas Asistentka režie: Radka Tučková Účinkuje: Česká filharmonie").people).toEqual([]);
  });

  test("without credits the text stays whole", () => {
    const text = "Čím ocení sudičky jeho krásné cínové nádobí?";
    expect(read(text)).toMatchObject({ people: [], about: text, lines: [] });
    expect(read(`${text} Čte Igor Bareš.`)).toMatchObject({ performer: ["Igor Bareš"], about: `${text} Čte Igor Bareš.`, lines: [] });
    expect(readCredits({ title: "Kometa" })).toEqual({ people: [], about: "", lines: [] });
  });
});

describe("sentences", () => {
  test("who performs, directs and wrote it", () => {
    expect(read("Účinkuje Michal Štěrba. Režie Jakub Doubrava. Natočeno v roce 2019.")).toMatchObject({ performer: ["Michal Štěrba"], director: ["Jakub Doubrava"] });
    expect(read("Pohádku napsal a režíroval Jiří Horčička Hrají: Libuše Havelková")).toMatchObject({ author: ["Jiří Horčička"], director: ["Jiří Horčička"], performer: ["Libuše Havelková"] });
    expect(read("Na motivy pohádky Boženy Němcové pro rozhlas napsal František Pavlíček Hrají: Josef Kemr").author).toEqual(["František Pavlíček"]);
    expect(read("Napsal Matěj Samec, režíroval Bohdan Karásek.")).toMatchObject({ author: ["Matěj Samec"], director: ["Bohdan Karásek"] });
    expect(read("V dalších rolích účinkují Kristýna Frejová, Kamil Halbich nebo Jan Vondráček").performer).toEqual(["Kristýna Frejová", "Kamil Halbich", "Jan Vondráček"]);
  });

  test("what isn't about the show", () => {
    expect(read("Bitvu vypráví Eugène Sue o jednom obyčejném námořníkovi.").people).toEqual([]);
    expect(read("„Věčná škoda,“ napsal Pavel Kosatík v úvodu k jeho knize.").people).toEqual([]);
    // programmes about the works of others
    expect(read("Pavel Hošek čte Karla Kryla jako básníka.", "Jiný Karel Kryl", "Ex libris").people).toEqual([]);
    expect(read("Česká filharmonie hraje Beethovenovu Devátou symfonii.", "", "Mozaika").people).toEqual([]);
  });
});

describe("titles", () => {
  test("the author before the colon, where the programme does it", () => {
    expect(read("", "Markéta Pilátová: Žluté oči vedou domů. Čte Lucie Pernetová a Apolena Veldová", "Četba na pokračování")).toMatchObject({
      author: ["Markéta Pilátová"],
      performer: ["Lucie Pernetová", "Apolena Veldová"],
    });
    expect(read("", "Petr Pýcha, Jaroslav Rudiš: Léto v Laponsku", "Hra na neděli").author).toEqual(["Petr Pýcha", "Jaroslav Rudiš"]);
    expect(read("", "Jiří Karásek ze Lvovic: Zlověstná madona", "Povídky klasiků").author).toEqual(["Jiří Karásek ze Lvovic"]);
    expect(read("", "Výstava Gerti Deutsch: Fotografie", "Mozaika").people).toEqual([]);
    expect(read("", "Povídky klasiků: Zlověstná madona", "Povídky klasiků").people).toEqual([]);
  });
});

describe("the source's own field", () => {
  test("whoever wrote the work goes before the author of its radio version", () => {
    const text = "Na motivy pohádky Karla Čapka pro rozhlas napsal František Pavlíček Hrají: Jiří Sovák";
    expect(read(text, "O princezně solimánské", "Velká pohádka", "Karel Čapek")).toMatchObject({ author: ["Karel Čapek", "František Pavlíček"], performer: ["Jiří Sovák"] });
    expect(read("", "Klání o Dorotičku. Povídky Zikmunda Wintera", "Povídka", "Zikmund Winter").author).toEqual(["Zikmund Winter"]);
    expect(read("", "Petr Pýcha, Jaroslav Rudiš: Léto v Laponsku", "Hra na neděli", "Jaroslav Rudiš, Petr Pýcha").author).toEqual(["Petr Pýcha", "Jaroslav Rudiš"]);
    expect(read("", "Křesťanství neboli Evropa", "Esej", "Novalis").author).toEqual(["Novalis"]);
    expect(read("", "Haprdáns", "Hra na sobotu", "Divadlo Vosto5").author).toEqual([]);
  });

  test("it has the right name of somebody the text names in another form", () => {
    const authors = (title: string, workAuthors: string) => read("", `${title}: Dílo`, "Hra na sobotu", workAuthors).author;
    expect(authors("Josef H. A. Gallaš", "Josef Heřman Agapit Gallaš")).toEqual(["Josef Heřman Agapit Gallaš"]);
    expect(authors("Johann Wolfgang von Goethe", "Johann Wolfgang Goethe")).toEqual(["Johann Wolfgang Goethe"]);
    expect(authors("Lucia Magašvári", "Lucia Dolejší Magašvári")).toEqual(["Lucia Dolejší Magašvári"]);
    expect(authors("Marion Brasch", "Marion Braschová")).toEqual(["Marion Braschová"]);
    // relatives and namesakes
    for (const other of ["Josef Čapek", "Karel Čapek-Chod", "Karel Čapek ml.", "Karla Čapková"]) expect(read("Napsal: Karel Čapek", "Dílo", "", other).author).toEqual([other, "Karel Čapek"]);
    expect(read("Napsal: Petr Soukup", "Dílo", "", "Petra Soukupová").author).toHaveLength(2);
  });

  test("the title is right when they disagree", () => {
    const authors = (title: string, workAuthors: string) => read("", title, "Povídka", workAuthors).author;
    expect(authors("Charles Baudelaire: Vztahy", "Karel Čapek")).toEqual(["Charles Baudelaire"]);
    expect(authors("Fredric Brown: Hvězdná myš", "Frederick Brown")).toEqual(["Fredric Brown"]);
    expect(authors("Jasmína Houdek & Pavel Houdek: Moderní sebeobrana", "Jasmína Houdek")).toEqual(["Jasmína Houdek", "Pavel Houdek"]);
    expect(authors("Dvakrát Raymond Carver: O čem mluvíme, když mluvíme o lásce", "Raymond Carver")).toEqual(["Raymond Carver"]);
    expect(authors("Minout Prahu: Povídky Petera Stamma", "Peter Stamm")).toEqual(["Peter Stamm"]);
    expect(authors("Povídky Jiřího Wolkera", "Petra Hynčíková")).toEqual([]);
    expect(read("", "The best of JAMU", "Radiodokument", "David Vaughan").author).toEqual([]);
  });

  test("a typo in a label doesn't make another person, and the web learns what the text says", () => {
    const { people } = readCredits({ title: "Modrý les", description: "Napsala: Lenka Langronová Režie: Jan Berger", workAuthors: "Lenka Lagronová, Karel Čapek" });
    expect(people).toEqual([
      { name: "Lenka Lagronová", role: "author", written: "Lenka Langronová" },
      { name: "Karel Čapek", role: "author" },
      { name: "Jan Berger", role: "director", written: "Jan Berger" },
    ]);
    expect(read("Napsala: Alena Morštajnová", "Alena Mornštajnová: Hana", "Povídka").author).toEqual(["Alena Mornštajnová"]);
  });
});

test("one person has one slug", () => {
  expect(personSlug("Tatjana Medvecká")).toBe(personSlug("Taťjana Medvecká"));
  expect(personSlug("F. S. Fitzgerald")).toBe("francis-scott-fitzgerald");
  expect(personSlug("Jan Teplý ml.")).not.toBe(personSlug("Jan Teplý"));
  expect(read("Hrají: Adéla Kabačáková, Adéla Kubačáková").performer).toEqual(["Adéla Kabačáková"]);
});

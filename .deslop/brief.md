# Design brief

Read this before changing the web app's UI. Rules come from the
[deslop](https://github.com/Masai2005/deslop) skill, applied to this product.

**Product:** an archive and player for Czech Radio's spoken word: serialised readings, stories,
radio plays, documentaries.
**Users and context:** someone listening in bed or on the way somewhere, phone in one hand,
often in the dark. Many visitors are locked out of playback and only browse.
**Primary action:** play, or resume, the next díl. Second: find something to listen to.
**Tone:** calm, clear, a bit of a radio about it.
**Product's world:** the tuning scale of a radio: fine ticks and one needle.

## Decisions

- **Signature:** the tuning scale. In the player every tick is real time (a minute on a usual
  díl) and the needle is the position. The logo, app icon, empty states and missing covers use
  the same motif, and so do the pictures of the categories: 13 ticks whose lengths draw the thing,
  with the needle as its key part (`scripts/category-icons`). Nothing else is decorated.
- **Colour:** neutrals tinted toward the brand cyan, one accent. Magenta (`--action`) is for
  playing and nothing else: the main play button, the needle, what is playing now. Other main
  buttons (search, unlock) are dark. Cyan stays in the logo. Yellow marks search matches. Covers
  bring the rest of the colour; a show's page and the open player take their tint from the cover.
- **Type:** Radio Canada Big for titles, Radio Canada for everything else; both drawn for a
  public broadcaster and complete in Czech. Sentence case. No mono, no capitals for style.
- **Titles:** Czech Radio packs a sentence into a title. `splitTitle` sets the work large, the
  author above it and the rest below; nothing is dropped.
- **Covers** are square and never cropped. No boxes around cards: spacing groups them. Lists are
  rows on a phone and covers from 640 px; search results are rows everywhere.
- **A play button says what it will play:** the length, what is left of a started recording (with
  the heard part filled in), or the díl you are on.
- **Resuming** comes first on the home page ("Rozposlouchané"), without the show that is already
  in the player. The two trade places at once when another show starts. A row can be swiped away
  or taken out with its ✕ (with a mouse it shows under it), and from two rows up "Odebrat vše" in
  the heading's line takes out all of them, also those that didn't fit. That never deletes the
  place in a recording, playing the show again brings its row back, and "Vrátit" undoes it.
- **What the operator picked** is playable right on the home page, as rows of covers above the list:
  "Co k poslechu", then every selection ("Výběr") under its own name. The name leads to the
  selection's page. Five shows of each fit there; when it has more, a link says how many. A picture
  of its own, if it has one, is on its page only: over a row of covers it would look like a show.
- **People:** a name leads to everything else by that person, so only those with at least two shows
  have a link, a place in the lists and in search. An author's name at a show is a link even if it's
  their only one, because people expect it to be. On a show's page it's the author above the title
  and the credits, which leave the description and get a line each. Under the show come more by its
  author: "Karel Čapek: další pořady", the name first, so that it needn't be declined. A person with
  more roles has them as chips; without one picked the page shows everything.
- **Kategorie** can be browsed by programme, author and performer. Names go by surname, and the
  letters stay on screen over them.
- **The most played** ("Nejposlouchanější") are counted over the last 24 hours; other periods are
  chips that show only with this sorting. Sorting hides nothing: what was played in the period goes
  first, the rest follows under its own heading, and an empty period is said in a sentence.
- **Clearing a list** asks in the button itself (`confirmed` in notice.ts): it turns dark and into
  the question, in the same place, and the next press counts. Pressing elsewhere or Escape calls it
  off; a double click or a key held down is one press. No dialogs.
- **Past searches** drop down from a search field and are listed on the empty search page, in
  place of the examples. They stay in the browser and can be removed one by one or all at once.
- **Messages** show above the player (`notice`): a failure, or something to take back. They stay
  long enough to be read, longer texts longer, and for a keyboard until it leaves them.
  What the eye can see anyway is only said to a screen reader (`announce`).
- **Without a signal** the app opens and plays what is downloaded; there is no "offline mode" to
  turn on. A page that can't be loaded gives way to the list of what does play. What isn't on the
  device says so ("Není stažený") where its play button would be. Back online, the page draws
  itself again and nothing has to be pressed.
- **A recording that stops coming** goes on by itself from the same place. Until then the player
  says "Čekám na připojení" and its button still pauses. After five minutes it gives up and says so.
- **With the screen off** what follows starts by itself. A phone closes an app in the background as
  soon as it stops playing, even between two díly, so silence plays over every gap (silence.ts).
- **Silence that somebody wanted stays**, also when it was the phone that paused (headphones pulled
  out, a call). When finding a show takes long, what was pressed last counts.
- **"Stáhnout" asks where to.** The two ways open right under the button: "Do aplikace", which plays
  here without a signal, and "Jako soubor", the recording or a ZIP with all díly. It asks every time
  and remembers nothing. When a show is in the app already, the file is a button next to that.
- **A download into the app** goes on by itself after an outage. When the app is closed, the díly that
  have come stay and the rest can be fetched later. It can be called off, and a removal taken back.
- **A file** is the browser's from the start of its download, so we say nothing more about it. Until
  then, which takes seconds for a long show, "Připravuji soubor" stands in place of the button and can
  be called off. Neither the page nor the recording that plays may stop because of it.
- **Icons:** Phosphor only (regular; filled for the active tab and transport), from one sprite.
- **Navigation:** on a phone four tabs within thumb reach, a compact player above them that opens
  to full screen; on a wide screen a header and a one-row player.
- **Motion** only explains: the cover travels between a list and a show, panels rise. None of it
  with reduced motion.
- **Technical details** (IPFS addresses, play counts) sit under one disclosure on the show's page.
- **Sizes:** everything on a 4 px grid; radii 4 / 8 / 12 / 20 / full; touch targets 44 px.
  Breakpoints are in em, so a larger text in the browser gets the layout of a narrower screen.
- **Both themes** are first-class; the dark one shows elevation with lighter surfaces.

## Accessibility

WCAG 2.2 AA is the floor. The aim: a blind person finds, plays and leaves a show as easily as
anybody else. How it sounds was tried with Orca in Firefox and Chromium.

- **Names:** in a list a button says which show it belongs to ("Oblíbené: Krakatit"). What is
  written on a button or a link is in its name as it is, or it can't be operated by voice. The
  state is in `aria-pressed`, `aria-expanded` and `aria-current`, not in the name.
- **Short forms** ("1 h 52 min", "12:34", "22. 12.", "·") are for the eye. Text outside controls
  has the words as well, from `spoken()` and `factLine()`. A line is one piece of text: VoiceOver
  on a phone stops at every element. Hidden words after a name go in brackets, a comma would get a
  space before it.
- **Focus** never falls back to the top of the page. In a new view it goes to the heading (of the
  results after a search), going back to the link that was followed, after sorting it stays, after
  removing something it moves to what took its place (focus.ts). A button that has it is never
  `disabled`, only `aria-disabled` or `aria-busy`. Nothing that stays on screen covers it
  (`scroll-margin`).
- **Announcements** tell what couldn't be known otherwise: how many were found, what was added or
  removed, what failed. Nothing talks over the recording.
- **Hints** (`title`) go inside a button (`tip()`); on it they are read after the name.
- **What stands above a title** (the author) comes after it in the code: a heading is where reading
  starts, and it says the author too.
- **Transcripts** are paragraphs with one button each. Following the voice stops when the reader
  goes elsewhere in the text, and starts again only when asked to.
- **Every gesture** has a button that does the same with one tap.
- **Settings of the system** are followed: text up to 200 %, more contrast, forced colours, less
  motion, light and dark.
- **Locked visitors** get the same care. What they don't have isn't mentioned to them.
- **/pristupnost** says how to use the site and what isn't good yet. Keep it true.

## Admin

`packages/api/src/admin` wears the same design: it loads this site's `tokens.css` and `styles.css`
and adds `assets/admin.css`; the theme button runs this site's `theme.ts`. A change of any of them
shows there after the API is rebuilt, so look at the admin as well.

- **The overview** answers one question first: is everything running? Problems are named with a
  link to where they are solved. The last 24 hours are drawn on the tuning scale, a tick per run.
- **Pages work without JavaScript** as links and forms; `assets/client.ts` only swaps in what changed.
- **Order:** a list with arrows is in the order the site shows it in. A new recommendation goes
  first, a new selection or category last.
- **A new selection** isn't on the site until its main button "Zobrazit na webu" is pressed, right
  under the name and only when there is a show in it. Saving the details doesn't change that. What
  isn't on the site says "Není na webu", so nobody looks for it there.
- **Deleting** is kept away from saving and asks first, saying what goes and what stays.
- **State** is said in words; only a failure has a colour (red, with an icon).
- **Bull Board** is a finished app, only dressed: `assets/board.css` maps its variables to our
  tokens, `board-texts.ts` has its Czech texts.

## Keep

- A star on every card and show, a plus on every show and díl, the player always on screen, 15 s
  skips. The queue closes only by its own buttons, on a phone also by the back gesture and Escape.
- First load: fonts are self-hosted and few, `Intl` formatters stay out of the lists (format.ts),
  a button carries one icon.

## Assumed, not asked

Czech only; keep the existing brand colours; keep the features that were there. Two went: titles
that scroll sideways and the programme link on cards.

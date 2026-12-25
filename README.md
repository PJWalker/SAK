# SAK — a local Markdown knowledge base

A personal knowledge base editor that lives in **one HTML file**. Open it in Microsoft Edge, point it at a folder of Markdown files, and it reads and writes them in place. It works fully offline: a Content Security Policy blocks every network request, and the semantic search models are built into the file.

**To use it:** download [`dist/sak.html`](dist/sak.html) and [`dist/sak-models.js`](dist/sak-models.js) into the same folder, double-click `sak.html` to open it in Edge, then choose **Open a folder…**. `sak-models.js` holds the search reranker; without it everything works except re-ranking.

## Features

- **Plain files.** Notes are `.md` files with optional YAML front matter (`title`, `tags`, `aliases`, …). Attachments sit in `attachments/` next to the note. App metadata goes in a hidden `.sak/` folder (semantic index cache, settings, page history, Trash).
- **Two editing modes, both editable.** **WYSIWYG** (Tiptap/ProseMirror) edits formatted text directly, with Markdown shortcuts as you type. **Code** (CodeMirror 6) edits the Markdown source. Ctrl+Shift+E switches between them. Both support task lists, tables, callouts (`> [!tip]`), `==highlights==`, autosave, and `[[` / `#` autocomplete. WYSIWYG writes Markdown back with light escaping, so files stay readable. Front matter is kept as is and edited from the Info panel or in Code mode.
- **Automatic cross-linking.** When a note's title or alias appears in another note, it is underlined automatically in both modes (Ctrl+click opens it, Alt+Enter makes it a real `[[link]]`). The Links panel lists backlinks and *unlinked mentions*, with one-click **Link** / **Link all**. You can also turn on "write mention links into files on save". Add `autolink: false` to a note's front matter to opt it out.
- **Wiki links.** `[[Note]]`, `[[Note|label]]`, `[[Note#Heading]]`, `![[image.png]]`, with autocomplete. Renaming or moving a note updates the links that point to it.
- **Search built for many ways of saying the same thing.** Three retrievers are fused by reciprocal rank: keyword (BM25 with stemming, typo tolerance that grows with word length, prefix and sound-alike matching), [shimmer](https://huggingface.co/minishlab/shimmer) sparse lexical retrieval (beats BM25 on BEIR, under 1 MB), and [blink-8M](https://huggingface.co/minishlab/blink-8M) semantic search (Model2Vec, int8, ~8 MB). All run on the main thread with no WASM or GPU.
- **Vocabulary.** The `Vocabulary.md` note maps the ways people say things to the words your notes use: `- JobSeeker Payment = JSP, Newstart` (all find each other) or `- dole -> JobSeeker Payment` (one way). Every search is expanded through it. Command palette › *Edit vocabulary* creates it with a starter list.
- **Search that learns.** Each note's `phrasings:` front matter lists client phrasings. When a search takes a few tries, or finds a note only by meaning, SAK offers to add the words you used to the note you open. *Search gaps* lists searches that found nothing.
- **Embeds and values.** `![[Note]]`, `![[Note#Heading]]` or `![[Note#^table-id]]` shows part of another note in place. `{{Note#Row}}` or `{{Note#Row > Column}}` shows one table cell, so a rate lives in one table and every note that quotes it stays current. Type `{{` to pick one, or use *Insert a data table*. Mark a table by putting `^table-id` on its own line after it.
- **Low-upkeep review.** Under each title: when the note was last checked, a **Still right** button and **Needs update** (adds `#needs-review`). Notes you open often get a gentle prompt once they're over six months old. The *Review queue* ranks notes by how much you use them and how long since they were checked.
- **Duplicates and tags.** New or imported notes that repeat most of an existing note's wording are flagged, with one-click merge (the old title becomes an alias, so links keep working). The Info panel suggests tags from vocabulary terms in the note and from similar notes.
- **Shared folders.** Per-person data (usage, search log, dismissals, semantic cache) goes in `.sak/<name>.<userId>.json`, so people never overwrite each other's files; SAK reads and merges everyone's.
- **HTML → Markdown distillation.** Pasting rich text or a web page converts it to clean Markdown, and pasted images are saved as attachments. Lines that start with a bullet character (•, ◦, ▪ and so on, as copied from Word, Outlook and PDFs) become Markdown lists, nested by indent, when pasting (plain text too) and when importing. Importing `.html`/`.mht` runs Mozilla Readability first to keep only the main article.
- **Import.** `.mht`/`.mhtml`, `.html` (with local images), Word `.docx`, Markdown and text. A chosen folder keeps its subfolders.
- **No accidental second note.** While you name a new note, existing notes whose title, alias or phrasing has the words you typed are listed under the title. ↓ and Enter (or a click) opens one, and the blank note is removed; an exact match is picked already. Enter with nothing picked keeps the new note.
- **Organise.** File tree with drag-and-drop, inline rename and context menus. Also tags with counts, a quick switcher (Ctrl+P), a command palette (Ctrl+/), a graph view, back/forward buttons (Ctrl+[ / Ctrl+]), light and dark themes, and an outline and properties panel.

- **Links.** Clicking a link opens it in both modes: notes in the same pane, web links in a new browser tab. Middle-click opens a note in a small window with no sidebars. Ctrl+K (or right-click › *Edit link*) creates, edits or removes a link. Hovering a link shows a preview card. `[[Note#Heading]]` autocompletes headings.
- **Column view.** Links open in a column to the right (Miller columns); click a column to edit it. Web links always open in Edge.
- **Context menu.** Right-click in the editor for links, formatting, paragraph styles, inserts, find, and refactoring: *Extract this section to a new note* (leaves a link behind) and *Merge linked note here* (links elsewhere are updated, with Undo).
- **Folder notes.** `Folder/Folder.md` becomes the folder's own note: clicking the folder opens it and it isn't listed separately. Add, remove or convert from the tree's context menu.
- **Find and replace.** Ctrl+F / Ctrl+H in either mode. *Replace in all notes* (Ctrl+Shift+H) previews every match, lets you untick any, and can be undone.
- **Calculations.** Anything live sits in `{{ }}`: `{{= 3ft * 4ft}}` shows `12 ft^2`; a trailing `=` shows the working (`{{= 2 * (3ft + 4ft) =}}`); `{{$rate = $150/hr}}` defines a variable; `{{= {{Rates#Single > Fortnightly}} * 26}}` uses a data-table value; `{{$income = ?}}` is answered while following the note; ` ```calc ` blocks calculate every line (`//` comments). Dollars, units and conversions via bundled math.js.
- **Follow mode.** Any note with a `> [!question]` callout or a task list can be followed step by step during a call: headings are steps, each answer bullet's last link is where it goes, bullets starting with a comparison (`>= 3`, `1–2`) make number questions, `[!success]`/`[!failure]` callouts are outcomes, and a Summary lists the answers to copy. Earlier steps never move; nothing is written to the note. **Flowchart** draws the workflow (Mermaid, bundled gzipped and loaded on first use) with the path taken highlighted; click a step to follow from it. ` ```mermaid ` blocks render as diagrams.
- **Update rates.** Settings › *Update rates…* reads the Word (.docx) version of *A guide to Australian Government payments* (one rates note per payment, matched by section on later imports), saved web pages, or a pasted table, and writes each rates table as a data table in a note in `Rates/`. It previews which figures changed, keeps your own text in those notes, and can be undone. Nothing is downloaded.
- **Clip to SAK bookmarklet.** Settings › *Clip web pages* has a button to drag to Edge's favourites bar. On any page it copies the page (or the selection) as clean Markdown, stripping navigation, ads, styling, tracking parameters, layout tables and web images, with `source`/`imported` front matter. Pasting it into a new note sets the title and front matter. Built from `src/clipper.js` at build time; it runs only on the page and sends nothing.
- **On-device AI (optional).** When Edge's built-in model is on the PC (the Prompt API, `LanguageModel`), SAK uses it in three ways, all pointing into your own notes, never writing answers: (1) a minute after you edit a note, it writes ways a client might ask about it into the note's `phrasings` (shown dashed in Info; remove one and it never comes back; palette › *Write client phrasings…* does every note), so search finds them even on PCs without the model; (2) a search that matches poorly is reworded into policy terms and searched again (*Also searched: …*, results badged *reworded*); (3) opening a search result highlights the passage that answers your search, picked by number from the note's own text. Separately, right-click › *Rewrite* (or the palette) rewrites the selected text with Edge's Rewriter API: as is, shorter, more formal or more casual; one paragraph is rewritten as plain text, a multi-paragraph selection as Markdown, and Ctrl+Z undoes it. The invisible AI watermark (U+200B U+034F U+2060 U+200B) is removed from everything inserted. Settings › General shows whether the model is ready, offers *Download model* when Edge can download it, and greys out options this PC can't use. Without the model nothing changes. Settings › General › *On-device AI* turns it off. Tested with a stand-in model (`tests/e2e/ai.mjs`), not real Edge.
- **Search jumps to the match.** Opening a result scrolls to the matching passage and highlights it until you type.
- **Start screen.** Pinned notes (tree context menu › *Pin to start screen*) and your recent notes.
- **Folding.** Hover a heading to fold its section (WYSIWYG), or use the fold gutter in Code mode; *Fold/Unfold all sections* in the palette.
- **Printing** prints just the note (palette › *Print this note*).
- **Missing pages.** Command palette › *Missing pages* lists links to notes that don't exist, who links to them, and a Create button.
- **Pasting Markdown** text into WYSIWYG formats it.
- **Big folders.** A window shows its note as soon as that one file is read. The rest comes from a cache on this computer (IndexedDB: note texts, links, the keyword index and search codes, checked against file times and sizes) and is brought up to date in the background, in small steps that pause while you type or open a note. With several windows on one folder, one of them watches the folder and builds the indexes and the others share its results. A small ring in the status bar shows while background work runs; hover it to see what.
- **Slow or synced drives.** Writes, reads and renames that fail because a sync client is holding a file are retried for about six seconds before an error shows. A drive that's slow to show our own write never looks like a conflict.
- **Formatting toolbar** under the top bar in WYSIWYG (palette › *Show or hide the formatting bar*; the status bar can be hidden too), with table tools (add/delete rows and columns, header row) while the cursor is in a table.
- **Attachments** folders are hidden from the file list; Settings › *Clean up unused attachments* moves files no note uses to the Trash (with Undo).
- **Presentation.** `text-wrap: pretty` on paragraphs and `balance` on headings; same-width numbers in tables; table header rows stay visible while scrolling, with light row striping; hyphenation (en-AU) only when the text column is narrower than 560 px (columns, pop-ups, small windows); jumps to headings and search hits stop clear of the top bars; Windows' reduced-motion setting turns off slides and flashes.
- **Page history.** A version of a note is saved to `.sak/history/` a minute after editing stops (and when you leave the note). The newest version is kept in full and older ones as line diffs, thinned to every version for an hour, one an hour for a day, one a day for a month, then one a week, capped at about 1 MB per note. The History link under the title (or the palette, or right-click in Files) shows each version's changes, a comparison with now, or the whole text, and can restore one (with Undo). History follows renames.
- **Trash.** Deleted notes, folders and attachments go to `.sak/trash/` with a record of where they came from. Palette › Trash, Settings › Folder or right-click in Files lists them to restore or delete for good; items older than 30 days are removed automatically. Items in an old `.trash/` folder are listed too.
- **Spelling and Style Manual.** Hunspell spelling in Australian English (nspell + dictionary-en-au, bundled) replaces Edge's spell check while it's on; Services Australia terms (`src/terms.js`) are accepted and never flagged by the other checks. `src/style.js` checks Australian Government Style Manual conventions (Latin abbreviations, times, dates, %, amounts, numerals for 2 and above, spans, en dashes, single quotation marks, and/or, &, shall, double spaces, sentence-case headings); palette › *Fix Style Manual issues in this note* applies every fix with one clear answer. Right-click a misspelt word for suggestions or *Add to the dictionary*.
- **Writing helper.** Dotted underlines from [retext](https://github.com/retextjs/retext) plugins run in the page: assuming, simplify, passive, readability and intensify, with syntax-urls so web addresses aren't flagged; links, code, tags and tables are skipped. Hover for why, right-click to apply a suggestion, ignore a word or turn a check off. Settings › Writing sets the checks, the reading age and words never to flag (default: must, may, should). retext-passive only lists irregular participles ("was paid"), so SAK adds a small check for regular ones ("was approved", "is usually processed").
- **Settings** (Ctrl+,): tabs for General (theme, text size, line width, column width, hover previews, bars), Writing, Clipping and Folder (per-folder options). With Edge's *Allow on every visit*, the last folder reopens on load.

Press **F1** in the app for all shortcuts.

## Shared folders

Several people can open the same folder, for example on a network drive:

- **Saves never overwrite blindly.** Before writing, SAK checks that the file still matches what you opened. If someone else changed other lines, the two versions are merged line by line and you see a notice. If you both changed the same lines, your version stays in the note and theirs is kept as `Name (their version <time>).md`, with a banner linking to it.
- **Deleted or moved while you were typing:** your unsaved text is kept as `Name (recovered).md`.
- **Edits SAK makes to other notes** (link updates on rename, "Link all mentions") are applied to the latest text on disk and retried if it changes meanwhile.
- **Changes on disk** are picked up every 20 seconds and when the window regains focus. Notes with no unsaved edits reload automatically.
- **App data is kept per person.** Each browser gets a random id (`localStorage['sak.userId']`), and personal data lives in `.sak/<name>.<id>.json`, for example the semantic index cache. Shared settings are merged key by key. For new data files, use `vault.writeUserMeta` / `readAllUserMeta` (per person, merged on read) or `vault.updateMeta` (read-modify-write), and use `vault.writeNote` / `editNote` / `createFile` for notes.

## Browser support

Edge (or another Chromium browser) is required for the File System Access API. When the file is served from `http://localhost`, a "browser storage" (OPFS) vault is also available. It is hidden on `file://` pages because the browser blocks it there.

## Building

```sh
npm install
npm run build           # writes dist/sak.html + dist/sak-models.js (first run downloads the models from Hugging Face)
npm test                # unit tests
node tests/e2e/smoke.mjs   # end-to-end test in headless Chrome (CHROME=/path/to/chrome)
node tests/e2e/features.mjs   # end-to-end test of search, embeds, review and duplicates
node tests/e2e/shared.mjs  # two tabs editing one vault: merge, conflict copy, recovery
node tests/e2e/ai.mjs     # on-device AI features with a stand-in model
node tests/e2e/editing.mjs  # links, menus, refactoring, folder notes, find/replace, columns, calculations
node tests/e2e/stories.mjs  # user stories: a service desk agent's day (writing, pasting, finding, renaming, sharing, switching folders)
```

`DEV=1 npm run build` makes an unminified build with inline source maps.

### Layout

| Path | What |
| --- | --- |
| `src/main.js` | UI and app logic |
| `src/vault.js` | Folder access (File System Access API / OPFS) |
| `src/notes.js` | Note parsing, link graph, mentions |
| `src/rich.js` | WYSIWYG editor (Tiptap): wiki-link nodes, mention/tag decorations, autocomplete, Markdown escaping |
| `src/editor.js` | Code mode (CodeMirror): autocomplete, mention underlines |
| `src/merge.js` | Three-way merge for concurrent edits |
| `src/search.js`, `src/embed.js`, `src/sparse.js` | Hybrid search: keyword, shimmer sparse, blink-8M dense |
| `src/vocab.js` | Vocabulary note parsing and query expansion |
| `src/embeds.js` | `![[embeds]]`, `{{values}}`, data tables |
| `src/htmlmd.js` | HTML → Markdown (turndown + Readability) and clip clean-up |
| `src/calc.js` | Calculations (math.js) |
| `src/rates.js` | Payment rates import |
| `src/clipper.js` | Clip to SAK bookmarklet (built into a `javascript:` link) |
| `src/refactor.js` | Extract section / merge linked note |
| `src/findreplace.js` | Find and replace matching |
| `src/importers/` | MHT, HTML, DOCX |
| `scripts/prepare-model.mjs` | Downloads (pinned, SHA-256 checked), verifies and packs the two models |

## Licences

The app code is yours to license. Bundled third-party components:

- blink-8M and shimmer models, MinishLab. MIT.
- stemmer, double-metaphone (Titus Wormer): MIT.
- Tiptap, ProseMirror, CodeMirror, marked, turndown, turndown-plugin-gfm, fflate, MiniSearch, js-yaml: MIT. @mozilla/readability, mathjs: Apache-2.0. Tabler Icons (a few icons, inline): MIT. unified, retext and its plugins, nspell: MIT. dictionary-en-au: MIT AND BSD (SCOWL). mammoth: BSD-2-Clause.

# SAK — a local Markdown knowledge base

A personal knowledge base editor that lives in **one HTML file**. Open it in Microsoft Edge, point it at a folder of Markdown files, and it reads and writes them in place. It works fully offline: a Content Security Policy blocks every network request, and the semantic search model and the OneNote converter are built into the file.

**To use it:** download [`dist/sak.html`](dist/sak.html), double-click it to open in Edge, then choose **Open a folder…**.

## Features

- **Plain files.** Notes are `.md` files with optional YAML front matter (`title`, `tags`, `aliases`, …). Attachments sit in `attachments/` next to the note. App metadata goes in a hidden `.sak/` folder (semantic index cache, settings). Deleted items move to `.trash/`.
- **Two editing modes, both editable.** **WYSIWYG** (Tiptap/ProseMirror) edits formatted text directly, with Markdown shortcuts as you type. **Code** (CodeMirror 6) edits the Markdown source. Ctrl+Shift+E switches between them. Both support task lists, tables, callouts (`> [!tip]`), `==highlights==`, autosave, and `[[` / `#` autocomplete. WYSIWYG writes Markdown back with light escaping, so files stay readable. Front matter is kept as is and edited from the Info panel or in Code mode.
- **Automatic cross-linking.** When a note's title or alias appears in another note, it is underlined automatically in both modes (Ctrl+click opens it, Alt+Enter makes it a real `[[link]]`). The Links panel lists backlinks and *unlinked mentions*, with one-click **Link** / **Link all**. You can also turn on "write mention links into files on save". Add `autolink: false` to a note's front matter to opt it out.
- **Wiki links.** `[[Note]]`, `[[Note|label]]`, `[[Note#Heading]]`, `![[image.png]]`, with autocomplete. Renaming or moving a note updates the links that point to it.
- **Search.** Hybrid keyword (BM25 with typo tolerance) and semantic search, plus a **Related** panel. The semantic model is [potion-base-8M](https://huggingface.co/minishlab/potion-base-8M) (Model2Vec, MIT), stored as int8 in the HTML file (~7.9 MB). It embeds a note in microseconds on the main thread, with no WASM or GPU.
- **HTML → Markdown distillation.** Pasting rich text or a web page converts it to clean Markdown, and pasted images are saved as attachments. **Clip** (or importing `.html`/`.mht`) runs Mozilla Readability first to keep only the main article.
- **Import.** OneNote `.one` sections, `.onepkg` packages, notebook folders, and OneDrive `.zip` downloads, plus `.mht`/`.mhtml`, `.html` (with local images), Word `.docx`, Markdown and text. Zips are unpacked. Notebook/section structure becomes folders, and page dates go into front matter. To-do tags become task lists, ink becomes SVG images, embedded files and images become attachments, and links between OneNote pages become `[[wiki links]]`.
- **Organise.** File tree with drag-and-drop, inline rename and context menus. Also tags with counts, a quick switcher (Ctrl+P), a command palette (Ctrl+K), a daily journal (Ctrl+Shift+D), a graph view, back/forward history, light and dark themes, and an outline and properties panel.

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
npm run build:onenote   # needs Rust + wasm-pack; builds the OneNote converter to build/onenote
npm run build           # writes dist/sak.html (also prepares build/model.bin)
npm test                # unit tests
node tests/e2e/smoke.mjs   # end-to-end test in headless Chrome (CHROME=/path/to/chrome)
node tests/e2e/shared.mjs  # two tabs editing one vault: merge, conflict copy, recovery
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
| `src/search.js`, `src/embed.js` | Hybrid search, Model2Vec embeddings |
| `src/htmlmd.js` | HTML → Markdown (turndown + Readability) |
| `src/importers/` | OneNote (worker + WASM), MHT, HTML, DOCX, zip |
| `third_party/onenote-converter/` | Joplin's OneNote parser/renderer (Rust, MPL-2.0), patched to use an in-memory file system in the browser |
| `scripts/prepare-model.mjs` | Verifies and quantises the embedding model |

## Licences

The app code is yours to license. Bundled third-party components:

- OneNote converter: `@joplin/onenote-converter`, based on `onenote.rs` / `one2html` by Markus Siemens. MPL-2.0. The source, including the SAK patch in `parser-utils/node_functions.js` and `wasm_driver.rs`, is in `third_party/onenote-converter/`.
- potion-base-8M embedding model, MinishLab. MIT.
- Tiptap, ProseMirror, CodeMirror, marked, turndown, turndown-plugin-gfm, fflate, MiniSearch, js-yaml: MIT. @mozilla/readability: Apache-2.0. mammoth: BSD-2-Clause.

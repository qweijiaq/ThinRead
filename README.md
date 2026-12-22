<p align="center">
  <img src="docs/assets/banner.svg" alt="ThinRead — read a book down to what you can publish" width="100%">
</p>

<h1 align="center">ThinRead</h1>

<p align="center">
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-2ea44f"></a>
  <a href="#build-from-source"><img alt="platform" src="https://img.shields.io/badge/platform-macOS-lightgrey"></a>
  <a href="https://github.com/qweijiaq/ThinRead/releases"><img alt="release" src="https://img.shields.io/github/v/release/qweijiaq/ThinRead?label=release"></a>
  <a href="https://github.com/qweijiaq/ThinRead/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/qweijiaq/ThinRead/actions/workflows/ci.yml/badge.svg"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="https://thinread.weijia.asia/">Website</a> · <a href="docs/user-manual.md">Manual</a> · <a href="docs/user-manual.pdf">PDF</a> · <a href="docs/user-manual.html">HTML</a> · <a href="https://github.com/qweijiaq/ThinRead/releases">Releases</a>
</p>

**ThinRead is a local-first reading and writing app.** Pick up a book where you left off, save a passage, and bring it into your draft. Optional AI tools turn a chapter into an editable draft and cards linked to the text.

[Download for Apple Silicon Macs](https://github.com/qweijiaq/ThinRead/releases/latest) · [User manual (Chinese)](docs/user-manual.md)

![Home and cover shelf](docs/features/01-library.png)

## From reading to writing

1. **Start with a book.** Try the sample, paste text, or import a file. Right-click a cover to add a favorite, change reading status, or make a plan.
2. **Read a chapter.** Focus hides the surrounding panels. Deep reading brings chapter notes alongside the text. Select a passage and open More to save an excerpt, ask for an example, or get a quiz question.
3. **Revisit your notes.** Browse cards, follow the timeline, or group notes by book. Open a daily review to return to its source.
4. **Write alongside the original.** Generate or merge a draft in Compose, choose Write alongside, insert notes at the cursor, and save a new version.

![Reader and chapter notes](docs/features/02-reader.png)

Books and notes stay on your device. Demo mode needs no API key. Online AI requests send relevant material to your chosen provider. Built with Electron, React, and TypeScript. MIT licensed.

---

## Why "thin" reading

Finish a book and three things usually survive: **what the author actually claimed**, **which concepts hold that claim up**, and **how it relates to what else you've read**.

Mainstream tools each solve half of that. Highlight tools nail capture, but the output is still fragments that need a second pass. Note tools nail storage, but cross-book links are manual. Q&A tools nail retrieval, but the answer evaporates once you close the tab.

ThinRead inverts the order: **define the artifact first, then work backwards to the reading process.**

- The artifact is a publishable draft, so condensing is not summarization — it is a rewrite organized around claims.
- The artifact must be reusable, so cards are distilled from the condensed draft, never sprayed out of the raw text.
- The artifact must be connectable, so cross-book linking runs on local embeddings instead of uploading your notes.

The pipeline is enforced: **condense → cards → bounded extension**, no skipping. Skip a stage and you are back to "summary plus a pile of highlights", which is the thing this app exists to avoid.

---

## Three core capabilities

**Condense into a draft**
Not a page-by-page summary. The model identifies every place the author makes a claim, separates claims from evidence and filler, and rewrites the chapter around that structure. Compression is decided by content density, targeting at most half the original length. The result is editable, re-runnable, and exports to Markdown / HTML / PDF.

**Core cards**
Cards are distilled from the condensed draft and scale with its length rather than the original's (roughly 3–6 per 1,000 characters, capped at 80 as a safety limit). Every card states the point, its role in the chapter, and a verbatim citation that must be findable in the chapter. No citation, no card — the model is never allowed to pass its own paraphrase off as the author's words.

**Cross-book knowledge graph**
Note titles, tags, and bodies are embedded locally with BGE-small-zh and cached. Related notes from other books surface as margin echoes, a concept map, a character graph, and chapter-scoped Q&A — turning "what did this book say" into "how does it connect to what I've read".

---

## Product tour

| Library | Reading & notes | AI workbench |
| --- | --- | --- |
| ![Library](docs/features/01-library.png) | ![Reader](docs/features/02-reader.png) | ![Workbench](docs/features/03-lab.png) |

| Book composition | Share cards | Social carousel |
| --- | --- | --- |
| ![Compose](docs/features/04-compose.png) | ![Share](docs/features/05-share.png) | ![Carousel](docs/features/06-xhs.png) |

| Reading statistics | Character graph | Listening & podcast |
| --- | --- | --- |
| ![Stats](docs/features/07-stats.png) | ![Character graph](docs/features/11-relation.png) | ![Listening](docs/features/12-listen.png) |

| Notes library | Concept map | Themes & night mode |
| --- | --- | --- |
| ![Notes library](docs/features/09-notes-library.png) | ![Concept map](docs/features/10-knowledge-map.png) | ![Night reading](docs/features/14-night.png) |

More screens, import, search, and layout: [feature gallery](docs/features/README.md). The [manual](docs/user-manual.md) covers every workflow in detail.

---

## Engineering

The product promises two things — local-first data and verifiable citations. Both are architectural constraints, not marketing copy.

### The data boundary is architecture, not a privacy statement

Parsing, storage, retrieval, and rendering all happen on-device. There are exactly two outbound paths: a model call you explicitly trigger, and the one-time ~23 MB quantized embedding model download.

- Books, chapters, notes, and generation history live in local SQLite
- API keys are encrypted in the system keychain; if the keychain is unavailable they fall back to a `0600` file and Settings explicitly says the key is stored in plain text
- Embeddings are computed locally; note content never leaves the machine
- AI traces record step, model, latency, tokens, and errors — never bodies or prompts

### A reliability layer around model output

Model output is untrusted, so every generated artifact passes a verification gate.

- **Citation verification** — quoted text must match whole sentences at sentence boundaries in the chapter; otherwise it is marked unverified
- **Content integrity** — formatting results are diffed against "original minus removed segments"; over-editing rejects the whole run
- **Structured output normalization** — lenient streaming parse, field/type normalization, then a plain-text JSON fallback
- **No half-written state** — zod validates before writes; invalid payloads are rejected rather than clobbering good notes
- **Reversible** — formatting is stored separately in `formatted_html`; the original HTML is never destroyed

### Data integrity

- Ordered SQLite migrations via `PRAGMA user_version`, applied in a transaction with rollback on failure
- `settings.json` is replaced atomically via temp file + rename; a corrupt file is kept as `.corrupt-<timestamp>` and surfaced in the UI instead of being silently reset
- Notes are validated on read too: malformed enums degrade to safe values, corrupt JSON is skipped and counted, and the count is included in diagnostics so one bad row cannot lock a chapter
- 30-day recycle bins for books, chapters, notes, and generated artifacts
- Automatic backups before merge, split, reparse, or delete; book files are content-hash deduplicated across backups

### Performance and cost

- Condensing runs concurrently across sections (up to 6-way in standard/fast, 4-way in deep); claim audit and card extraction run in parallel
- Results are cached for 14 days by content hash across chapter + model + quality tier — cache hits cost 0 tokens
- Condensing checkpoints per chunk: a resumed run only re-pays for the chunks that actually failed
- Deep mode reuses a 24k-character source prefix (explicit Anthropic `cache_control`; automatic prefix caching on OpenAI-compatible endpoints)
- Short chapters, low compression ratios, and small card sets skip the stages that would not pay off
- The full-text index is cached to `search-index.json.gz` and loaded directly when signatures are unchanged
- Generated snapshots are pruned to the latest 30 per tool + scope; favorites and the current version are never pruned
- Failed model requests retry with exponential backoff, only for recoverable errors such as 429, 5xx, and timeouts

### Verification

- 580 regression tests covering highlight parsing, OCR chaptering, publishing bundles, publication ledgers, classification, relation graphs, full-text index, backup/restore, schema validation, merge data safety, import reproducibility, and migrations
- Offline AI quality gates run inside the fixed suite — citation pass rate, cards per 1000 characters, listy-output rate, and fallback rate have committed thresholds, plus dedicated offline evals for translation, formatting, and composition; README numbers are checked against the code constants they cite
- Headless Electron smoke tests for library, search, selection actions, TTS, note editing, maps, import, and pagination
- Storybook pixel baselines with CI diffing — layout drift fails the build
- axe-core injected into UI smoke tests, scanning WCAG 2A/2AA critical/serious issues
- CI runs without an API key: record real model responses once, replay them afterwards
- `pnpm verify:static` runs six structural guards in CI: module boundaries (no renderer imports of Electron or Node built-ins), capability manifests, doc inventory, module-scope `t()` calls, IPC schema coverage, and a ban on raw `BEGIN`/`COMMIT` outside `withTransaction()` — the classes of defect that review kept finding by hand

---

## How it differs

| | ThinRead | Readwise Reader | Obsidian | NotebookLM |
|---|---|---|---|---|
| Core focus | Turn books into publishable drafts, cards, and cross-book links | Capture, read, and review highlights | General bidirectional-link knowledge base | Q&A, summaries, and audio over a corpus |
| Output per book | Draft, core cards, Q&A, share cards / PDF | Highlights, notes, reviews | Notes, links, plugins | Answers, summaries, audio |
| Cross-book | Local semantic echoes + concept map + character graph | Mostly tags and reviews | Manual links or plugins | Mostly within the current corpus |
| Data location | Local SQLite + files | Cloud | Local files | Cloud |
| Best for | Deep reading of nonfiction that continues into writing | High-volume capture and review | Maintaining your own knowledge system | Quickly understanding a set of sources |

This is a positioning difference, not a feature checklist. ThinRead does not replace your reader and does not try to be a full knowledge base. It focuses on one question: **after finishing this chapter, what reusable thing is left?**

---

## For platforms and developer programs

ThinRead is a shipped independent product with a full feature surface and real engineering constraints — not a prototype. If you run a developer program, model platform, or app distribution platform, here is the integration surface you can actually evaluate.

**What already exists**

- A complete loop: import → read → condense → cards → compose → share / export
- A clear local/cloud boundary: which capabilities must stay on-device and which can be hosted is already separated in the architecture
- A replaceable model layer: OpenAI-compatible endpoints plus native Anthropic and Qwen TTS, with 13 built-in presets (12 providers plus demo)
- An engineering baseline: typecheck, 580 regression tests, renderer and PDF smoke tests, pixel baselines, accessibility scans, and key-free AI record/replay
- Genuine long-tail inputs: a 392-page PDF, scanned-page OCR, code-block reconstruction, multilingual typesetting — not a toy dataset

**Honest porting assessment**

- Reusable: the React renderer, prompt and three-stage generation pipeline, card and citation verification logic, share and export rendering
- Needs rewriting: the Electron main process, SQLite storage, filesystem access and OCR, `printToPDF`
- Conclusion: this is not "wire up an SDK". It is a platform port. Any partnership should be scoped that way, not estimated as "publish an app".

**What a partnership could look like**

- Platform side: runtime, managed storage, persistent memory, and a distribution channel
- Project side: a real, deeply-used AI application brought onto the platform, serving as a case study for a hybrid "local-first + cloud capability" architecture
- Metrics both sides can verify: real usage, retention, per-chapter generation cost, citation pass rate

**Contact**: GitHub Issues, or the contact details on the [website](website/).

---

## Quick start

Requires Node >= 22 and pnpm 10+:

```bash
pnpm install
pnpm dev
```

Choose **Try a sample book** on the empty shelf. Open a chapter and condense it in demo mode without an API key. You can open the guided tour from Settings at any time.

No book handy? Import [samples/sample.epub](samples/sample.epub) (a two-chapter sample). To use a real model, see [Connecting a model](#connecting-a-model).

> macOS builds are published on [Releases](https://github.com/qweijiaq/ThinRead/releases). They are unsigned and not notarized. On first launch, right-click the app in Finder and choose **Open**; double-clicking is blocked by Gatekeeper.

**First run path**: import a book → open a chapter → **✦ Condense this chapter** → review the core cards → **Compose**. Each finished step leaves a **Next step** bar with one primary action and up to two alternatives; closing it hides it for that book at that stage only.

**Vocabulary**: **condense** = rewrite a chapter into a publishable article; **card** = a point distilled from the condensed draft; **compose** = merge every condensed chapter into one long-form piece; **AI workbench** = the page of one-shot AI tools; **echo** = a semantically related note from another book. Titles with a dashed question mark explain the term on hover or keyboard focus (Esc closes it).

**Compact mode** is on by default and keeps only reading, condensing, cards, and composition in the top bar; **More** exposes the AI library, concept map, and AI workbench without leaving the page. Turn it off in settings for the full bar.

**Who it is for**: people reading nonfiction, history, and research material who want a book to become an article, a set of cards, or shareable content; people with an existing library who want cross-book connections back; people who prefer their data on-device and their own model keys.

**Who it is not for**: people who want a plain reader with no AI; people who need mobile or real-time collaboration; people unwilling to configure an API key or a local model. Only macOS is verified today.

---

## Build from source

If the Electron binary download is slow, set a mirror first:

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm install
```

pnpm 10+ blocks dependency build scripts by default; `pnpm-workspace.yaml` already allows `electron` and `esbuild`.

Production build:

```bash
pnpm build
pnpm start
```

Packaging:

```bash
pnpm run pack      # unsigned app directory for the current platform
pnpm dist:mac      # macOS dmg + zip (unsigned, unnotarized)
pnpm dist:win      # Windows NSIS installer
pnpm dist:linux    # Linux AppImage
pnpm dist:all      # build all three platforms (run on each OS or in a CI matrix)
```

Artifacts land in `release/`. Pushing a `v*` tag triggers `.github/workflows/release.yml`, which builds macOS artifacts only.

---

## Connecting a model

Settings → pick a provider → fill in Base URL, model, and API key → **Test connection** → **Save**. The provider picker marks recommended ones (DeepSeek and Zhipu GLM as top picks for direct access from mainland China, Moonshot and Anthropic as recommended) and states the three steps inline; the key page is a clickable link with a copy button. The model field suggests candidates per provider; once a key is set you can **Refresh models** and pick from a searchable list, or paste any model ID. Testing alone does not save — press save after it succeeds.

Presets include DeepSeek, Zhipu GLM, Anthropic, OpenAI, Moonshot, Alibaba Cloud Bailian, OpenRouter, OpenCode Zen / Console, OpenCode Go, OpenDesign Cloud, local Ollama, and local LM Studio. Any OpenAI-compatible endpoint also works. Keys are encrypted in the system keychain, falling back to a `0600` file.

You can assign separate models to condensing, composition, and the workbench, and choose a fast / standard / deep quality tier. A monthly AI budget can also be set: estimated from your model prices, new generation requests are rejected once the cap is reached, while existing content and local features keep working.

---

## Features

> This is the mainline. For per-feature behavior, edge cases, and failure handling, see the [manual](docs/user-manual.md).

### Import and parsing

- **Ebooks**: EPUB / PDF / MOBI / AZW3. EPUB keeps chapter structure, layout, and images; MOBI reads its TOC and chapters; DRM-protected files fail with a clear error. The ordinary import area comes first; scanned and complex-PDF options stay collapsed under "Scanned / complex PDF enhancement (optional)" so nobody thinks Python must be installed before importing a plain EPUB.
- **PDF**: chapters come from the bookmark outline first, then from page-top `Chapter` / `Part` / `第 N 章` headings, and only then from page grouping. Pages with figures get layout previews.
- **Deep parsing**: optional Docling pass for complex PDFs, preserving layout, tables, and figures, and reconstructing code-block line breaks and indentation from coordinates.
- **Vision parsing**: render scans or chart-heavy PDFs page by page for a vision model on macOS, Windows, and Linux; pages run in batches of 120 and merge into one book, with progress and cancellation under the same import. Tables and formulas are indexed and become tagged, editable notes after import.
- **Scanned PDFs**: macOS PDFKit rendering plus per-page Vision OCR, with a page range, up to 300 pages per run, handled by the background task center.
- **Documents and web**: DOCX / HTML / Markdown / TXT keep heading hierarchy and split into chapters automatically; web pages are stripped of navigation and ads, with images inlined locally.
- **Highlights**: Readwise CSV, Kindle `My Clippings.txt`, and WeChat Reading exports. Each highlight becomes a highlight note, preserving tags and comments.
- **OPDS catalogs**: browse an OPDS 1.x catalog with pagination, Basic Auth, and OpenSearch search, then import EPUB / PDF entries in one click.
- **Automatic cleanup**: local rules hide covers, copyright pages, TOCs, ads, indexes, and garbled pages, all reversible. Import itself never calls a model.
- **Readable errors**: network and auth failures from the main process (connection refused, invalid key 401, rate limit 429, provider 5xx) are mapped to one plain-language, actionable sentence; raw IPC error strings never reach the UI.

### Reading and formatting

- **Editorial typography**: serif body and headings, ~1.86 line height, pine green accent, and complete styling for quotes, inline code, code blocks, tables, and images. Five themes (pine / paper / white / warm / night), applied app-wide.
- **Direct body editing**: edit the current chapter and remove noise; saves back to `formatted_html` and strips reader-only buttons and syntax-highlight wrappers.
- **AI formatting**: one click removes ads, promos, duplicate headings, page watermarks, and garbled text, and normalizes heading, paragraph, quote, and list hierarchy. Every removal lists a reason and the original fragment; each can be kept individually, or the whole run reverted.
- **Code block tools**: review conventions and error characters, one-click fix for definite errors, comment out prose that leaked into a code block using the language's own comment marker, and have the model explain code inline.
- **Image understanding**: a vision model inserts 2–6 sentences into the body. It tries the current model first and, only on an explicit image-capability error, auto-selects another configured vision model — cheapest first.
- **Layout preferences**: font, size, leading, paragraph spacing, first-line indent, and measure are stored per book as structured config applied through CSS variables. The model never emits arbitrary CSS.
- **PDF annotations**: in the original-layout PDF viewer, drag a region to highlight it, with yellow / green / blue colors and a note. Annotations are stored per book and page and survive reopening. The toolbar's annotation list shows every annotation in the book, jumps to its page, and can save an annotation as a note.
- **Annotate while reading**: selecting text surfaces the five most-used actions (highlight, underline, ask AI, AI margin note, share); strikethrough, clear, read aloud, and copy move under **More** in the same bar. Chapter-head buttons collapse the same way, and **Listen** is a single dropdown — "listen" reads the chapter sentence by sentence, "podcast" turns it into a two-host dialogue.

### Condensing, cards, and Q&A

- **Three-stage pipeline**: condense → cards → bounded extension, in order. The panel reports original length, draft length, ratio, sections, cards, extensions, audit addenda, rejected material, and elapsed time.
- **Claim audit**: card extraction also checks for missed claims. The audit now runs in batches over the whole chapter — a leading evidence window plus capped tail windows for long chapters — instead of stopping at a prefix, and the report flags any stretch still left uncovered. Results go into an addendum and never leak back into the publishable draft.
- **Ask this chapter**: answers are grounded only in the current chapter, its condensed draft, and its cards. Citations jump back to the source text. Socratic mode asks first, then follows up on your answer.
- **Condense again anytime**: the draft header keeps a **Condense again** action once a chapter has a draft. It asks for confirmation first — the model is called again and costs money, and the current draft is replaced.
- **Next step bar**: after a chapter condenses, after a book composes, and when a finished book is opened, one line suggests the next action (one primary plus up to two alternatives). Closing it hides it for that book at that stage, so the same hint never reappears after the work has moved on.
- **Margin echoes**: semantically related notes from other books appear while reading, opening into a side-by-side comparison view.
- **Explain it back**: a Feynman self-test where you explain the chapter in your own words and the model reports what you covered, missed, or misread.
- **Model comparison**: re-run a chapter with a different model, saved as an independent snapshot with an inline diff. The current notes are never overwritten.

### Concept map and workbench

- **Concept map**: books and tag-concepts as nodes, edges from co-occurrence, cross-book concepts flagged separately. Filter, search, persist node positions, export Mermaid or PNG.
- **Character graph**: local full-text scan proposes name candidates, then a two-step model pass extracts nodes and relations. Aliases merge automatically, chapters are annotated, and inverse relations are labeled directionally.
- **AI workbench**: 19 tools across research, deep reading, learning, and organizing — library-wide research, author roundtable, cross-book synthesis, argument map, adaptive quizzes, concept merge, card dedupe. Three intent cards at the top route by goal first — "turn a chapter into an article", "make a share image", "listen as a podcast" — each selecting an existing tool, so nobody has to pick from 19 nouns. A top "Frequently used" group then surfaces five common entries without hiding the rest.
- **Cost before and after**: chat, quizzes, and share-copy optimization run a session-budget preflight before the first paid call and print "session cost" (¥ plus call count, or "unpriced") when the step finishes. Composition shows a ¥ range next to the request count, and a failed task retries inline or opens model settings from the row.
- **Background jobs**: whole-book generation and formatting run in a task center persisted to SQLite. After a restart they resume as "paused", so finished chapters are never redone.

### Composition, sharing, and export

- **Book composition**: fill in missing chapters, then merge, dedupe, add framing and transitions, and run a final de-AI pass. Choose concise or full, and a stance from restrained to opinionated. A whole-book outline and term sheet are drafted first and injected into every batch, followed by a light consistency pass; quoted lines in the finished draft get a deterministic re-check against card evidence.
- **Paragraph rewrite**: select a paragraph, have the model rewrite only that paragraph, review an inline diff before applying.
- **Draft versions**: every merge is a version you can review, branch from, or restore. Model-comparison runs are stored in their own scope, so a comparison never replaces the current draft or crowds it out of the history list.
- **Export**: copy full text, `.md`, a self-contained `.html` share page, or a print-ready A4 PDF.
- **Share-page illustrations**: before exporting the HTML share page, pick images from the book (thumbnail grid, grouped by chapter, reorderable). Each is downscaled to a ≤1600 px long edge — transparent PNGs stay PNG, everything else becomes WebP q80, animated GIF/SVG/AVIF pass through untouched — and inlined under a size budget (1/3/5/10 MB, 3 MB by default; over budget is blocked with a prompt to trim or raise it).
- **Publishing bundle**: `index.html`, `cover.png` (also a 1200×630 OG image), `metadata.json`, BibTeX/RIS/APA citation files, optional `notes.md`, zipped and ready for any static host.
- **Publication ledger**: record every publication of a draft — platform chips (WeChat, Zhihu, Xiaohongshu, Jike, Douban, Bilibili, blog, newsletter, the podcast platforms, plus a custom "other"), an http/https link, a date, and a note; a draft can carry many entries. Series numbering with a target date surfaces an overdue badge, the stats page gains an output section (adopted drafts, publication counts, platform distribution), and hard-deleting a piece of content takes its ledger rows with it.
- **Share cards**: quote, knowledge, condensed-chapter, whole-book, long-image, and milestone layouts; paper, ink, and moss themes; rendered locally on Canvas.
- **Social carousel**: a set of 3:4 post images with an auto-generated cover and closing page, with a "top 3 only" mode; the coverage cross-check paginates through books of any chapter count instead of stopping at a hard cut.

### Library, search, and data

- **Global search**: `⌘K` / `Ctrl+K` across titles, chapter bodies, and notes. Keyword inverted index returns first, local semantic search follows, fused with RRF.
- **Notes library**: filter by book, type, tag, and color; the audit view shows AI/human edits, citation verification status, and chapter coverage; export a Markdown folder with YAML frontmatter for Obsidian or Notion. Cards can be colored red / yellow / green / blue, filtered by color, or auto-colored by type without overwriting manual colors.
- **Note linking**: `[[Note title]]` references, automatic backlinks, and same-book / cross-book related notes.
- **Continue reading**: Home shows a continue card that jumps back to your last chapter. **Shelf status**: mark each book as to read / reading / finished / archived, filter the shelf by status with counts, and change it from the card. New imports start as to read and become reading when you open a chapter.
- **Zero-config listening**: without a Qwen TTS key, ThinRead falls back to built-in macOS voices synthesized entirely on-device at no cost; with a key it still uses Qwen, with the same voices and cost estimates.
- **Two-person podcast**: one click in the reader turns the current chapter into an A/B dialogue episode; "podcast the whole book" queues chapters through the task center — a failed chapter is logged and the queue moves on, cancelling keeps every finished episode, and episodes play as a playlist with MP3 export (export bytes move through staged files, not base64 across processes). Scripts are editable and a single dialogue turn can be regenerated while the rest reuses its audio cache; every save is a version snapshot. Exported episodes can record a publication in the ledger directly.
- **Reading data**: time tracking, daily goals, streaks, 7/30/100-day milestone badges, a 90 / 180 / 365-day reading heatmap, monthly and yearly stats, weekly reviews, CSV export, plus note quality, citation pass rate, and an output section fed by the publication ledger.
- **Year in review**: the stats page builds a yearly report for any year with data — 6–9 fixed 1080×1440 cards (cover, book list, time, knowledge, output, quotes, closing) assembled entirely on-device from local stats, deterministic for the same input (fixed seed, no model calls by default); an optional one-line AI summary can be toggled on with its cost spelled out beforehand.
- **Backup and restore**: manual and automatic backups, whole-library export/import, app lock, and a diagnostics bundle.
- **Folder sync**: pick an iCloud Drive / Dropbox / NAS folder, push a full-library snapshot, and restore it on another device. Snapshots include the book files themselves, so restoring on another device does not lose books; this makes them larger than local backups. An optional passphrase encrypts the snapshot with AES-256-GCM into a `.thinsync` file; the passphrase is never stored. Besides a full restore, you can merge only the newer notes, PDF annotations, bookmarks, reading positions, reading statistics, reading plans, and weekly reviews from a snapshot into the current library without overwriting local content. Books that do not exist locally are imported with their chapters and book files. No self-hosted server; the current state is backed up before restoring.
- **WebDAV sync**: point at Nextcloud, Nutstore, or Synology, push full-library or compact notes-only snapshots, auto-push notes once a day, check the remote on startup, and compare note / annotation / bookmark / position counts before merging or restoring. Notes-only snapshots can be merged but not used for a full restore.

---

## Where the data lives

macOS: `~/Library/Application Support/reading-notes/`

| Path | Contents |
| --- | --- |
| `reading-notes.db` | SQLite: books, chapters, notes, embeddings, generation snapshots, publication ledger |
| `books/<id>/source.epub\|pdf` | Original imported files |
| `settings.json` | Model config and encrypted keys |
| `backups/` | Manual/automatic backup zips, book files deduplicated by content hash |
| `ai-traces/` | Daily AI step JSONL — metadata only, never bodies |
| `notes-cache/`, `tts-cache/` | Content, formatting segment, and TTS caches, safe to delete |
| `search-index.json.gz` | Full-text inverted index cache |
| `models/` | BGE-small-zh quantized model cache (~23 MB) |

---

## Project layout

```text
electron/
  main.ts             Main process, windows, dev verification modes
  ipc.ts              IPC contract between renderer and main
  ipc/extras.ts       Shelf status, stats, sync, and PDF annotation IPC
  ipc/parse.ts        Zod boundary validation for IPC arguments
  db.ts               SQLite entry, versioned migrations, content apply/undo
  db-books.ts         Books, chapters, formatting, translation and trash
  db-notes.ts         Notes, cards, notes library, embeddings and note trash
  db-content.ts       Generated-content library and AI artifact versions
  db-reading.ts       Reading positions, stats, plans, bookmarks, OCR and reader marks
  db-health.ts        Read-time corruption counters and diagnostics
  db-pdf.ts           PDF annotation CRUD
  db-publish.ts       Publication ledger and series settings
  db-merge.ts         Merge notes, annotations, and bookmarks from a snapshot
  sync.ts             Folder snapshot push, restore, and merge
  sync-crypto.ts      AES-256-GCM encryption for sync snapshots
  pdf.ts              Electron printToPDF: share-page HTML -> A4 PDF
  image-compress.ts   Share-page illustration candidates and compression
  eval-metrics.ts     Offline AI quality metrics and thresholds
  import.ts           Parse, auto-clean, and persist a book
  settings.ts         Local model config and key storage
  html.ts             HTML sanitizing, text extraction, image placeholders
  ai/provider.ts      AI SDK provider construction
  ai/notes.ts         Condense, claim audit, core cards, bounded extension
  ai/format.ts        AI formatting: structured output, removal audit, integrity check
  ai/tutor.ts         Chapter Q&A, Socratic follow-ups, Feynman evaluation
  ai/lab.ts           Workbench: research, roundtable, synthesis, arguments, quizzes, graphs
  ai/book-compose.ts  Book composition: grouped rewrite, polish, de-AI pass, assembly
  ai/code-assist.ts   Code review / fix / explain
  ai/trace.ts         AI step JSONL traces: latency, tokens, model, errors
  semantic.ts         Local embeddings, incremental index, cross-book related notes
  knowledge-map.ts    Concept map: book/concept nodes, co-occurrence and ownership edges
  backup.ts           Snapshots, book/settings packaging, automatic backup and restore
  parsers/            EPUB / MOBI / PDF / Docling / OCR / highlights / web
shared/
  types.ts            Shared types and provider presets
  schemas.ts          Zod runtime schemas: AI notes, notes, graphs, quizzes
src/
  App.tsx             App state and flow orchestration
  components/         Library, reader, notes, compose, share, content library, echo, TTS, maps, workbench
  lib/                Share cards, carousel, publication tracking, year report, Mermaid, blog export, search, links
  stories/            Storybook isolation and theme decorators
```

---

## Design decisions

1. **Notes are block-level, not one overwritable Markdown blob.** Each note records its source, author (AI / human), whether it was hand-edited, and the quoted source. That is the precondition for "AI generates" and "the reader edits" to coexist.
2. **Chapters carry provenance and part membership.** Each chapter records classification, visibility, whether a rule or the model decided it, and which part it belongs to.
3. **TOC pages stay whole.** Only true chapter-level headings split, so table-of-contents entries never leak into the chapter list.
4. **Condense first, then cards, then extension.** Cards are distilled from the condensed draft at its own length, never sprayed from the source — no card walls.
5. **Citations must be verifiable.** The worst failure in reading notes is not a bland summary; it is an invented quotation.
6. **Linking has three layers.** Explicit `[[title]]`, automatic backlinks, and local-embedding related notes within and across books.
7. **AI formatting only touches the display layer.** Results live in `formatted_html`; the original is never destroyed, and style preferences stay structured.
8. **Local-first.** Parsing, storage, and retrieval all run on-device; note content never leaves the machine.
9. **Draft and provenance are separated.** Rejected material and audit addenda belong to the report, never to the exported body.
10. **Cross-book links use local embeddings.** If the model is missing, tag matching takes over so the UI never goes blank.
11. **In-reader AI has boundaries.** Q&A and self-tests use only the current chapter, its draft, and its cards; unmatched quotes are marked unverified.
12. **The concept map is navigation, not ontology.** Edges mean co-occurrence or shared book, not a formal definitional relationship.
13. **The workbench is an orchestration layer, not a new source of truth.** Every output is a draft, and citations still need checking against the source.
14. **Composition is not concatenation.** Short books get a single final pass; long books are rewritten in ~12k-character groups before a whole-book review.
15. **Generated content is a first-class asset.** Every run has provenance, status, and versions; the content library retrieves, applies, and cleans up.

---

## Development and verification

```bash
pnpm verify                    # typecheck + tests + renderer build + all static guards
pnpm verify:static             # module boundaries, capabilities, docs, i18n scope, IPC schemas
pnpm typecheck                 # renderer + main-process typecheck
pnpm build                     # esbuild main process + vite renderer
pnpm test                      # fixed regression suite
pnpm test:ui                   # headless Electron smoke tests across main screens
pnpm test:ui:pdf               # PDF original-layout viewer, paging, zoom
pnpm test:packaged             # smoke test a packaged .app under release/mac-*
pnpm test:e2e                  # optional: real model run of condense + compose + podcast
pnpm eval:real                 # optional: quality eval on 3 fixed chapters
node_modules/.bin/electron . --smoke-test
```

AI record / replay for key-free CI:

```bash
THINREAD_AI_RECORD_DIR=/tmp/ai-fixtures pnpm eval:real   # record
THINREAD_AI_REPLAY_DIR=/tmp/ai-fixtures pnpm test        # replay
```

UI verification via dev flags:

```bash
node_modules/.bin/electron . --data-dir=/tmp/rn-demo --seed-demo --open-first \
  --screenshot=/tmp/reading-notes.png
```

Storybook isolation and pixel baselines:

```bash
pnpm storybook
pnpm capture:storybook
pnpm capture:storybook -- --check
```

---

## Known limitations

- macOS is the primary verified platform. Windows and Linux build scripts exist, but OCR and PDF figure previews still depend on macOS Vision and fail with a clear message elsewhere.
- Builds are unsigned and unnotarized; on first launch, right-click the app in Finder and choose **Open**, or allow it manually in System Settings.
- PDF reading defaults to reflowed text. Scanned books must go through the dedicated OCR import path.
- Composition only reads existing condensed drafts; it does not re-check the source word by word. A human pass is still expected.
- Claim audit batches over the whole chapter — each pass reads a 12k-character evidence window, with up to 6 capped tail windows after it — but an extremely long chapter can still leave an unaudited tail, which the report marks.
- AI formatting rejects chapters over ~160k characters; long chapters are processed in ~14k-character segments, and a failed or rejected segment falls back to its original text without voiding the rest of the chapter.
- The first cross-book semantic run downloads a ~23 MB BGE-small-zh quantized model from `hf-mirror.com` by default; `HF_ENDPOINT` overrides it.
- The UI is Chinese-first, with an English (Beta) option. Export copy follows the UI language; book bodies and notes stay in their original language.
- Share-page illustration candidates are scanned from images inlined in the chapter bodies as data URLs (EPUB / MOBI / web imports inline them at import time), listed up to 120 per book.
- Fidelity auditing is an AI cross-check, not a formal proof. It catches obvious omissions, not every implicit meaning.

For the full set of edge cases, see the [manual](docs/user-manual.md).

---

## Release

Latest unsigned macOS builds are on [Releases](https://github.com/qweijiaq/ThinRead/releases). v0.4.2 is the latest MIT-licensed public beta for Apple Silicon (DMG and ZIP). It fixes text imports, highlighting, and Markdown exports. v0.3.0 closes the output loop — a publication ledger, whole-book podcasts, illustrations in the HTML share page, and an on-device year in review — on top of an AI quality pass that made long chapters stop losing their tails, made formatting fail per segment instead of per chapter, and fixed a condensing cache that never hit. v0.2.3 was the hardening release: a full code-review pass fixed merge data loss, an SSRF hole in URL import, cross-chapter transcript overwrites, and import irreproducibility, and added structural guards for the defects review kept finding by hand.

Pushing a `v*` tag runs a hard gate: typecheck, tests, renderer and PDF smoke tests, and a check that the tag matches `package.json` — only then is the same build artifact packaged. The release job uploads dmg, zip, and blockmaps (needed for incremental updates).

Signing is optional: set `MAC_CERT_P12`, `MAC_CERT_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` in the repo to sign and notarize automatically. Without keys the pipeline keeps producing ad-hoc signed artifacts and does not fail. Auto-update is off for unsigned builds (`THINREAD_UPDATER=1` enables it temporarily for testing), because Squirrel on macOS requires a valid signature.

---

## Roadmap

- [x] Local-first EPUB/PDF/MOBI/web import, condensing, cards, cross-book echoes, concept map
- [x] Chapter Q&A, Feynman self-test, AI workbench, share cards, carousel, Markdown/HTML/PDF export
- [x] Zod boundary validation, versioned SQLite migrations, AI traces, fixed-sample evals, Storybook visual baselines
- [x] Unsigned macOS build (v0.1.0)
- [x] Docling deep PDF parsing, body editing, image understanding, code review/fix (v0.2.0)
- [x] Publication ledger, whole-book podcast, share-page illustrations, year in review (v0.3.0)
- [ ] 30–60 second demo GIF
- [ ] Windows / Linux verification
- [ ] Database encryption and end-to-end sync

---

## Changelog

- **2026-12-14** · v0.4.0 adds Home, favorites, a notes timeline, and side-by-side writing, with refreshed themes and keyboard controls.
- **2026-12-02** — v0.3.0. The output loop closes: a publication ledger records every place a draft went (platform chips, http/https link, date, note, many entries per draft; series numbering with an overdue badge; a stats-page output section with platform distribution); the reader generates a one-click two-person podcast and whole-book podcasting runs as a resumable per-chapter queue with script editing and per-segment regeneration; the HTML share page can inline hand-picked, compressed illustrations under an adjustable budget; and an on-device year in review assembles 6–9 fixed-format cards with no required model calls. Newcomer pass: a first-run guide that a stray backdrop click or Esc no longer kills, an import dialog with ordinary files first and scanned/complex-PDF options collapsed, plain-language network and auth errors, unified vocabulary (condense / cards / compose / AI workbench), compact mode by default with **More** in the top bar, a persistent **Condense again**, **Listen** merging read-aloud and podcast, recommended providers with a three-step setup, a **Next step** bar, three intent cards in the AI workbench, inline glossary tips, empty pages that teach three steps, and cost preflights plus a "session cost" receipt. AI quality: long chapters no longer silently lose their tails — card extraction splits when over window, claim audit covers the chapter in batched windows, formatting falls back per segment, and failed translation chapters can be re-run for just the missing ones; translation keeps a per-chapter glossary so terms stop drifting, and composition drafts a whole-book outline and term sheet before batching. A condensing batch cache that never hit — causing repeated paid regenerations — was fixed, and citation checks tightened to sentence-boundary matching for new generations. Formatting's chapter cap is now ~160k characters; the share page is no longer text-only; 580 tests.
- **2026-11-29** — v0.2.3. Hardening release after a full code review (2,142 findings triaged). Data safety: merging books no longer drops reader marks, bookmarks, or reading positions; text-format imports keep the original file so reparsing is reproducible. Security: URL import no longer follows redirects into private address space (SSRF); chapter chat, Feynman, and the AI workbench no longer overwrite another chapter's saved transcript. Reading: passage retrieval is length-normalized so long paragraphs stop crowding out short hits; PDF outlines restore part/volume hierarchy. Engineering: two structural guards (module-scope `t()` calls, IPC schema coverage) run in CI alongside boundary/capability/docs checks; legacy books missing their original file are reported in diagnostics; 349 tests.
- **2026-11-19** — v0.2.2. Atomic `settings.json` writes with corrupt-file backups, and a fix for WebDAV config being dropped on restart; vision PDF imports now batch past 120 pages into one book; startup maintenance moved off the first-paint path; higher condense concurrency; reader progress no longer re-renders the whole chapter; database split into `db-books` / `db-notes` / `db-content` / `db-reading` / `db-health`; manual update check, English mistranslation fix, and 1080px alignment fixes; OPDS import with pagination, Basic Auth, and OpenSearch; note colors with color filters and auto-color by type; a 90 / 180 / 365-day reading heatmap; vision PDF tables and formulas turned into tagged notes; WebDAV notes-only snapshots, daily auto-push, startup checks, and local/remote comparison; cross-platform vision PDF page rendering via pdfjs and canvas; 296 tests.
- **2026-11-14** — v0.2.1. Encrypted snapshot sync with cross-device merge, PDF original-page annotations, shelf status, AI budget guard and retry backoff, system TTS fallback, English Beta, OpenDesign Cloud, and redesigned editorial share cards. New warm-paper website with an 18-shot filterable gallery and lightbox; refreshed 12-image manual and README galleries.
- **2026-11-11** — v0.2.0. Docling deep PDF parsing with outline-based chaptering and reconstructed code-block line breaks and indentation; direct body editing, image understanding, and code review/fix/explain; automatic selection of an available vision model; cleanup of small images, bullet symbols, and table noise in PDF imports.
- **2026-11-08** — Repackaged v0.1.5 for macOS arm64; feature-identical to v0.1.4, with light/dark website updates.
- **2026-11-06** — v0.1.4. Reading plans, app lock, note audit/export, version diffs, paragraph rewrite, weekly reviews, Qwen TTS voices with MP3 and paragraph gaps, share-card and carousel visual rework.
- **2026-11-03** — v0.1.3, calibrating provider base URLs and key entry for DeepSeek, Zhipu, Kimi, Anthropic, and Alibaba Bailian.
- **2026-11-03** — v0.1.2, adding "copy full text" across chapters, drafts, composed books, reports, and reviews.
- **2026-11-03** — v0.1.1, adding onboarding, cost confirmation, the embedded manual, and the rounded icon.
- **2026-11-01** — v0.1.0, the first unsigned macOS arm64 build.

---

## Contributing

- Bugs, feature requests, and eval samples: [GitHub Issues](https://github.com/qweijiaq/ThinRead/issues)
- Dev setup, tests, and commit conventions: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security reports: [SECURITY.md](SECURITY.md)
- Code of conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

Currently a `0.3.x` public beta: reading, notes, composition, sharing, publication tracking, podcasting, folder snapshot sync, and the local data path are usable. Database encryption, real-time end-to-end sync, cross-platform OCR, and English coverage for a small set of main-process errors and export templates remain ahead.

Last updated: 2026-12-02

## License

MIT. See [LICENSE](LICENSE).

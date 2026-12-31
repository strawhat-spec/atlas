# ATLAS | Reading room

ATLAS includes a browser workspace for visitors and a separate offline Python application. The browser workspace has four routes. Import reads searchable and scanned PDFs, TXT files and notes. Library manages sources and local backups. Reader searches, compares and asks about up to three sources. Privacy describes data handling.

## Browser edition

Tesseract.js and its WebAssembly engine are bundled with the English recognition model from @tesseract.js-data/eng. The worker loads from the same origin on demand. No scan is sent to an external OCR service. Asking a cloud question shares recognized passages just like native text. Exact quotes use local text. Word positions for scans stay with the original in IndexedDB. Text backups omit the original images and word positions. The browser tests require Pillow and DejaVu Sans.

Use Node 24 with npm. Install with `npm ci --ignore-scripts` and run `npm run verify`. This builds an allowlist of static assets from the locked PDF.js release, checks the Worker and client, and performs a Wrangler dry run. Run `python browser_test.py` with Playwright, ReportLab and Chrome to check real PDF parsing, a simulated stream and mobile layout. Run `python backup_browser_test.py` with Playwright and Chrome for the source-only local backup recovery smoke (no PDF or AI assets required). Set CHROME_BIN if Chrome is outside /usr/bin/google-chrome. The Cloud reader workflow runs these tests without cloud credentials.

The production entry point is worker.mjs with wrangler.jsonc. The Python server and index.html are not part of the cloud build. No browser key, paid API or local Ollama installation is needed by visitors. Only use a verified Workers Free account with available AI quota. Confirm the Worker name is unused or belongs to this ATLAS project and that the two rate-limit namespace IDs are allocated to this project alone. For Workers Builds connect this repository alone, select the tested revision, build with `npm run build`, and use `npx wrangler deploy` after approval. Never publish the repository root as static assets.

### Search by meaning and study chapters

**Hybrid search** is optional. The first topical search downloads roughly 34 MB of quantized English MiniLM and ONNX Runtime Web assets from this site. Embeddings run locally in a dedicated WebAssembly worker, with a 128-entry cache released after 90 seconds of inactivity. Normal AI questions still send selected text to Cloudflare. Exact quotes stay local. Browsers without support can fall back to keyword results.

The lexical pass considers all available text in scope. To bound work on long books, the semantic pass compares up to 40 distributed passages plus 12 keyword candidates. It fuses normalized keyword overlap with cosine similarity and keeps at most six passages. The reader displays the comparison count. This is not exhaustive semantic indexing. Relevant material can be missed. The bundled WordPiece implementation targets English. For precise terms try the original wording.

**Chapters** reads numbered Chapter, Part, Lesson or Unit headings in one document. Complete OCR first. Choose a section, then Send for a summary, or ask within it. Long sections sample six passages spanning the section. Switch back via Whole document. The detected page ranges are estimates. Unnumbered headings, nested chapters, running headers and contents pages can confuse detection.

**Memory** selects up to four excerpts from the last eight AI answers within the same selection and chapter. Recent and topically relevant turns get priority within 950 characters. Exact and fallback responses are excluded. Toggle Memory off to omit history from a request. This does not delete saved turns. Reading scope and controls reset on reload.

The build uses npm pack with lifecycle scripts disabled to obtain the pinned sfgraph-models archive and verifies its SHA-256 before extracting only MiniLM assets and notices. No package code from that archive is imported. The build requires npm and tar. Runtime assets are served from the same origin. See /model-notice.txt, /model-license.txt, /package-license.txt and /runtime-license.txt.

### Study a topic

Select **Summarise** and enter a question such as “What is a compiler?” to request one study paragraph with a definition, purpose, mechanism and an example when the source supports it. Send an empty prompt in that mode for an overview of sampled passages. Select **Exact from the book** for local quotes. Selecting either mode switches off the other. The `#exact` prefix overrides the selection for one turn.

The reader checks citation ranges, term overlap and supported numbers. A rejected summary can show labelled source sentences instead. These checks cannot prove a claim or catch every contradiction. A citation opens a supporting sentence, prioritizing new terms over repeated words in the question. Check the original when wording matters, particularly with OCR or multiple similar sentences. For a multi-sentence explanation the highlight identifies the leading evidence, not the entire generated paragraph.

### Reading a long PDF

Import one PDF at a time if it exceeds 10 pages or 5 MiB. Keep the tab open. Pause finishes the current page. To continue after closing the tab, open the PDF in Library and choose Resume. Enter a page number and choose Read first to prioritize it or view a saved page. Questions use **only indexed pages**. Summaries sample up to six passages. For an exact local search try `#exact final station` with the test book.

Pages are read from the local file in ranges. The browser saves text and highlight positions separately in IndexedDB after each page. It searches text in batches of 32 and loads positions on demand. Indexing runs one page at a time and recycles PDF and OCR workers every 200 pages. Small identical renders can reuse one cached OCR result. A 90-second timeout on individual processing stages allows retry after a stall.

The file limits are ceilings. PDF.js, decoded images, local storage and device RAM may impose lower limits. Images over 32 megapixels can be skipped. Thousands of different pages may take hours. Keep the original file. Clearing browser storage removes local progress; importing a text copy does not. Large books and their chats are excluded from library backups. Export the chat separately before removal.

Run `python long_test.py 64` for a quick check or `python long_test.py 10000` for the stress run after building. The generated image-only PDF repeats a background scan with distinct opening, midway and final stations. This tests page processing, restart, retrieval, highlight and cleanup. It does not measure OCR throughput for 10,000 different scans. The reported JS heap excludes worker, canvas, WebAssembly and browser memory.

### Data and service boundaries

- Browser PDFs are limited to 10,000 pages and 512 MiB. Pages without text use English OCR on the device. Use upright, legible scans. OCR can misread text, and pages with partial text layers may omit image content. Check the highlighted original. Use the offline edition for DOCX. Every guest library belongs to a single browser profile. There is no server identity, password or password recovery. Use a separate trusted profile. Local data is readable by anyone using that profile.
- Up to 20 sources are stored in IndexedDB with the most recent 30 exchanges per selection, capped at 120 total. Versioned JSON copies contain extracted text and history only. Importing a copy adds missing records; conflicting identifiers or capacity overflow are rejected without changing current work. Legacy text copies remain supported. Save original PDFs separately from Library. New PDFs stay in IndexedDB for page previews. Old imports and restored copies show highlighted extracted text. File contents, titles and history are never written into Worker storage. Send shares a question, up to six automatically ranked passages and up to four short relevant AI exchanges when memory is enabled with the provider. They can include sensitive details or the entire text of short sources.
- Local lexical ranking prefers overlapping question terms and samples passages for summaries. Use the Exact from the book toggle or prefix a question with `#exact` to search locally without an AI request. Quotes use extracted wording with whitespace normalized. Canvas highlights are approximate for complex fonts and layouts. Detach changes the chat selection. Library removal deletes a source locally. The model receives only the selected evidence. Click references to verify statements. Citation numbers are range-checked. Factual accuracy and relevance require human review.
- AI requests run on demand through Cloudflare Workers AI with Meta Llama 3.3 70B. Follow provider and model terms. The free daily allowance is shared across the account. Rate limits are approximate per Cloudflare location, six per minute by client IP and forty per minute by site. Origin and consent checks protect browser flows. They cannot authenticate arbitrary clients. Use Cloudflare abuse controls and monitor consumption before opening to heavy traffic. At quota exhaustion, local reading and exact matching remain available.
- No production logging of prompts or PDF text is configured in this app. Inspect Cloudflare infrastructure metrics for 429/5xx responses, request latency and remaining allowance. Never include real user documents in diagnostics.

### Release procedure

1. Verify the Cloud reader and Python checks for the intended revision. Confirm Workers Free, model availability, HTTPS and the Worker route. No deployment is triggered by CI.
2. After authorized deployment run `node smoke.mjs https://atlas-strawhat-spec.YOUR-SUBDOMAIN.workers.dev` using the actual URL. This consumes a small amount of the free quota. The health endpoint alone does not verify model availability.
3. Upload a synthetic two-page PDF and inspect the real answer, follow-up, page link, local-only exact quotes, scanned page recognition, heading exclusion, throttling and mobile browser. Validate request duration and error rate under expected traffic. Verify local backup and deletion after an update.
4. On regression, disable the public route or roll back to the last verified Worker version in Deployments. Recheck the smoke test before restoring traffic. Browser libraries remain on devices. Do not change storage keys without migration tests.


## Offline Python edition

Upload a PDF, select a source, ask a question and open its page references. ATLAS runs Qwen 2.5 1.5B through Ollama on the same machine as the Python service. No API key or metered AI service is required. This build targets personal use and small, invite-only pilots.

## Run locally

Install Python 3.12 with SQLite FTS5 and [Ollama](https://ollama.com/download). Start Ollama locally with cloud features disabled. Run these commands in the ATLAS checkout.

    ollama pull qwen2.5:1.5b
    python -m venv .venv
    source .venv/bin/activate
    python -m pip install -r requirements.txt
    python server.py

On Windows PowerShell use .\.venv\Scripts\Activate.ps1 in place of the source command. Open http://127.0.0.1:8101/ on a trusted device. The local mode has one shared library accessible to other programs and users on that device. Never forward this port directly. The standalone index.html is the earlier example. Use the Python entry point for the full application.

1. Upload a PDF, DOCX or UTF-8 TXT file up to 5 MiB, or paste notes separated with three hyphens between pages. Maximum 80 PDF pages, 300,000 characters, 6,000 passages and 50 documents per library. For image-only pages, install Poppler and Tesseract English on PATH. Linux packages are poppler-utils, tesseract-ocr and tesseract-ocr-eng. Split scans into groups of up to eight pages. Mixed pages with a text layer may omit image text.
2. Ask questions using names or terms in the document. Open numbered buttons to verify context. Keyword search uses SQLite FTS5. Related passages uses a local latent semantic index over up to 512 recent passages. Chat retrieves up to five passages and includes up to three previous exchanges. Summaries sample up to five passages and may miss details. Generated statements and citation relevance require verification. This small model can struggle with long, ambiguous or multilingual questions.
3. Export a plain text transcript or clear chat. The latest 50 exchanges per source persist in SQLite alongside extracted text. File bytes are processed transiently. Removal deletes the indexed document and its turns from the active database. Existing backups and exports require separate retention controls.
4. ATLAS_MODEL selects an installed local model. An empty string disables generation. Missing models or missing citation IDs lead to labeled extracts or related text. No matching evidence produces a no-match result. Selecting a model in configuration does not establish its availability.

## Restricted pilot

Run a single process as an unprivileged Linux user with a dedicated persistent directory outside the checkout. Set ATLAS_DATA to that directory. For each member run python admin.py key member_name privately. Give only the random access key to that member through a secure channel. Merge the printed hash entries into one JSON object in ATLAS_KEYS via the service environment. Set ATLAS_ORIGIN to the exact external HTTPS origin without trailing slash. Never commit keys, production data or environment files. Do not reuse account names for new members. Restart after rotating or removing credentials. Sessions expire after eight hours or on restart. Each account has a separate database.

Use a TLS reverse proxy on the same host, preserve Host and Origin, reject unrecognized hosts, cap request bodies at 8 MiB and allow 120 seconds for answers. Only the proxy should be externally reachable. Keep Ollama on loopback. The server uses same-origin requests, secure HttpOnly cookies in hosted mode, per-account work limits and a shared login throttle. The /health route reports process liveness only. Check a known document answer separately for model readiness.

### Backup and restore

Run python admin.py snapshot local-data/atlas.db /secure/location/backup.db with a new destination. For hosted use, take one snapshot per account database. Protect and encrypt backups separately. To restore, stop ATLAS, preserve the current directory, use the same snapshot command from the backup to a new empty directory with the expected database filename and point ATLAS_DATA there. Verify the library, search and history before reopening traffic. Rolling back code also requires restoring the matching database version. Existing local databases gain the turns table on access.

### Release checks

Run python -m unittest -v, node --check app.js and node test.mjs. The PDF conversation workflow runs a real local model against a synthetic two-page file. Use only generated samples for CI recordings. The workflow needs no production secrets. Its video compresses waiting time.

Before public access, validate the intended host with TLS, CPU and memory load tests, alerts, scheduled encrypted backups and recovery drills. Isolate parsers from network and storage at the OS level. Current subprocess limits do not sandbox hostile files. Review threat boundaries, deletion policies and model quality on representative documents. Keep access restricted to trusted users and documents until then. No public deployment is included.

## Resume reading

After viewing a page in a multi-page source, open Library and choose **Resume page** to return to it. **Forget position** clears that source’s saved page without removing the document or its conversations. Reading positions stay in this browser and are excluded from backups.

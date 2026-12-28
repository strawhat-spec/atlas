# ATLAS — Research library

**Local development version 0.2** · Muhammad Taimoor

Index trusted text PDFs, DOCX, TXT or pasted pages with SQLite FTS5. Search with BM25, retrieve related passages using local latent semantic indexing or ask for an exact extract. Inspect highlighted evidence and remove indexed documents.

## Start locally

Use Python 3.12 with SQLite support. Run these commands in this repository.

    python -m venv .venv
    source .venv/bin/activate
    python -m pip install -r requirements.txt
    python server.py

On Windows PowerShell, replace the second command with **.\.venv\Scripts\Activate.ps1**.

Open [the local app](http://127.0.0.1:8101/). Set the PORT environment variable to change the port. Stop with Ctrl+C.

## Try it

Index the sample notes and ask the default question. Check page 2. Ask for the launch budget to check refusal.

## Architecture

- server.py serves the frontend and JSON API over loopback.
- service.py implements application logic. schema.sql creates version 1 tables in local-data/atlas.db on startup.
- ui.html, app.js and style.css provide the separate frontend.
- Read current state with GET /api/state. Send JSON via POST to /api/documents, /api/search, /api/ask, /api/related, /api/delete, /api/passage. See test_api.py for examples.
- Run **python -m unittest -v** for real HTTP tests against temporary databases and **node --check app.js** for syntax checks.

## Boundaries

Single-user development server with no accounts, TLS or production isolation. Keep it on loopback. Use trusted sample data. Local data persists unencrypted across restarts. Do not commit local data or environments.

Extractive retrieval only. A keyword match cannot guarantee an answer. No LLM or OCR. Related passages uses up to 512 recent passages and 2,048 terms. DOCX citations use paragraphs. Avoid untrusted files.

## Next milestone

Evaluate against labelled questions and add a model-backed verification stage.

## Previous demo

The earlier standalone prototype remains in index.html with node test.mjs for its original smoke tests. It runs independently and does not use the new API. Use **python server.py** for the full local version.

# ATLAS — Research library

**Local development version 0.3** · Muhammad Taimoor

Index trusted text PDFs, DOCX, TXT or pasted pages with SQLite FTS5. Search with BM25, retrieve related passages using local latent semantic indexing or ask for an exact extract. Inspect highlighted evidence and remove indexed documents.

## Start locally

Use Python 3.12 with SQLite support. Run these commands in this repository.

    python -m venv .venv
    source .venv/bin/activate
    python -m pip install -r requirements.txt
    python server.py

On Windows PowerShell, replace the second command with **.\.venv\Scripts\Activate.ps1**.

Open [the local app](http://127.0.0.1:8101/). Set the PORT environment variable to change the port. Stop with Ctrl+C.

## Workspace pages

- `/` — Add a source
- `/library` — Library
- `/ask` — Ask & search

Start with notes or upload a trusted document. Choose a document in the library to ask questions. Search and citations are limited to the selected document. The chat transcript lives in the page until navigation. Scans need OCR before import.

### Optional local answers

With Ollama running on localhost and a downloaded local model, set ATLAS_MODEL to its installed model tag before running server.py. Use a local-only Ollama configuration and non-sensitive samples. The app sends the question and up to five passages to the loopback chat endpoint. Generated answers can be inaccurate. Check the linked passages. Missing or invalid citations fall back to extractive results. No model is bundled.


## Release boundary

The Python server is the entry point for the local product. The legacy index.html is a separate browser example. Do not expose the loopback development server to public traffic. A public release requires user isolation, resource quotas, persistent storage, backups and monitoring.

Run `python -m unittest -v` and `node --check app.js` before review.

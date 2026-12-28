# ATLAS | Document research workspace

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

import base64
import hashlib
import io
import shutil
import subprocess
import re
from zipfile import ZipFile

from docx import Document
from pypdf import PdfReader

PORT = 8101
ROUTES = {"/api/chat": "chat", "/api/documents": "add", "/api/search": "search", "/api/ask": "ask", "/api/related": "related",
          "/api/delete": "delete", "/api/passage": "passage"}
# helpers
class Invalid(ValueError):
    """A message safe to display in the local UI."""


def field(p, key, limit):
    value = p.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise Invalid(f"Enter {key} (1–{limit} characters).")
    return value.strip()


def rows(db, sql, args=()):
    return [dict(row) for row in db.execute(sql, args)]


STOP = set("a an and are can did do does for from how i in is it of on that the this to was were what when where which who why will with about tell me".split())
ALIASES = {"due": "deadline", "deadlines": "deadline", "cost": "price", "begins": "start",
           "starts": "start", "meeting": "meeting", "launches": "launch", "released": "launch"}


def terms(text):
    return list(dict.fromkeys(ALIASES.get(w, w) for w in re.findall(r"\w+", text.lower()) if w not in STOP))


def parse(p, name):
    if "data" not in p:
        return [("Page "+str(i), text) for i, text in enumerate(field(p, "text", 300000).split("---"), 1)]
    raw = base64.b64decode(field(p, "data", 7200000), validate=True)
    if len(raw) > 5*1024*1024:
        raise Invalid("Maximum file size is 5 MiB.")
    try:
        if name.lower().endswith(".pdf"):
            reader = PdfReader(io.BytesIO(raw))
            if reader.is_encrypted or len(reader.pages) > 80:
                raise Invalid("Use an unlocked PDF with at most 80 pages.")
            pages = []
            scans = 0
            for i, page in enumerate(reader.pages, 1):
                text = page.extract_text() or ""
                label = f"Page {i}"
                if not text.strip() and shutil.which("pdftoppm") and shutil.which("tesseract"):
                    scans += 1
                    if scans > 8:
                        raise Invalid("Split scans into files of eight pages or fewer.")
                    image = subprocess.run(["pdftoppm", "-f", str(i), "-l", str(i), "-singlefile",
                                            "-scale-to", "1800", "-gray", "-"], input=raw,
                                           capture_output=True, timeout=8, check=True).stdout
                    text = subprocess.run(["tesseract", "stdin", "stdout", "-l", "eng"],
                                          input=image, capture_output=True, timeout=12, check=True).stdout.decode()
                    label += " (OCR)"
                pages.append((label, text))
            return pages
        if name.lower().endswith(".docx"):
            with ZipFile(io.BytesIO(raw)) as archive:
                if sum(f.file_size for f in archive.infolist()) > 16000000:
                    raise Invalid("Document expands beyond the local limit.")
            doc = Document(io.BytesIO(raw))
            return [(f"Paragraph {i}", par.text) for i, par in enumerate(doc.paragraphs, 1)]
        if name.lower().endswith(".txt"):
            return [("Page 1", raw.decode("utf-8-sig"))]
    except Invalid:
        raise
    except Exception as exc:
        raise Invalid("Unable to read this file. Check the format.") from exc
    raise Invalid("Supported files are PDF, DOCX and UTF-8 TXT.")


def related(db, words, doc=None):
    """Rank up to 512 recent passages by a corpus-trained latent semantic index."""
    import numpy as np

    documents = rows(db, """SELECT d.name,p.doc,p.location,p.body,p.id FROM passages p
        JOIN documents d ON d.id=p.doc WHERE (? IS NULL OR p.doc=?) ORDER BY p.id DESC LIMIT 512""", (doc, doc))
    if not documents:
        return []
    vocab = {w: i for i, w in enumerate(words)}
    tokens = [terms(d["body"]) for d in documents]
    for line in tokens:
        for w in line:
            if len(vocab) < 2048:
                vocab.setdefault(w, len(vocab))
    matrix = np.zeros((len(documents), len(vocab)))
    for i, line in enumerate(tokens):
        for w in line:
            if w in vocab:
                matrix[i, vocab[w]] = 1
    weights = 1 + np.log((len(tokens)+1)/(1+matrix.sum(axis=0)))
    query = np.zeros(len(vocab))
    query[:len(words)] = weights[:len(words)]
    matrix *= weights
    matrix /= np.maximum(1, np.linalg.norm(matrix, axis=1, keepdims=True))
    direct = matrix @ query
    if not direct.any():
        return []
    values, vectors = np.linalg.eigh(matrix @ matrix.T)
    keep = min(24, max(2, len(tokens)//2))
    basis = vectors[:, -keep:]
    scores = (.65*direct + .35*(basis @ (basis.T @ direct)))/np.linalg.norm(query)
    return [dict(documents[i], similarity=round(float(scores[i]), 3))
            for i in np.argsort(-scores)[:8] if scores[i] > .025]


def execute(db, action, p):
    if action == "state":
        return rows(db, """SELECT d.id,d.name,d.created,count(*) AS passages
          FROM documents d JOIN passages p ON d.id=p.doc GROUP BY d.id ORDER BY d.id DESC""")
    if action == "add":
        name = field(p, "name", 180)
        import ingest
        if db.execute("SELECT count(*) FROM documents").fetchone()[0] >= 50:
            raise Invalid("Library full. Remove a document first.")
        pages = ingest.extract(p, name)
        length = sum(len(v) for _, v in pages)
        if length > 300000 or len(pages) > 3000:
            raise Invalid("Document too long. Try a smaller extract.")
        if not any(v.strip() for _, v in pages):
            raise Invalid("No readable text. Scanned documents require OCR.")
        digest = hashlib.sha256(repr(pages).encode()).hexdigest()
        doc = db.execute("INSERT INTO documents(name,digest) VALUES (?,?)", (name, digest)).lastrowid
        count = 0
        for location, text in pages:
            for sentence in re.split(r"(?<=[.!?])\s+|\n+", text):
                for i in range(0, len(sentence), 1200):
                    body = sentence[i:i+1200].strip()
                    if not body:
                        continue
                    count += 1
                    if count > 6000:
                        raise Invalid("Too many passages. Use a smaller extract.")
                    key = db.execute("INSERT INTO passages(doc,location,body) VALUES (?,?,?)",
                                     (doc, location, body)).lastrowid
                    db.execute("INSERT INTO search(rowid,terms) VALUES (?,?)", (key, " ".join(terms(body))))
        return {"id": doc}
    if action == "delete":
        return {"removed": db.execute("DELETE FROM documents WHERE id=?", (int(p["id"]),)).rowcount}
    if action == "passage":
        return rows(db, "SELECT body FROM passages WHERE doc=? AND location=? ORDER BY id",
                    (int(p["doc"]), field(p, "location", 100)))
    words = terms(field(p, "query", 300))
    doc = int(p["doc"]) if "doc" in p else None
    matches = []
    if len(words) > 32:
        raise Invalid("Limit queries to 32 distinct terms.")
    if words and action == "related":
        matches = related(db, words, doc)
    elif words:
        expr = (" AND " if action == "ask" else " OR ").join('"'+w+'"' for w in words)
        matches = rows(db, """SELECT d.name,p.doc,p.location,p.body,p.id FROM search
          JOIN passages p ON p.id=search.rowid JOIN documents d ON d.id=p.doc
          WHERE search MATCH ? AND (? IS NULL OR p.doc=?) ORDER BY bm25(search),p.id LIMIT 8""", (expr, doc, doc))
    return {"answer": matches[0]["body"] if matches else None, "sources": matches}

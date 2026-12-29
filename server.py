"""Single-worker ASGI application. Loopback by default, access keys behind HTTPS."""
import asyncio
from collections import defaultdict, deque
from contextlib import closing
import hashlib
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time
import urllib.parse

import uvicorn
import service
import answers

ROOT = Path(__file__).resolve().parent
ASSETS = {"/":"ui.html","/library":"library.html","/ask":"ask.html","/app.js":"app.js",
          "/style.css":"style.css","/login":"login.html"}
ROUTES = {**service.ROUTES,"/api/history":"history","/api/clear":"clear"}
LIMIT = 8 << 20
HEADERS = [(b"cache-control",b"no-store"),(b"x-content-type-options",b"nosniff"),
           (b"referrer-policy",b"no-referrer"),(b"content-security-policy",
            b"default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'")]


def database(path):
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA secure_delete=ON")
    db.executescript((ROOT/"schema.sql").read_text())
    return db


def execute(path, action, data):
    with closing(database(path)) as db, db:
        if action in ("add","delete","clear"):
            db.execute("BEGIN IMMEDIATE")
        if action in ("history","clear","chat"):
            doc = int(data["doc"])
            if not db.execute("SELECT 1 FROM documents WHERE id=?",(doc,)).fetchone():
                raise service.Invalid("Choose an existing source.")
            if action == "history":
                return answers.conversation(db,doc)
            if action == "clear":
                db.execute("DELETE FROM turns WHERE doc=?",(doc,))
                return []
            result = answers.respond(db,data)
            db.execute("INSERT INTO turns(doc,question,response) VALUES (?,?,?)",
                       (doc,data["query"].strip(),json.dumps(result)))
            db.execute("DELETE FROM turns WHERE doc=? AND id NOT IN (SELECT id FROM turns WHERE doc=? ORDER BY id DESC LIMIT 50)",(doc,doc))
            return result
        return service.execute(db,action,data)


class Workspace:
    def __init__(self, folder, origin="", keys=None):
        self.folder = Path(folder)
        self.folder.mkdir(exist_ok=True,mode=0o700,parents=True)
        self.origin = origin
        self.keys = keys or {}
        if origin and (not re.fullmatch(r"https://[a-zA-Z0-9.-]+(:[0-9]+)?",origin)
                       or not self.keys or len(set(self.keys.values())) != len(self.keys)
                       or not all(re.fullmatch("[a-z0-9_-]{1,48}",k) and re.fullmatch("[0-9a-f]{64}",v)
                                  for k,v in self.keys.items())):
            raise ValueError("Provide HTTPS ATLAS_ORIGIN and distinct ATLAS_KEYS key hashes.")
        self.sessions = {}
        self.requests = defaultdict(deque)
        self.busy = set()

    def allowed(self, key, limit):
        now = time.monotonic()
        bucket = self.requests[key]
        while bucket and bucket[0] < now-60:
            bucket.popleft()
        if len(bucket) >= limit:
            return False
        bucket.append(now)
        return True

    async def __call__(self,scope,receive,send):
        if scope["type"] != "http":
            raise RuntimeError("HTTP only")
        async def reply(status, payload, mime="application/json", extra=()):
            body = payload if isinstance(payload,bytes) else json.dumps(payload,allow_nan=False).encode()
            await send({"type":"http.response.start","status":status,
                        "headers":[*HEADERS,(b"content-type",(mime+"; charset=utf-8").encode()),*extra]})
            await send({"type":"http.response.body","body":body})
        path, method = scope["path"],scope["method"]
        h = {k:v.decode("latin1") for k,v in scope["headers"]}
        host = h.get(b"host","")
        port = scope["server"][1]
        if self.origin:
            good = host == urllib.parse.urlsplit(self.origin).netloc
        else:
            good = host in (f"127.0.0.1:{port}",f"localhost:{port}")
        origin = self.origin or "http://"+host
        if not good or h.get(b"origin",origin)!=origin or h.get(b"sec-fetch-site")=="cross-site" and method!="GET":
            return await reply(403,{"error":"Unexpected origin."})
        if method=="GET" and path=="/health":
            return await reply(200,{"status":"up"})
        user, session = "local",""
        if self.origin:
            cookies = SimpleCookie()
            try:
                cookies.load(h.get(b"cookie",""))
            except Exception:
                return await reply(400,{"error":"Invalid cookie."})
            session = cookies["__Host-atlas"].value if "__Host-atlas" in cookies else ""
            self.sessions = {k:v for k,v in self.sessions.items() if v[1]>time.monotonic()}
            user = self.sessions.get(session,(None,))[0]
            if not user and path not in ("/api/login","/login","/app.js","/style.css"):
                if path in ASSETS:
                    return await reply(303,b"",extra=[(b"location",b"/login")])
                return await reply(401,{"error":"Sign in again."})
        if method=="GET" and path in ASSETS:
            file = ROOT/ASSETS[path]
            mime = {".css":"text/css",".js":"text/javascript",".html":"text/html"}[file.suffix]
            return await reply(200,file.read_bytes(),mime)
        if method=="GET" and path=="/api/session":
            return await reply(200,{"private":bool(self.origin),"model":answers.model_name()})
        try:
            data = {}
            if method=="GET" and path=="/api/state":
                action = "state"
            elif method=="POST" and (path in ROUTES or (self.origin and path in ("/api/login","/api/logout"))):
                if self.origin and h.get(b"origin")!=self.origin:
                    return await reply(403,{"error":"Same-origin requests only."})
                if h.get(b"content-type","").split(";")[0]!="application/json":
                    return await reply(415,{"error":"Expected JSON."})
                if not self.allowed(("api",user),60):
                    return await reply(429,{"error":"Please wait one minute."})
                size = int(h.get(b"content-length","0"))
                if not 0<size<=(LIMIT if path=="/api/documents" else 8192):
                    return await reply(413,{"error":"Check request size."})
                raw = bytearray()
                async with asyncio.timeout(20):
                    while True:
                        event = await receive()
                        if event["type"]=="http.disconnect":
                            return
                        raw.extend(event["body"])
                        if len(raw)>size:
                            raise ValueError
                        if not event.get("more_body"):
                            break
                data = json.loads(raw)
                if not isinstance(data,dict):
                    raise ValueError
                if path in ("/api/login","/api/logout"):
                    token = ""
                    if path=="/api/login":
                        if not self.allowed("login",15):
                            return await reply(429,{"error":"Try again in a minute."})
                        digest = hashlib.sha256(service.field(data,"key",160).encode()).hexdigest()
                        account = next((k for k,v in self.keys.items() if secrets.compare_digest(digest,v)),None)
                        if account is None:
                            return await reply(401,{"error":"Invalid access key."})
                        token = secrets.token_urlsafe(32)
                        self.sessions[token] = (account,time.monotonic()+28800)
                    self.sessions.pop(session,None)
                    cookie = f"__Host-atlas={token}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age={28800 if token else 0}"
                    return await reply(200,{},extra=[(b"set-cookie",cookie.encode())])
                action = ROUTES[path]
            else:
                return await reply(404,{"error":"Unknown route."})
            if action in ("chat","add","related") and not self.allowed((action,user),12):
                return await reply(429,{"error":"Try again in a minute."})
            if user in self.busy or len(self.busy)>=4:
                return await reply(429,{"error":"Workspace busy. Try again shortly."})
            self.busy.add(user)
            try:
                file = "account-"+user+".db" if self.origin else "atlas.db"
                result = await asyncio.to_thread(execute,self.folder/file,action,data)
            finally:
                self.busy.discard(user)
        except service.Invalid as e:
            return await reply(422,{"error":str(e)})
        except (ValueError,TypeError,KeyError,OverflowError,RecursionError,TimeoutError):
            return await reply(400,{"error":"Invalid request."})
        except sqlite3.IntegrityError:
            return await reply(409,{"error":"Already indexed. Open your library."})
        except Exception:
            return await reply(500,{"error":"Processing failed. Check dependencies and storage."})
        await reply(200,result)


if __name__=="__main__":
    origin = os.getenv("ATLAS_ORIGIN","")
    keys = json.loads(os.getenv("ATLAS_KEYS","{}"))
    if bool(origin)!=bool(keys):
        raise SystemExit("Set both ATLAS_ORIGIN and ATLAS_KEYS for hosted mode.")
    app = Workspace(os.getenv("ATLAS_DATA",ROOT/"local-data"),origin,keys)
    uvicorn.run(app,host="127.0.0.1",port=int(os.getenv("PORT",service.PORT)),lifespan="off",
                limit_concurrency=24,proxy_headers=False,access_log=False,ws="none")

import base64
import http.client
import io
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import server
import socket
import time
import uvicorn


class ApiTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        sock = socket.socket()
        sock.bind(("127.0.0.1",0))
        self.port = sock.getsockname()[1]
        self.app = server.Workspace(tmp.name)
        self.http = uvicorn.Server(uvicorn.Config(self.app, lifespan="off", ws="none", log_level="error"))
        thread = threading.Thread(target=self.http.run, kwargs={"sockets":[sock]}, daemon=True)
        thread.start()
        self.addCleanup(thread.join,3)
        self.addCleanup(setattr,self.http,"should_exit",True)
        for _ in range(200):
            if self.http.started:
                break
            time.sleep(.01)

    def request(self, action="state", data=None, status=200, headers=None):
        client = http.client.HTTPConnection("127.0.0.1", self.port, timeout=25)
        self.addCleanup(client.close)
        route = action if action.startswith("/") else "/api/"+action
        client.request("GET" if data is None else "POST", route, None if data is None else json.dumps(data),
                       {"Content-Type":"application/json", **(headers or {})})
        result = client.getresponse()
        body = result.read()
        self.assertEqual(result.status, status, body[:200])
        return json.loads(body) if "application/json" in result.getheader("Content-Type") else body

    def test_pages(self):
        for path in ['/', '/library', '/ask']:
            self.assertIn(b'aria-current="page"', self.request(path))
        self.assertIn(b'fetch(', self.request('/app.js'))
        self.request('/pages.py', status=404)

    def test_routes(self):
        self.assertIn(b"app.js", self.request("/"))
        self.assertIn(b"fetch(", self.request("/app.js"))
        self.assertIn(b"accent", self.request("/style.css"))
        self.request("/local-data/x.db", status=404)
        self.request(headers={"Origin":"https://example.org"}, status=403)
        self.request(headers={"Host":"example.org"}, status=403)
        route = next(iter(server.service.ROUTES))
        self.request(route, [], 400)
        self.request(route, {}, 415, {"Content-Type":"text/plain"})

    def test_selected_document(self):
        a=self.request("documents", {"name":"A","text":"Launch is in May."})["id"]
        self.request("documents", {"name":"B","text":"Launch is in June."})
        for route in ("search","related","chat","ask"):
            data=self.request(route,{"doc":a,"query":"launch"})
            self.assertEqual([x["doc"] for x in data["sources"]],[a])
        self.assertIsNone(self.request("chat", {"doc":a,"query":"June"})["answer"])

    def test_local_model_contract(self):
        doc=self.request("documents", {"name":"A","text":"Launch in May."})["id"]
        with patch.dict("os.environ",{"ATLAS_MODEL":"test"}), patch("answers.generate") as generator:
            generator.return_value="May [1]"
            self.assertEqual(self.request("chat",{"doc":doc,"query":"launch"})["answer"],"May [1]")
            generator.return_value="June [7]"
            self.assertEqual(self.request("chat",{"doc":doc,"query":"launch"})["answer"],"Launch in May.")
            generator.side_effect=TimeoutError
            self.assertEqual(self.request("chat",{"doc":doc,"query":"launch"})["answer"],"Launch in May.")

    def test_text(self):
        data = {"name":"Test", "text":"Review in March.---The launch is in May."}
        key = self.request("documents", data)["id"]
        self.request("documents", data, 409)
        self.assertIsNone(self.request("ask", {"query":"launch budget"})["answer"])
        hit = self.request("ask", {"query":"when is the launch"})["sources"][0]
        self.assertEqual(hit["location"], "Page 2")
        self.assertEqual(self.request("passage", hit)[0]["body"],hit["body"])
        self.request("delete", {"id":key})
        self.assertFalse(self.request("search", {"query":"launch"})["sources"])

    def test_files(self):
        from docx import Document
        doc = Document()
        doc.add_paragraph("First")
        doc.add_paragraph("Contract deadline March")
        buf = io.BytesIO()
        doc.save(buf)
        self.request("documents", {"name":"sample.docx", "data":base64.b64encode(buf.getvalue()).decode()})
        self.assertEqual(self.request("ask", {"query":"contract due"})["sources"][0]["location"], "Paragraph 2")
        self.request("documents", {"name":"broken.pdf", "data":"YWJj"},422)
        self.request("documents", {"name":"blank.txt","data":"IA=="},422)

    def test_pdf(self):
        from pypdf import PdfWriter
        from pypdf.generic import DictionaryObject, NameObject, DecodedStreamObject
        writer = PdfWriter()
        page = writer.add_blank_page(width=400, height=400)
        name = NameObject
        font = DictionaryObject({name("/Type"):name("/Font"),name("/Subtype"):name("/Type1"),name("/BaseFont"):name("/Helvetica")})
        page[name("/Resources")] = DictionaryObject({name("/Font"):DictionaryObject({name("/F1"):font})})
        stream = DecodedStreamObject()
        stream.set_data(b"BT /F1 12 Tf 10 250 Td (The meeting is Monday.) Tj ET")
        page[name("/Contents")] = stream
        buf = io.BytesIO()
        writer.write(buf)
        self.request("documents", {"name":"doc.pdf","data":base64.b64encode(buf.getvalue()).decode()})
        self.assertEqual(self.request("ask",{"query":"meeting"})["answer"],"The meeting is Monday.")

    def test_related(self):
        self.request("documents",{"name":"notes","text":"Research search. Search evidence. Fish swim."})
        self.assertEqual(self.request("related",{"query":"research"})["sources"][0]["body"],"Research search.")
        self.assertEqual(self.request("related",{"query":"unknown"})["sources"],[])

    def test_memory(self):
        doc=self.request("documents",{"name":"Research","text":"The workshop begins Friday."})["id"]
        data={"doc":doc}
        with patch.dict("os.environ",{"ATLAS_MODEL":"test"}),patch("answers.generate",return_value="Friday [1]") as model:
            self.request("chat",dict(data,query="When is the workshop?"))
            self.request("chat",dict(data,query="Explain it briefly"))
            self.assertEqual(model.call_args.args[-1][0]["answer"],"Friday [1]")
        self.assertEqual(len(self.request("history",data)),2)
        self.request("clear",data)
        self.assertEqual(self.request("history",data),[])
        self.request("delete",{"id":doc})
        self.request("history",data,422)

    def test_private(self):
        import hashlib
        origin="https://atlas.example"
        self.app.origin=origin
        self.app.keys={name:hashlib.sha256(name.encode()).hexdigest() for name in ("one","two")}
        def call(path,payload=None,status=200,cookie="",source=origin):
            conn=http.client.HTTPConnection("127.0.0.1",self.port)
            conn.request("GET" if payload is None else "POST","/api/"+path,
                         None if payload is None else json.dumps(payload),
                         {"Content-Type":"application/json","Host":"atlas.example","Origin":source,"Cookie":cookie})
            result=conn.getresponse()
            body=json.loads(result.read())
            conn.close()
            self.assertEqual(result.status,status,body)
            return result.getheader("set-cookie","").split(";")[0] or body
        call("state",status=401)
        call("login",{"key":"wrong"},401)
        first,second=[call("login",{"key":key}) for key in ("one","two")]
        doc={"name":"same","text":"A private report."}
        call("documents",doc,cookie=first)
        call("chat",{"doc":1,"query":"report"},cookie=first)
        self.assertEqual(call("state",cookie=second),[])
        call("history",{"doc":1},422,second)
        self.assertEqual(call("delete",{"id":1},cookie=second)["removed"],0)
        call("documents",doc,cookie=second)
        self.assertEqual(call("history",{"doc":1},cookie=second),[])
        call("clear",{"doc":1},403,first,"https://other.example")
        call("logout",{},cookie=first)
        call("state",status=401,cookie=first)
        self.assertEqual(len(call("state",cookie=second)),1)

    def test_limits(self):
        self.assertFalse(self.app.allowed("test",0))
        self.request("documents",{"text":"x\n"*6001,"name":"limit"},422)
        self.assertEqual(self.request(),[])
        with self.assertRaises(ValueError):
            server.Workspace(self.app.folder,"https://atlas.example",{})

    def test_restore(self):
        from admin import snapshot
        doc=self.request("documents",{"name":"Source","text":"The meeting begins on Tuesday."})["id"]
        with patch.dict("os.environ",{"ATLAS_MODEL":""}):
            self.request("chat",{"doc":doc,"query":"meeting"})
        root=self.app.folder
        snapshot(root/"atlas.db",root/"copy.db")
        self.request("delete",{"id":doc})
        snapshot(root/"copy.db",root/"restored.db")
        self.assertEqual(server.execute(root/"restored.db","history",{"doc":doc})[0]["question"],"meeting")
        self.assertIn("Tuesday",server.execute(root/"restored.db","search",{"query":"meeting"})["answer"])
        with self.assertRaises(FileExistsError):
            snapshot(root/"copy.db",root/"atlas.db")

    def test_chat_controls(self):
        from html.parser import HTMLParser
        class Controls(HTMLParser):
            def __init__(self):
                super().__init__()
                self.ids = []
            def handle_starttag(self, tag, attrs):
                if "id" in dict(attrs):
                    self.ids.append(dict(attrs)["id"])
        page=Controls()
        page.feed(self.request("/ask").decode())
        for control in "doc ask search related clear export summary query working empty answers dialog model".split():
            self.assertEqual(page.ids.count(control),1,control)

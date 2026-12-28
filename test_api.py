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


class ApiTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/"test.db"
        self.http = server.create(0, self.path)
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)
        threading.Thread(target=self.http.serve_forever, kwargs={"poll_interval": .02}, daemon=True).start()

    def request(self, action="state", data=None, status=200, headers=None):
        client = http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=25)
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

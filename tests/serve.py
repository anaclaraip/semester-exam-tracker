"""Serves the Realm folder for the browser tests.

    python tests/serve.py [port]        (default port 8767)

Then open http://127.0.0.1:8767/tests/run.html. Use a port you don't use for
Realm itself: the tests erase the browser storage of the address they run on.
The test page POSTs its results to /result/<name>; they are written to
tests/results/<name>.txt so command-line runs can read them.
"""
import http.server
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESULTS = os.path.join(ROOT, "tests", "results")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8767


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        os.makedirs(RESULTS, exist_ok=True)
        name = os.path.basename(self.path.rstrip("/")) or "result"
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        with open(os.path.join(RESULTS, name + ".txt"), "wb") as f:
            f.write(body)
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


print(f"Serving {ROOT} on http://127.0.0.1:{PORT}/tests/run.html")
http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()

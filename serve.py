"""Static dev server that also accepts PUT /renders/<name> to save exported images/videos."""
import http.server, os, re, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
RENDERS = os.path.join(ROOT, 'renders')

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_PUT(self):
        m = re.fullmatch(r'/renders/([A-Za-z0-9._-]+\.(png|webm))', self.path)
        if not m:
            self.send_error(400, 'bad path'); return
        n = int(self.headers.get('Content-Length', 0))
        os.makedirs(RENDERS, exist_ok=True)
        with open(os.path.join(RENDERS, m.group(1)), 'wb') as f:
            while n > 0:
                chunk = self.rfile.read(min(n, 1 << 20))
                if not chunk: break
                f.write(chunk); n -= len(chunk)
        self.send_response(201); self.end_headers()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()

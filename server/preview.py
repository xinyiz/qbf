#!/usr/bin/env python3
"""
preview.py — local stand-in for the Vercel deployment.

Serves the static site from the repo root and routes /api/trigger to the
serverless function (api/trigger.py), exactly like production. No IonQ,
no API key — recorded hardware fidelities come from runs/manifest.json.

  cd server && venv/bin/python preview.py
  open http://localhost:8000
"""

import os
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
sys.path.insert(0, os.path.join(ROOT, 'api'))
os.chdir(ROOT)

from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from trigger import handler as TriggerHandler

PORT = 8000


class Router(TriggerHandler, SimpleHTTPRequestHandler):
    # Keep-alive: the module graph is ~25 files; without it the browser opens
    # one connection per file and overflows the listen backlog (RST).
    protocol_version = 'HTTP/1.1'

    def do_GET(self):
        if self.path.startswith('/api/trigger'):
            TriggerHandler.do_GET(self)
        else:
            SimpleHTTPRequestHandler.do_GET(self)


class Server(ThreadingHTTPServer):
    request_queue_size = 128


if __name__ == '__main__':
    print(f'Quantum Butterfly Field — local preview (Vercel stand-in)')
    print(f'  http://localhost:{PORT}')
    Server(('0.0.0.0', PORT), Router).serve_forever()

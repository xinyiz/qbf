"""
api/trigger.py
==============
Quantum Butterfly Field — live simulator track as a Vercel serverless
function.

Runs the exact statevector simulation (quantum_circuit.simulate_all_phases,
same module the recording CLI uses) and returns the full animation timeline.
Pure local math — no IonQ, no API key. Hardware fidelities are replayed
client-side from the recorded runs/ library.

  GET /api/trigger?qubit=2          → timeline JSON (random seed)
  GET /api/trigger?qubit=2&seed=42  → reproducible run
  GET /api/trigger?warmup=1         → 200 {"ok": true} (warms qiskit import)

Response shape matches the Flask server's POST /trigger:
  { damaged_qubit, seed, timeline, f_damage, f_heal }
"""

import json
import random
import sys
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlparse, parse_qs

# Vercel imports this file from /var/task without putting api/ on sys.path,
# so the sibling module quantum_circuit.py isn't resolvable by default.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from quantum_circuit import simulate_all_phases

N_QUBITS = 5
N_LAYERS = 3


class handler(BaseHTTPRequestHandler):

    def do_GET(self):
        params = parse_qs(urlparse(self.path).query)

        if 'warmup' in params:
            # Module import (qiskit) already happened — container is warm.
            return self._json(200, {'ok': True})

        try:
            qubit = int(params['qubit'][0])
        except (KeyError, ValueError):
            return self._json(400, {'error': 'qubit query param required (0-4)'})
        if not (0 <= qubit < N_QUBITS):
            return self._json(400, {'error': f'qubit must be 0-{N_QUBITS - 1}'})

        try:
            seed = int(params['seed'][0])
        except (KeyError, ValueError):
            seed = random.randint(0, 9999)

        timeline, f_damage, f_heal = simulate_all_phases(
            n_qubits=N_QUBITS,
            n_layers=N_LAYERS,
            damaged_qubit=qubit,
            seed=seed,
        )

        self._json(200, {
            'damaged_qubit': qubit,
            'seed':          seed,
            'timeline':      timeline,
            'f_damage':      f_damage,
            'f_heal':        f_heal,
        })

    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

"""
server.py
=========
Quantum Butterfly Field — WebSocket bridge server.

TWO-TRACK ARCHITECTURE
-----------------------
  SIMULATOR TRACK (instant)
    - Runs on every participant trigger
    - Computes full per-layer purity + entanglement snapshots
    - Extracts f_damage and f_heal from density matrix (exact)
    - Returns complete animation timeline + fidelity in the HTTP response
    - Browser plays smooth animation immediately

  HARDWARE TRACK (async, 30–120s latency)
    - Runs two Z-basis circuits on IonQ QPU: damage-only and heal
    - Returns f_damage and f_heal when complete via WebSocket
    - Anchors the damaged butterfly's visual recovery
    - Pre-warming buffer keeps fresh results ready

PARTICIPANT INTERACTION FLOW
-----------------------------
  1. Browser detects motion → POST /trigger/{qubit_index}
  2. Server runs simulator track → returns timeline + fidelity immediately
  3. Hardware job queued in background thread
  4. Hardware completes → 'hardware_fidelity' emitted to browser socket
  5. Browser dims/desaturates damaged butterfly, then heals layer by layer
"""

import os
import threading
import queue
import logging

from dotenv import load_dotenv
load_dotenv()

import numpy as np
from flask import Flask, jsonify, request
from flask_socketio import SocketIO, emit
from flask_cors import CORS

# quantum_circuit.py lives in api/ (deployed as a Vercel function); make it importable
import sys as _sys, os as _os
_sys.path.insert(0, _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), '..', 'api'))

from quantum_circuit import (
    build_hardware_circuits,
    simulate_all_phases,
    compute_z_fidelity,
)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

N_QUBITS     = 5
N_LAYERS     = 3
SHOTS        = 300
BUFFER_SIZE  = 5
USE_HARDWARE = os.getenv('IONQ_USE_HARDWARE', 'false').lower() == 'true'
IONQ_API_KEY = os.getenv('IONQ_API_KEY', '')

logging.basicConfig(level=logging.INFO)
log = logging.getLogger('qbf')

# ---------------------------------------------------------------------------
# IonQ backend (lazy init)
# ---------------------------------------------------------------------------

_backend      = None
_backend_lock = threading.Lock()


def backend():
    global _backend
    with _backend_lock:
        if _backend is None:
            from qiskit_ionq import IonQProvider
            if not IONQ_API_KEY:
                raise ValueError('IONQ_API_KEY environment variable not set.')
            provider = IonQProvider(IONQ_API_KEY)
            name     = 'ionq_qpu.forte-enterprise-1' if USE_HARDWARE else 'ionq_simulator'
            _backend = provider.get_backend(name)
            log.info(f'Backend initialised: {name}')
    return _backend


# ---------------------------------------------------------------------------
# Flask + SocketIO
# ---------------------------------------------------------------------------

app = Flask(__name__)
app.config['SECRET_KEY'] = os.getenv('SECRET_KEY', 'qbf-dev-secret')
CORS(app)
socketio = SocketIO(app, cors_allowed_origins='*', async_mode='threading')

hardware_buffer: queue.Queue = queue.Queue(maxsize=BUFFER_SIZE)

# ---------------------------------------------------------------------------
# Hardware track
# ---------------------------------------------------------------------------

def run_hardware_job(damaged_qubit: int, seed: int, sid: str | None = None):
    """
    Submit two Z-basis circuits to IonQ: damage-only and heal.
    Computes f_damage and f_heal from shot counts.
    Emits 'hardware_fidelity' to the triggering socket when done.
    Also pushes result into the pre-warming buffer.
    """
    if not IONQ_API_KEY:
      log.info('No API key - skipping hardware track')
      payload = {
          'damaged_qubit': damaged_qubit,
          'seed':          seed,
          'source':        'local_sim',
          'f_damage':      0.15,
          'f_heal':        0.70,
      }
      if sid:
        socketio.emit('hardware_fidelity', payload, to=sid)
      return

    try:
        log.info(f'Hardware job: qubit={damaged_qubit} seed={seed}')

        circuits, _ = build_hardware_circuits(
            n_qubits=N_QUBITS,
            n_layers=N_LAYERS,
            damaged_qubit=damaged_qubit,
            seed=seed,
        )

        # Submit both Z-basis circuits
        jobs = {key: backend().run(qc, shots=SHOTS)
                for key, qc in circuits.items()}
        log.info(f'  Jobs submitted: { {k: j.job_id() for k, j in jobs.items()} }')

        counts = {key: job.result().get_counts()
                  for key, job in jobs.items()}

        # Log raw counts for sanity checking
        for key, cts in counts.items():
            total = sum(cts.values())
            # P(|0⟩) on damaged qubit
            p_zero = sum(v for bs, v in cts.items()
                         if bs[N_QUBITS - 1 - damaged_qubit] == '0') / total
            top3 = sorted(cts.items(), key=lambda x: -x[1])[:3]
            log.info(f'  {key}: {total} shots, P(|0⟩)={p_zero:.3f}, '
                     f'top counts={top3}')

        f_damage = compute_z_fidelity(
            counts['damage'], damaged_qubit, N_QUBITS, SHOTS)
        f_heal = compute_z_fidelity(
            counts['heal'], damaged_qubit, N_QUBITS, SHOTS)

        # Sanity warnings
        if f_damage > 0.7:
            log.warning(f'  Suspicious: f_damage={f_damage:.3f} > 0.7 '
                        f'(damage should reduce fidelity)')
        if f_heal < f_damage:
            log.warning(f'  Suspicious: f_heal={f_heal:.3f} < f_damage={f_damage:.3f} '
                        f'(healing should improve fidelity)')

        payload = {
            'damaged_qubit': damaged_qubit,
            'seed':          seed,
            'source':        'hardware' if USE_HARDWARE else 'ionq_simulator',
            'f_damage':      round(f_damage, 4),
            'f_heal':        round(f_heal, 4),
        }

        # Refill buffer (drop oldest if full)
        try:
            hardware_buffer.put_nowait(payload)
        except queue.Full:
            hardware_buffer.get_nowait()
            hardware_buffer.put_nowait(payload)

        if sid:
            socketio.emit('hardware_fidelity', payload, to=sid)
            log.info(f'  Emitted to {sid}: f_damage={f_damage:.4f} f_heal={f_heal:.4f}')

    except Exception as e:
        log.error(f'Hardware job failed: {e}')
        if sid:
            socketio.emit('hardware_error', {'error': str(e)}, to=sid)


def prefill_hardware_buffer():
    """Pre-warm buffer on startup so first interactions have a preview."""
    log.info('Pre-warming hardware buffer...')
    for i in range(BUFFER_SIZE):
        run_hardware_job(
            damaged_qubit=i % N_QUBITS,
            seed=1000 + i,
            sid=None,
        )
    log.info('Buffer ready.')

# ---------------------------------------------------------------------------
# HTTP endpoints
# ---------------------------------------------------------------------------

@app.route('/health')
def health():
    return jsonify({
        'status':        'ok',
        'hardware_mode': USE_HARDWARE,
        'buffer_depth':  hardware_buffer.qsize(),
        'n_qubits':      N_QUBITS,
        'n_layers':      N_LAYERS,
    })


@app.route('/trigger/<int:qubit_index>', methods=['POST'])
def trigger(qubit_index: int):
    """
    Called by the browser on participant motion.

    Returns immediately with the full simulator animation timeline.
    Launches a hardware job in the background.
    Hardware result arrives later via 'hardware_fidelity' WebSocket event.
    """
    if not (0 <= qubit_index < N_QUBITS):
        return jsonify({'error': f'qubit_index must be 0–{N_QUBITS - 1}'}), 400

    body      = request.get_json(silent=True) or {}
    seed      = int(body.get('seed', np.random.randint(0, 9999)))
    socket_id = body.get('socket_id')

    # --- SIMULATOR TRACK: instant ---
    timeline, f_damage, f_heal = simulate_all_phases(
        n_qubits=N_QUBITS,
        n_layers=N_LAYERS,
        damaged_qubit=qubit_index,
        seed=seed,
    )
    log.info(f'Simulator: {len(timeline)} snapshots for qubit={qubit_index}, '
             f'f_damage={f_damage:.4f}, f_heal={f_heal:.4f}')

    # --- HARDWARE TRACK: background ---
    threading.Thread(
        target=run_hardware_job,
        args=(qubit_index, seed, socket_id),
        daemon=True,
    ).start()

    # Pull buffered fidelity preview (from a previous run)
    buffered = None
    try:
        buffered = hardware_buffer.get_nowait()
    except queue.Empty:
        pass

    return jsonify({
        'damaged_qubit':     qubit_index,
        'seed':              seed,
        'timeline':          timeline,
        'f_damage':          f_damage,
        'f_heal':            f_heal,
        'buffered_fidelity': buffered,
        'hardware_pending':  True,
    })

# ---------------------------------------------------------------------------
# WebSocket events
# ---------------------------------------------------------------------------

@socketio.on('connect')
def on_connect():
    log.info(f'Client connected: {request.sid}')
    emit('connected', {
        'sid':      request.sid,
        'n_qubits': N_QUBITS,
        'hardware': USE_HARDWARE,
    })


@socketio.on('disconnect')
def on_disconnect():
    log.info(f'Client disconnected: {request.sid}')


@socketio.on('ping_buffer')
def on_ping_buffer():
    """Client can request a buffered result at any time."""
    try:
        emit('hardware_fidelity', hardware_buffer.get_nowait())
    except queue.Empty:
        emit('buffer_empty', {})


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == '__main__':
    log.info('=== Quantum Butterfly Field — server ===')
    log.info(f'  Hardware : {USE_HARDWARE}')
    log.info(f'  Qubits   : {N_QUBITS} (+1 ancilla)')
    log.info(f'  Layers   : {N_LAYERS}')
    log.info(f'  Shots    : {SHOTS}')

    threading.Thread(target=prefill_hardware_buffer, daemon=True).start()
    socketio.run(app, host='0.0.0.0', port=5001, debug=False,
                 allow_unsafe_werkzeug=True)

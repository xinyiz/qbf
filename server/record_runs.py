#!/usr/bin/env python3
"""
record_runs.py
==============
Quantum Butterfly Field — offline run recorder.

RECORD-OFFLINE / REPLAY-LIVE
-----------------------------
Hardware queues can take hours and runs cost credits, so the live site
never talks to IonQ. Instead this CLI records complete runs ahead of
time; each run is a self-contained JSON in runs/ that the frontend
replays (picking one at random per visit). The API key never leaves
server/.env.

Each run file contains:
  - the full simulator timeline (per-layer purities + QMI matrices)
  - exact simulator fidelities (f_damage, f_heal)
  - hardware track: IonQ job IDs, shot counts, and Z-basis fidelities

RESUMABLE RECORDING
-------------------
Job IDs are written to the run file immediately after submission, so it
is always safe to interrupt and finish later with `poll`.

USAGE
-----
  python record_runs.py record --qubit 2 --seed 42    # submit one run
  python record_runs.py record --all --seeds 2        # 2 seeds x 5 qubits
  python record_runs.py poll                          # complete pending runs
  python record_runs.py poll --wait                   # block until all done
  python record_runs.py status                        # list runs + states
  python record_runs.py manifest                      # rebuild manifest.json
"""

import argparse
import glob
import json
import os
import sys
import threading
import time
from datetime import datetime, timezone

from dotenv import load_dotenv
load_dotenv()

# quantum_circuit.py lives in api/ (deployed as a Vercel function); make it importable
import sys as _sys, os as _os
_sys.path.insert(0, _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), '..', 'api'))

from quantum_circuit import (
    build_hardware_circuits,
    simulate_all_phases,
    compute_z_fidelity,
    generate_gate_sequence,
    validate_gate_structure,
    validate_circuit_physics,
)

# ---------------------------------------------------------------------------
# Configuration (mirrors server.py)
# ---------------------------------------------------------------------------

N_QUBITS     = 5
N_LAYERS     = 3
SHOTS        = 300
USE_HARDWARE = os.getenv('IONQ_USE_HARDWARE', 'false').lower() == 'true'
IONQ_API_KEY = os.getenv('IONQ_API_KEY', '')
BACKEND_NAME = 'ionq_qpu.forte-enterprise-1' if USE_HARDWARE else 'ionq_simulator'

RUNS_DIR = os.path.normpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'runs'))

POLL_INTERVAL = 30  # seconds between job status checks in --wait mode

# Recorded runs are the permanent replay library, so require a stronger
# exact-sim recovery than the live track's 0.6 validation floor.
MIN_HEAL_FIDELITY = 0.65
SEED_SCAN_LIMIT   = 50  # max forward scan from the requested seed

# ---------------------------------------------------------------------------
# IonQ backend (lazy init)
# ---------------------------------------------------------------------------

_backend      = None
_backend_lock = threading.Lock()


def backend():
    global _backend
    with _backend_lock:
        if _backend is None:
            if not IONQ_API_KEY:
                sys.exit('IONQ_API_KEY not set in server/.env — cannot record.')
            from qiskit_ionq import IonQProvider
            provider = IonQProvider(IONQ_API_KEY)
            _backend = provider.get_backend(BACKEND_NAME)
            print(f'Backend: {BACKEND_NAME}')
    return _backend


# ---------------------------------------------------------------------------
# Run file helpers
# ---------------------------------------------------------------------------

def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def run_path(timestamp, seed, damaged_qubit):
    return os.path.join(RUNS_DIR, f'run_{timestamp}_seed{seed}_q{damaged_qubit}.json')


def load_run(path):
    with open(path) as f:
        return json.load(f)


def save_run(path, run):
    os.makedirs(RUNS_DIR, exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(run, f, indent=1)
    os.replace(tmp, path)


def all_run_files():
    return sorted(glob.glob(os.path.join(RUNS_DIR, 'run_*.json')))


# ---------------------------------------------------------------------------
# Record — simulator timeline + hardware job submission
# ---------------------------------------------------------------------------

def find_valid_seed(damaged_qubit, start_seed):
    """Scan forward from start_seed to the first seed passing all checks.

    Hardware jobs cost credits, so a seed must pass structural + physics
    validation (with the stricter MIN_HEAL_FIDELITY) before anything is
    submitted. The returned seed is the one actually recorded — no silent
    substitution downstream (the internal validated-sequence retry never
    fires because the seed already passes on its first attempt).
    """
    for offset in range(SEED_SCAN_LIMIT):
        seed = start_seed + offset
        layers = generate_gate_sequence(N_QUBITS, N_LAYERS, seed)
        errors = (validate_gate_structure(layers, N_QUBITS)
                  or validate_circuit_physics(layers, N_QUBITS, damaged_qubit,
                                              min_fidelity=MIN_HEAL_FIDELITY))
        if not errors:
            if offset:
                print(f'  Seed {start_seed} failed checks — using seed {seed}')
            return seed
        print(f'  Seed {seed} rejected: {errors}')
    sys.exit(f'No valid seed in [{start_seed}, {start_seed + SEED_SCAN_LIMIT}) '
             f'for qubit {damaged_qubit}.')


def record_run(damaged_qubit, seed):
    """Validate seed, run simulator track, submit hardware circuits, save JSON.

    Returns the seed actually used (>= requested seed after forward scan).
    """
    print(f'\n=== Recording: qubit={damaged_qubit} requested seed={seed} ===')
    seed = find_valid_seed(damaged_qubit, seed)

    # Simulator track — instant, exact
    timeline, sim_f_damage, sim_f_heal = simulate_all_phases(
        n_qubits=N_QUBITS, n_layers=N_LAYERS,
        damaged_qubit=damaged_qubit, seed=seed)
    print(f'  Simulator: {len(timeline)} snapshots, '
          f'f_damage={sim_f_damage:.4f}, f_heal={sim_f_heal:.4f}')

    # Hardware track — submit both Z-basis circuits
    circuits, _ = build_hardware_circuits(
        n_qubits=N_QUBITS, n_layers=N_LAYERS,
        damaged_qubit=damaged_qubit, seed=seed)
    jobs = {key: backend().run(qc, shots=SHOTS) for key, qc in circuits.items()}
    job_ids = {key: job.job_id() for key, job in jobs.items()}
    print(f'  Jobs submitted: {job_ids}')

    timestamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    run = {
        'version':       1,
        'created_at':    _now_iso(),
        'seed':          seed,
        'damaged_qubit': damaged_qubit,
        'n_qubits':      N_QUBITS,
        'n_layers':      N_LAYERS,
        'shots':         SHOTS,
        'backend':       BACKEND_NAME,
        'source':        'hardware' if USE_HARDWARE else 'ionq_simulator',
        'timeline':      timeline,
        'sim':           {'f_damage': sim_f_damage, 'f_heal': sim_f_heal},
        'hardware': {
            'status':       'pending',
            'jobs':         job_ids,
            'submitted_at': _now_iso(),
        },
    }
    path = run_path(timestamp, seed, damaged_qubit)
    save_run(path, run)  # job IDs persisted immediately — safe to interrupt
    print(f'  Saved: {os.path.relpath(path)}')
    return seed


# ---------------------------------------------------------------------------
# Poll — complete pending runs from saved job IDs
# ---------------------------------------------------------------------------

def try_complete_run(path):
    """Check a pending run's jobs; finalize if both are done.

    Returns 'complete', 'pending', or 'failed'.
    """
    run = load_run(path)
    hw = run['hardware']
    if hw['status'] != 'pending':
        return hw['status']

    from qiskit.providers.jobstatus import JobStatus
    counts = {}
    for key, job_id in hw['jobs'].items():
        job = backend().retrieve_job(job_id)
        status = job.status()
        if status in (JobStatus.ERROR, JobStatus.CANCELLED):
            hw['status'] = 'failed'
            hw['error'] = f'{key} job {job_id}: {status.name}'
            save_run(path, run)
            print(f'  FAILED {os.path.basename(path)}: {hw["error"]}')
            return 'failed'
        if status is not JobStatus.DONE:
            print(f'  {os.path.basename(path)}: {key} job {status.name}')
            return 'pending'
        counts[key] = job.result().get_counts()

    dq = run['damaged_qubit']
    nq = run['n_qubits']
    f_damage = compute_z_fidelity(counts['damage'], dq, nq,
                                  sum(counts['damage'].values()))
    f_heal = compute_z_fidelity(counts['heal'], dq, nq,
                                sum(counts['heal'].values()))
    hw.update({
        'status':       'complete',
        'completed_at': _now_iso(),
        'f_damage':     round(f_damage, 4),
        'f_heal':       round(f_heal, 4),
        'counts':       counts,
    })
    save_run(path, run)
    print(f'  COMPLETE {os.path.basename(path)}: '
          f'f_damage={f_damage:.4f} f_heal={f_heal:.4f}')
    return 'complete'


def poll(wait=False):
    while True:
        pending = [p for p in all_run_files()
                   if load_run(p)['hardware']['status'] == 'pending']
        if not pending:
            print('No pending runs.')
            break
        print(f'Polling {len(pending)} pending run(s)...')
        still_pending = [p for p in pending if try_complete_run(p) == 'pending']
        if not still_pending:
            break
        if not wait:
            print(f'{len(still_pending)} run(s) still pending — '
                  f're-run `poll` later or use --wait.')
            return
        print(f'{len(still_pending)} still pending; sleeping {POLL_INTERVAL}s...')
        time.sleep(POLL_INTERVAL)
    write_manifest()


# ---------------------------------------------------------------------------
# Manifest — index for frontend random playback
# ---------------------------------------------------------------------------

def write_manifest():
    """Rebuild runs/manifest.json from run files on disk.

    `by_qubit` maps damaged_qubit -> list of hardware-complete run files,
    so the frontend can pick one at random for the triggered qubit.
    """
    runs = []
    by_qubit = {str(q): [] for q in range(N_QUBITS)}
    for path in all_run_files():
        run = load_run(path)
        fname = os.path.basename(path)
        hw = run['hardware']
        runs.append({
            'file':          fname,
            'seed':          run['seed'],
            'damaged_qubit': run['damaged_qubit'],
            'backend':       run['backend'],
            'source':        run.get('source', 'unknown'),
            'created_at':    run['created_at'],
            'status':        hw['status'],
            'f_damage_hw':   hw.get('f_damage'),
            'f_heal_hw':     hw.get('f_heal'),
        })
        if hw['status'] == 'complete':
            by_qubit[str(run['damaged_qubit'])].append(fname)

    manifest = {
        'generated_at': _now_iso(),
        'n_qubits':     N_QUBITS,
        'runs':         runs,
        'by_qubit':     by_qubit,
    }
    os.makedirs(RUNS_DIR, exist_ok=True)
    path = os.path.join(RUNS_DIR, 'manifest.json')
    with open(path, 'w') as f:
        json.dump(manifest, f, indent=1)
    complete = sum(1 for r in runs if r['status'] == 'complete')
    print(f'Manifest: {len(runs)} run(s), {complete} complete '
          f'-> {os.path.relpath(path)}')


# ---------------------------------------------------------------------------
# Status
# ---------------------------------------------------------------------------

def show_status():
    files = all_run_files()
    if not files:
        print(f'No runs in {RUNS_DIR}')
        return
    for path in files:
        run = load_run(path)
        hw = run['hardware']
        fid = (f"f_damage={hw['f_damage']} f_heal={hw['f_heal']}"
               if hw['status'] == 'complete' else hw.get('error', ''))
        print(f"{os.path.basename(path):48s} q{run['damaged_qubit']} "
              f"seed={run['seed']:<5d} {run['backend']:24s} "
              f"{hw['status']:8s} {fid}")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='cmd', required=True)

    p_rec = sub.add_parser('record', help='record new run(s)')
    p_rec.add_argument('--qubit', type=int, help='damaged qubit (0-4)')
    p_rec.add_argument('--seed', type=int, help='circuit seed')
    p_rec.add_argument('--all', action='store_true',
                       help='record runs for every qubit')
    p_rec.add_argument('--seeds', type=int, default=1,
                       help='seeds per qubit with --all (default 1)')
    p_rec.add_argument('--seed-base', type=int, default=None,
                       help='base seed with --all (default: time-derived)')
    p_rec.add_argument('--wait', action='store_true',
                       help='poll until hardware jobs complete')

    p_poll = sub.add_parser('poll', help='complete pending runs')
    p_poll.add_argument('--wait', action='store_true',
                        help='keep polling until all runs resolve')

    sub.add_parser('manifest', help='rebuild runs/manifest.json')
    sub.add_parser('status', help='list runs and their states')

    args = parser.parse_args()

    if args.cmd == 'record':
        if args.all:
            base = args.seed_base
            if base is None:
                base = int(time.time()) % 100000
            for q in range(N_QUBITS):
                seed = base + q * 100
                for _ in range(args.seeds):
                    # continue past the seed actually used (forward scan may
                    # have advanced it) so batch seeds never collide
                    seed = record_run(q, seed) + 1
        elif args.qubit is not None:
            if not (0 <= args.qubit < N_QUBITS):
                sys.exit(f'--qubit must be 0-{N_QUBITS - 1}')
            seed = args.seed if args.seed is not None else int(time.time()) % 100000
            record_run(args.qubit, seed)
        else:
            sys.exit('record needs --qubit N or --all')
        poll(wait=args.wait)
    elif args.cmd == 'poll':
        poll(wait=args.wait)
    elif args.cmd == 'manifest':
        write_manifest()
    elif args.cmd == 'status':
        show_status()


if __name__ == '__main__':
    main()

# Quantum Butterfly Field

An interactive visualization of the self-healing quantum information
protocol (Sinitsyn & Yan 2020, *PRL* 125, 040605). Five butterflies are
five qubits: their information is scrambled across the field, one is
damaged, and reversing the scrambling recovers what was lost.

## Architecture

Two tracks of quantum data drive the visuals:

- **Simulator track (live, every visit)** — exact statevector simulation
  of the full protocol, computed on demand by a serverless function
  (`api/trigger.py`). Returns per-layer purities, pairwise entanglement
  (QMI), and exact fidelities. Pure math, no API key.
- **Hardware track (recorded)** — Z-basis fidelities (`f_damage`,
  `f_heal`) from real IonQ runs, recorded offline with
  `server/record_runs.py` and replayed from the `runs/` library. The
  IonQ API key never leaves `server/.env`.

## Structure

```
index.html              entry point (storyboard + interactive modes)
src/
  entangle.js           main app
  config.js             tunable constants
  physics/              chaotic attractors + flow fields
  render/               WebGL pipeline, shaders, threads, background
  quantum/              circuit controller, timeline, server connection
  story/                storyboard phase machine
  overlay/              React overlay (story text, physics panel)
assets/textures/        butterfly mask / luminance / bump maps
api/
  trigger.py            Vercel serverless function — live simulator track
  quantum_circuit.py    circuit construction + exact simulation (shared)
runs/                   recorded hardware runs + manifest.json
server/                 local dev server + recording CLI (not deployed)
```

## Local development

Static frontend (serverless mode needs a deployed function — see below):

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Full live mode with the Flask server (simulator + real hardware track):

```sh
cd server
python3 -m venv venv && venv/bin/pip install -r requirements.txt
# put IONQ_API_KEY=... in server/.env  (IONQ_USE_HARDWARE=true for real QPU)
venv/bin/python server.py
# open http://localhost:8000/?live=1
```

To test the serverless function locally, `vercel dev` runs both the
static site and `api/trigger.py`.

## Recording hardware runs

Runs are recorded offline (hardware queues can take hours; recording is
resumable — job IDs are saved immediately):

```sh
cd server
venv/bin/python record_runs.py record --qubit 2 --seed 42   # one run
venv/bin/python record_runs.py record --all --seeds 2       # 2 per qubit
venv/bin/python record_runs.py poll --wait                  # finish pending
venv/bin/python record_runs.py status                       # inspect
```

Completed runs land in `runs/` with an auto-generated `manifest.json`.
Commit them — the deployed site picks a random recorded run per visit
for the hardware fidelities.

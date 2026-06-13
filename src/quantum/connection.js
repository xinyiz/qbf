/**
 * connection.js
 * =============
 * Backend communication with two modes:
 *
 *   SERVERLESS (default) — live simulator timeline from the Vercel function
 *     GET /api/trigger?qubit=N. Hardware fidelities are replayed from the
 *     recorded runs library (runs/manifest.json): a random hardware-complete
 *     run for the same qubit is delivered through the usual callback after
 *     a realistic delay. No API key anywhere near the client.
 *
 *   LIVE (?live=1) — local Flask + Socket.IO server on localhost:5001,
 *     which also submits real IonQ hardware jobs (dev / recording mode).
 *
 * Usage (same in both modes):
 *   import { connect, triggerInteraction, onHardwareFidelity } from './connection.js';
 *   connect();
 *   onHardwareFidelity(data => { ... });
 *   const response = await triggerInteraction(2);
 */

const LIVE_MODE = new URLSearchParams(window.location.search).has('live');
const SERVER_URL = 'http://localhost:5001';

// Replayed hardware fidelity arrives 8–15s after trigger (real hardware
// takes 30–120s; this keeps the beat without stalling the piece).
const REPLAY_DELAY_MIN_MS = 8000;
const REPLAY_DELAY_MAX_MS = 15000;

let socket = null;
let hardwareFidelityCallback = null;
let manifestPromise = null;

/**
 * Register a callback for when hardware fidelity results arrive.
 * The callback receives: { damaged_qubit, f_damage, f_heal, source }
 */
export function onHardwareFidelity(callback) {
  hardwareFidelityCallback = callback;
}

/**
 * Open the backend connection. Call once at startup.
 * Serverless mode: warms the function (qiskit import) and prefetches the
 * recorded-runs manifest so the trigger moment has zero extra latency.
 */
export function connect() {
  if (!LIVE_MODE) {
    fetch('/api/trigger?warmup=1').catch(() => {});
    manifestPromise = fetch('/runs/manifest.json')
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    console.log('[QBF] Serverless mode — live simulator + recorded hardware fidelities');
    return;
  }

  // `io` is a global from the socket.io CDN script in index.html
  socket = io(SERVER_URL);

  socket.on('connected', (data) => {
    console.log(`[QBF] Connected to server (sid: ${data.sid}, qubits: ${data.n_qubits})`);
  });

  socket.on('hardware_fidelity', (data) => {
    console.log(`[QBF] Hardware fidelity: qubit=${data.damaged_qubit} f_damage=${data.f_damage} f_heal=${data.f_heal}`);
    if (hardwareFidelityCallback) {
      hardwareFidelityCallback(data);
    }
  });

  socket.on('hardware_error', (data) => {
    console.warn(`[QBF] Hardware error: ${data.error}`);
  });

  socket.on('disconnect', () => {
    console.log('[QBF] Disconnected from server');
  });
}

/**
 * Tell the backend a participant touched a qubit.
 *
 * Returns { timeline, damaged_qubit, seed, f_damage, f_heal } — the full
 * simulator animation timeline, computed live in both modes.
 * Hardware fidelity arrives later via the onHardwareFidelity callback.
 */
export async function triggerInteraction(qubitIndex) {
  if (!LIVE_MODE) {
    // Pick the recorded hardware run FIRST and simulate its exact seed, so
    // the visual timeline and the replayed hardware fidelities describe the
    // same circuit. f_heal is circuit-specific — quoting it against a
    // different random circuit would be physically wrong.
    const run = await pickRecordedRun(qubitIndex);
    const seed = run ? run.seed : Math.floor(Math.random() * 9999);
    const response = await fetch(`/api/trigger?qubit=${qubitIndex}&seed=${seed}`);
    if (!response.ok) {
      throw new Error(`Simulator function error: ${response.status}`);
    }
    if (run) scheduleRecordedFidelity(run);
    return response.json();
  }

  const seed = Math.floor(Math.random() * 9999);

  const response = await fetch(`${SERVER_URL}/trigger/${qubitIndex}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      seed,
      socket_id: socket?.id,
    }),
  });

  if (!response.ok) {
    throw new Error(`Server error: ${response.status}`);
  }

  return response.json();
}

/**
 * Pick a random hardware-complete recorded run for this qubit. Returns null
 * if the manifest is missing or has no matching run — the caller then falls
 * back to a random-seed simulation with no hardware replay (the simulator
 * fidelities in the timeline already cover the visuals). Runs for other
 * qubits are never used: their circuits are different unitaries, so their
 * fidelities don't describe what's on screen.
 */
async function pickRecordedRun(qubitIndex) {
  const manifest = await manifestPromise;
  if (!manifest) return null;

  const files = manifest.by_qubit?.[String(qubitIndex)] ?? [];
  const runs = files
    .map((file) => manifest.runs.find((r) => r.file === file))
    .filter((r) => r && r.status === 'complete');
  if (runs.length === 0) return null;

  return runs[Math.floor(Math.random() * runs.length)];
}

/**
 * Deliver a recorded run's hardware fidelities through the standard
 * callback after a hardware-like delay.
 */
function scheduleRecordedFidelity(run) {
  const delay = REPLAY_DELAY_MIN_MS
    + Math.random() * (REPLAY_DELAY_MAX_MS - REPLAY_DELAY_MIN_MS);

  setTimeout(() => {
    const payload = {
      damaged_qubit: run.damaged_qubit,
      seed: run.seed,
      source: run.source,
      f_damage: run.f_damage_hw,
      f_heal: run.f_heal_hw,
    };
    console.log(`[QBF] Recorded hardware fidelity (${run.file}): f_damage=${payload.f_damage} f_heal=${payload.f_heal}`);
    if (hardwareFidelityCallback) {
      hardwareFidelityCallback(payload);
    }
  }, delay);
}

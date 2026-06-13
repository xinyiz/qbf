/**
 * quantumTimeline.js
 * ==================
 * Timeline state manager for quantum circuit data.
 *
 * Stores the server's snapshot timeline and provides direct access
 * to quantum observables (purity, entanglement) for the render loop.
 *
 * Usage:
 *   import * as timeline from './quantumTimeline.js';
 *   timeline.load(serverResponse.timeline, serverResponse.damaged_qubit);
 *   timeline.commitQuantumState(); // snap values from current snapshot
 *   const ent = timeline.getEntanglement(i, j);
 */

const NUM_QUBITS = 5;

// --- Timeline data ---
let snapshots = [];
let snapshotIndex = 0;
let damagedQubit = -1;
let loaded = false;

// --- Fidelity values (normalized [0, 1]) ---
let fDamage = 0;
let fHeal = 0;

// --- Current quantum state (snapped from snapshots on commit) ---
const currentEntanglement = Array.from({ length: NUM_QUBITS }, () => new Float32Array(NUM_QUBITS));
const currentPurity = new Float32Array(NUM_QUBITS);
let maxQmi = 0; // global max QMI across all snapshots (computed on load)

/**
 * Load a timeline from the server response.
 * @param {Array} timelineData - snapshot array
 * @param {number} damaged - damaged qubit index
 * @param {number} fDmg - normalized damage fidelity [0,1]
 * @param {number} fHl - normalized heal fidelity [0,1]
 */
export function load(timelineData, damaged, fDmg = 0, fHl = 0) {
  snapshots = timelineData;
  damagedQubit = damaged;
  fDamage = fDmg;
  fHeal = fHl;
  snapshotIndex = 0;
  loaded = true;

  // Compute global max QMI across all snapshots for normalization
  maxQmi = 0;
  for (const snap of snapshots) {
    const ent = snap.entanglement;
    for (let i = 0; i < NUM_QUBITS; i++) {
      for (let j = i + 1; j < NUM_QUBITS; j++) {
        if (ent[i][j] > maxQmi) maxQmi = ent[i][j];
      }
    }
  }

  if (snapshots.length > 0) {
    commitQuantumState();
  }
}

/**
 * Advance to the next snapshot for gate reading.
 * Does NOT update quantum state — call commitQuantumState() separately.
 * Returns true if advanced, false if already at end.
 */
export function advanceSnapshot() {
  if (!loaded || snapshotIndex >= snapshots.length - 1) return false;
  snapshotIndex++;
  return true;
}

/**
 * Snap entanglement/purity to current snapshot values immediately.
 */
export function commitQuantumState() {
  if (!loaded) return;
  const snap = snapshots[snapshotIndex];
  if (!snap) return;

  for (const q of snap.qubits) {
    const p = q.purity;
    currentPurity[q.id] = (p != null && !Number.isNaN(p)) ? p : 1.0;
  }
  const ent = snap.entanglement;
  for (let i = 0; i < NUM_QUBITS; i++) {
    for (let j = 0; j < NUM_QUBITS; j++) {
      currentEntanglement[i][j] = ent[i][j];
    }
  }
}

/**
 * Step backward one snapshot. Snaps quantum state immediately.
 * Returns true if stepped, false if already at start.
 */
export function stepBack() {
  if (!loaded || snapshotIndex <= 0) return false;
  snapshotIndex--;
  commitQuantumState();
  return true;
}

/**
 * Get current entanglement value for a pair.
 */
export function getEntanglement(i, j) {
  if (!loaded) return 0;
  return currentEntanglement[i][j];
}

/**
 * Get the full current entanglement matrix (read-only reference).
 */
export function getCurrentEntanglement() {
  return currentEntanglement;
}

/**
 * Get current purity for a qubit.
 */
export function getPurity(i) {
  if (!loaded) return 1.0;
  return currentPurity[i];
}

/**
 * Get the gate list for the current snapshot.
 */
export function getCurrentGates() {
  if (!loaded || !snapshots[snapshotIndex]) return [];
  return snapshots[snapshotIndex].gates || [];
}

/**
 * Get the current phase: 'init' | 'scramble' | 'damage' | 'heal'
 */
export function getCurrentPhase() {
  if (!loaded || !snapshots[snapshotIndex]) return 'init';
  return snapshots[snapshotIndex].phase;
}

/** Current snapshot index. */
export function getSnapshotIndex() { return snapshotIndex; }

/** Total number of snapshots. */
export function getSnapshotCount() { return snapshots.length; }

/** Which qubit was damaged. */
export function getDamagedQubit() { return damagedQubit; }

/** Guard: is quantum data loaded? */
export function isLoaded() { return loaded; }

/** Global max QMI across all snapshots (for normalization). */
export function getMaxQmi() { return maxQmi; }

/** Normalized damage fidelity [0, 1] (0 = no recovery, 1 = perfect). */
export function getFDamage() { return fDamage; }

/** Normalized heal fidelity [0, 1]. */
export function getFHeal() { return fHeal; }

/** Update fidelity values (e.g. when hardware results arrive). */
export function setFidelity(fDmg, fHl) {
  fDamage = fDmg;
  fHeal = fHl;
}

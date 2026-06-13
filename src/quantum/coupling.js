// --- Per-Pair Coupling State ---
// Manages butterfly-butterfly attraction and field detachment
// driven by CX gate firings from the quantum circuit timeline.

const NUM_BUTTERFLIES = 5;
const LERP_RATE = 0.02;

// Pair coupling target when CX gate fires
const CX_PAIR_STRENGTH = 0.3;
// Field coupling target when butterfly is dancing (detached from field)
const CX_FIELD_DETACH = 0.2;
// Default field attachment
const DEFAULT_FIELD_COUPLING = 1.0;

// Current coupling values (lerped toward targets each frame)
const pairCoupling = new Float32Array(NUM_BUTTERFLIES * NUM_BUTTERFLIES);
const fieldCoupling = new Float32Array(NUM_BUTTERFLIES);

// Target values
const pairTarget = new Float32Array(NUM_BUTTERFLIES * NUM_BUTTERFLIES);
const fieldTarget = new Float32Array(NUM_BUTTERFLIES);

// Initialize defaults
for (let i = 0; i < NUM_BUTTERFLIES; i++) {
  fieldCoupling[i] = DEFAULT_FIELD_COUPLING;
  fieldTarget[i] = DEFAULT_FIELD_COUPLING;
}

/**
 * Fire a CX gate between butterfly i and j.
 * Increases pair coupling, decreases field attachment.
 */
export function fireCXGate(i, j) {
  if (i < 0 || i >= NUM_BUTTERFLIES || j < 0 || j >= NUM_BUTTERFLIES) return;
  pairTarget[i * NUM_BUTTERFLIES + j] = CX_PAIR_STRENGTH;
  pairTarget[j * NUM_BUTTERFLIES + i] = CX_PAIR_STRENGTH;
  fieldTarget[i] = CX_FIELD_DETACH;
  fieldTarget[j] = CX_FIELD_DETACH;
}

/**
 * Release a CX gate between butterfly i and j.
 * Pair coupling and field attachment return to defaults.
 */
export function releaseCXGate(i, j) {
  if (i < 0 || i >= NUM_BUTTERFLIES || j < 0 || j >= NUM_BUTTERFLIES) return;
  pairTarget[i * NUM_BUTTERFLIES + j] = 0;
  pairTarget[j * NUM_BUTTERFLIES + i] = 0;
  fieldTarget[i] = DEFAULT_FIELD_COUPLING;
  fieldTarget[j] = DEFAULT_FIELD_COUPLING;
}

/**
 * Lerp current values toward targets. Call once per frame.
 */
export function updateCoupling() {
  const n2 = NUM_BUTTERFLIES * NUM_BUTTERFLIES;
  for (let k = 0; k < n2; k++) {
    pairCoupling[k] += (pairTarget[k] - pairCoupling[k]) * LERP_RATE;
  }
  for (let i = 0; i < NUM_BUTTERFLIES; i++) {
    fieldCoupling[i] += (fieldTarget[i] - fieldCoupling[i]) * LERP_RATE;
  }
}

export function getPairCoupling() {
  return pairCoupling;
}

export function getFieldCoupling() {
  return fieldCoupling;
}

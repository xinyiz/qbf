// --- Attractor Physics Engine ---
// Converted from qbf-immersive/attractors.js to ES module
// Supports Thomas (field) and Four-Wing (butterfly) attractors
// with per-pair coupling driven by quantum circuit gates

import * as THREE from 'three';

const THOMAS_TIME_SCALE = 25.0;
const FOURWING_TIME_SCALE = 8.0;
const NOISE_AMPLITUDE = 0.001;
const NOISE_INTERVAL = 200;

export function stepThomasWithB(state, b, dt) {
  const tdt = dt * THOMAS_TIME_SCALE;
  const dx = (Math.sin(state.y) - b * state.x) * tdt;
  const dy = (Math.sin(state.z) - b * state.y) * tdt;
  const dz = (Math.sin(state.x) - b * state.z) * tdt;
  state.x += dx;
  state.y += dy;
  state.z += dz;
}

export function stepFourWing(state, params, dt) {
  const tdt = dt * FOURWING_TIME_SCALE;
  const { x, y, z } = state;
  state.x += (-params.a * x + params.b * y * z) * tdt;
  state.y += (-params.c * y * y * y + params.d * x * z + params.p1 * Math.tanh(y + params.g)) * tdt;
  state.z += (params.e * z - params.f * x * y) * tdt;
}

export function clampState(state, limit) {
  state.x = Math.max(-limit, Math.min(limit, state.x));
  state.y = Math.max(-limit, Math.min(limit, state.y));
  state.z = Math.max(-limit, Math.min(limit, state.z));
  if (isNaN(state.x) || isNaN(state.y) || isNaN(state.z)) {
    state.x = 1.0; state.y = 1.0; state.z = 1.0;
  }
}

export function perturbIfNeeded(attractor, frameCount) {
  if (frameCount % NOISE_INTERVAL !== 0) return;
  const s = attractor.state;
  s.x += (Math.random() - 0.5) * 2 * NOISE_AMPLITUDE;
  s.y += (Math.random() - 0.5) * 2 * NOISE_AMPLITUDE;
  s.z += (Math.random() - 0.5) * 2 * NOISE_AMPLITUDE;
}

export function shiftPath(attractor) {
  const buf = attractor.pathBuf;
  const len = attractor.pathLength;
  attractor.head = (attractor.head + 1) % len;
  const idx = attractor.head * 3;
  const s = attractor.state;
  const sc = attractor.scale;
  const off = attractor.offset;

  if (attractor.type === 'fourwing') {
    const faceOn = 1.5;
    const s25 = attractor.tilt;
    const c25 = faceOn;
    let viewX = s.x;
    let viewY = s.z * c25 + s.y * s25;
    let viewZ = -s.z * s25 + s.y * c25;
    const r = attractor.rotation;
    if (r !== 0) {
      const cr = Math.cos(r), sr = Math.sin(r);
      const rx = viewX * cr - viewY * sr;
      const ry = viewX * sr + viewY * cr;
      viewX = rx;
      viewY = ry;
    }
    buf[idx]     = viewX * sc + off.x;
    buf[idx + 1] = viewY * sc + off.y;
    buf[idx + 2] = viewZ * sc + off.z;
  } else {
    buf[idx]     = s.x * sc + off.x;
    buf[idx + 1] = s.y * sc + off.y;
    buf[idx + 2] = s.z * sc + off.z;
  }
}

// Incrementally expand bounding sphere with only the new head point (O(1) per frame)
export function expandBounds(attractor) {
  const buf = attractor.pathBuf;
  const idx = attractor.head * 3;
  const px = buf[idx], py = buf[idx + 1], pz = buf[idx + 2];
  const c = attractor.bounds.center;
  const dx = px - c.x, dy = py - c.y, dz = pz - c.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (dist > attractor.bounds.radius) {
    attractor.bounds.radius = dist;
  }
}

export function computeBounds(attractor) {
  const buf = attractor.pathBuf;
  const len = attractor.pathLength;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < len * 3; i += 3) {
    cx += buf[i];
    cy += buf[i + 1];
    cz += buf[i + 2];
  }
  cx /= len; cy /= len; cz /= len;

  let maxR2 = 0;
  for (let i = 0; i < len * 3; i += 3) {
    const dx = buf[i] - cx;
    const dy = buf[i + 1] - cy;
    const dz = buf[i + 2] - cz;
    maxR2 = Math.max(maxR2, dx * dx + dy * dy + dz * dz);
  }

  attractor.bounds.center.set(cx, cy, cz);
  attractor.bounds.radius = Math.sqrt(maxR2);
}

export function prewarm(attractor, steps, stepsPerPoint, dt) {
  if (!attractor.pathBuf) {
    // No ring buffer — just step the state to settle into attractor
    for (let w = 0; w < steps; w++) {
      attractor.step(attractor.state, dt);
    }
    return;
  }
  const len = attractor.pathLength;
  const fillSteps = len * stepsPerPoint;
  const startFill = Math.max(0, steps - fillSteps);
  for (let w = 0; w < steps; w++) {
    attractor.step(attractor.state, dt);
    if (w >= startFill && (w - startFill) % stepsPerPoint === 0) {
      shiftPath(attractor);
    }
  }
  computeBounds(attractor);
}

/** Compute transformed local position for a four-wing attractor (no buffer needed). */
export function getFourWingLocal(attractor) {
  const s = attractor.state;
  const sc = attractor.scale;
  const off = attractor.offset;
  const faceOn = 1.5;
  let viewX = s.x;
  let viewY = s.z * faceOn + s.y * attractor.tilt;
  let viewZ = -s.z * attractor.tilt + s.y * faceOn;
  const r = attractor.rotation;
  if (r !== 0) {
    const cr = Math.cos(r), sr = Math.sin(r);
    const rx = viewX * cr - viewY * sr;
    const ry = viewX * sr + viewY * cr;
    viewX = rx;
    viewY = ry;
  }
  return {
    x: viewX * sc + off.x,
    y: viewY * sc + off.y,
    z: viewZ * sc + off.z,
  };
}

export function createAttractor(type, config) {
  const pathLength = config.pathLength || 0;
  const pathBuf = pathLength > 0 ? new Float32Array(pathLength * 3) : null;
  const b = config.thomasB || 0.208186;
  const params = config.params || null;

  let stepFn;
  if (type === 'thomas') {
    stepFn = (state, dt) => stepThomasWithB(state, b, dt);
  } else if (type === 'fourwing') {
    stepFn = (state, dt) => stepFourWing(state, params, dt);
  }

  return {
    type,
    state: { x: config.x0 || 1.0, y: config.y0 || 1.0, z: config.z0 || 1.0 },
    pathBuf,
    head: 0,
    pathLength,
    scale: config.scale || 0.12,
    offset: { x: config.offsetX || 0, y: config.offsetY || 0, z: config.offsetZ || 0 },
    chromaShift: config.chromaShift || new THREE.Vector4(0, 0, 0, 0),
    particleChromaShift: config.particleChromaShift || null,
    thomasB: b,
    params,
    flapSpeed: config.flapSpeed || 1.5,
    rotation: config.rotation || 0,
    tilt: config.tilt !== undefined ? config.tilt : 0.1,
    bounds: { center: new THREE.Vector3(), radius: 5.0 },
    step: stepFn,
  };
}

// Pre-allocated snapshot buffers
let _snapFields = [];
let _snapButterflies = [];

function _ensureSnaps(nf, nb) {
  while (_snapFields.length < nf) _snapFields.push({ x: 0, y: 0, z: 0 });
  while (_snapButterflies.length < nb) _snapButterflies.push({ x: 0, y: 0, z: 0 });
}

/**
 * Step all coupled attractors with per-pair butterfly coupling.
 *
 * @param {Array} fields - Thomas field attractors
 * @param {Array} butterflies - Four-wing butterfly attractors
 * @param {number} epsilonFields - Thomas↔Thomas coupling strength
 * @param {number} epsilonCross - Base cross-coupling between fields and butterflies
 * @param {number} dt - Physics timestep for fields
 * @param {number} dtButterfly - Physics timestep for butterflies
 * @param {Float32Array} pairCoupling - Flattened NxN matrix of butterfly↔butterfly coupling (optional)
 * @param {Array} fieldMapping - Per-butterfly field index (optional, e.g. [0,0,1,2,2])
 * @param {Float32Array} fieldCoupling - Per-butterfly field attachment strength (optional, default 1.0)
 */
export function stepAllCoupled(fields, butterflies, epsilonFields, epsilonCross, dt, dtButterfly, pairCoupling, fieldMapping, fieldCoupling) {
  const nf = fields.length;
  const nb = butterflies.length;
  _ensureSnaps(nf, nb);

  // Snapshot all states
  for (let i = 0; i < nf; i++) {
    const s = fields[i].state;
    _snapFields[i].x = s.x; _snapFields[i].y = s.y; _snapFields[i].z = s.z;
  }
  for (let i = 0; i < nb; i++) {
    const s = butterflies[i].state;
    _snapButterflies[i].x = s.x; _snapButterflies[i].y = s.y; _snapButterflies[i].z = s.z;
  }

  // Step Thomas fields (Thomas↔Thomas + weak Thomas←FourWing)
  for (let i = 0; i < nf; i++) {
    const si = fields[i].state;
    const b = fields[i].thomasB;
    const tdt = dt * THOMAS_TIME_SCALE;
    let coupX = 0, coupY = 0, coupZ = 0;

    for (let j = 0; j < nf; j++) {
      if (i === j) continue;
      coupX += _snapFields[j].x - _snapFields[i].x;
      coupY += _snapFields[j].y - _snapFields[i].y;
      coupZ += _snapFields[j].z - _snapFields[i].z;
    }

    // Weak cross-coupling from butterflies
    for (let j = 0; j < nb; j++) {
      const bs = _snapButterflies[j];
      const bsc = butterflies[j].scale / fields[i].scale;
      coupX += epsilonCross * (bs.x * bsc - _snapFields[i].x);
      coupY += epsilonCross * (bs.y * bsc - _snapFields[i].y);
      coupZ += epsilonCross * (bs.z * bsc - _snapFields[i].z);
    }

    si.x += (Math.sin(_snapFields[i].y) - b * _snapFields[i].x + epsilonFields * coupX) * tdt;
    si.y += (Math.sin(_snapFields[i].z) - b * _snapFields[i].y + epsilonFields * coupY) * tdt;
    si.z += (Math.sin(_snapFields[i].x) - b * _snapFields[i].z + epsilonFields * coupZ) * tdt;
    clampState(si, 5.0);
  }

  // Step four-wing butterflies with per-pair coupling
  for (let i = 0; i < nb; i++) {
    const si = butterflies[i].state;
    const p = butterflies[i].params;
    const tdt = dtButterfly * FOURWING_TIME_SCALE;
    const x = _snapButterflies[i].x;
    const y = _snapButterflies[i].y;
    const z = _snapButterflies[i].z;

    let coupX = 0, coupY = 0, coupZ = 0;

    // Butterfly↔butterfly coupling (per-pair if provided)
    for (let j = 0; j < nb; j++) {
      if (i === j) continue;
      const w = pairCoupling ? pairCoupling[i * nb + j] : 0;
      coupX += w * (_snapButterflies[j].x - x);
      coupY += w * (_snapButterflies[j].y - y);
      coupZ += w * (_snapButterflies[j].z - z);
    }

    // Field coupling: each butterfly couples to its mapped field
    const fc = fieldCoupling ? fieldCoupling[i] : 1.0;
    if (fieldMapping && fieldMapping[i] !== undefined) {
      const fi = fieldMapping[i];
      const fs = _snapFields[fi];
      const fsc = fields[fi].scale / butterflies[i].scale;
      coupX += epsilonCross * fc * (fs.x * fsc - x);
      coupY += epsilonCross * fc * (fs.y * fsc - y);
      coupZ += epsilonCross * fc * (fs.z * fsc - z);
    } else {
      // Legacy: couple to all fields
      for (let j = 0; j < nf; j++) {
        const fs = _snapFields[j];
        const fsc = fields[j].scale / butterflies[i].scale;
        coupX += epsilonCross * (fs.x * fsc - x);
        coupY += epsilonCross * (fs.y * fsc - y);
        coupZ += epsilonCross * (fs.z * fsc - z);
      }
    }

    si.x = x + (-p.a * x + p.b * y * z + coupX) * tdt;
    si.y = y + (-p.c * y * y * y + p.d * x * z + p.p1 * Math.tanh(y + p.g) + coupY) * tdt;
    si.z = z + (p.e * z - p.f * x * y + coupZ) * tdt;

    // Soft magnitude damping: prevent coupling-induced drift beyond natural range
    const mag = Math.sqrt(si.x * si.x + si.y * si.y + si.z * si.z);
    const FOURWING_SOFT_RADIUS = 2.4;
    const FOURWING_DAMP_RATE = 0.10;
    if (mag > FOURWING_SOFT_RADIUS) {
      const pull = FOURWING_DAMP_RATE * (1.0 - FOURWING_SOFT_RADIUS / mag);
      si.x -= si.x * pull;
      si.y -= si.y * pull;
      si.z -= si.z * pull;
    }
    clampState(si, 10.0);
  }
}

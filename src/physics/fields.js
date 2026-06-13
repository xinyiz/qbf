// --- Field Attractors: 3 Entangled Thomas Systems ---
// Extracted from qbf-immersive/background.js

import * as THREE from 'three';
import { createAttractor } from './attractors.js';

export const FIELD_PATH_LENGTH = 20000;

export function createFields() {
  const field0 = createAttractor('thomas', {
    pathLength: FIELD_PATH_LENGTH,
    thomasB: 0.2075,
    scale: 0.7,
    x0: -1.1, y0: 0.8, z0: 1.3,
    offsetX: -2.7, offsetY: -0.4, offsetZ: 0.3,
    chromaShift: new THREE.Vector4(3.2, 1.5, 0.3, 1.0),
    particleChromaShift: new THREE.Vector3(2.0, 2.5, 0.3),
  });

  const field1 = createAttractor('thomas', {
    pathLength: FIELD_PATH_LENGTH,
    thomasB: 0.208186,
    scale: 0.8,
    x0: 1.1, y0: 1.1, z0: -0.1,
    offsetX: -1.2, offsetY: -1.2, offsetZ: 0,
    chromaShift: new THREE.Vector4(3.0, 0.4, 3.8, 1.0),
    particleChromaShift: new THREE.Vector3(2.0, 0.1, 2.5),
  });

  const field2 = createAttractor('thomas', {
    pathLength: FIELD_PATH_LENGTH,
    thomasB: 0.2085,
    scale: 0.7,
    x0: 0.7, y0: -1.2, z0: 0.5,
    offsetX: 0.3, offsetY: -2.4, offsetZ: -0.3,
    chromaShift: new THREE.Vector4(0.6, 3.6, 2.0, 1.0),
    particleChromaShift: new THREE.Vector3(2.8, 2.2, 0.8),
  });

  return [field0, field1, field2];
}

// --- Butterfly Configs: 5 Four-Wing Chaotic Attractors ---
// 3 original from qbf-immersive + 2 new configs
// Positions spread across scene for 5 butterflies at scale 0.7 height

import * as THREE from 'three';
import { createAttractor } from './attractors.js';

// Which Thomas field each butterfly couples to: [0,0,1,2,2]
export const FIELD_MAPPING = [0, 0, 1, 2, 2];

const CONFIGS = [
  // 0: Rose/magenta — far left, coupled to field 0
  {
    x0: 0.12, y0: -0.1, z0: -0.6,
    offsetX: 0, offsetY: 0, offsetZ: 0,
    scale: 0.068,
    chromaShift: new THREE.Vector4(0.0, 2.5, 1.2, 3.0),
    params: { a: 2, b: 6, c: 6.5, d: 3, e: 2.8, f: 1, p1: -1, g: 3.1 },
    flapSpeed: 2.24,
    rotation: -0.3,
    tilt: -0.4,
  },
  // 1: Gold/warm — left-center, coupled to field 0
  {
    x0: 0.08, y0: -0.12, z0: -0.65,
    offsetX: 0, offsetY: 0, offsetZ: 0,
    scale: 0.072,
    chromaShift: new THREE.Vector4(0.3, 1.0, 4.5, 3.0),
    params: { a: 2.2, b: 5.5, c: 6.5, d: 3.2, e: 2.8, f: 1, p1: -1, g: 3.3 },
    flapSpeed: 2.2,
    rotation: -0.1,
    tilt: 0.03,
  },
  // 2: Orchid/violet — center, coupled to field 1
  {
    x0: 0.1, y0: -0.08, z0: -0.58,
    offsetX: 0, offsetY: 0, offsetZ: 0,
    scale: 0.065,
    chromaShift: new THREE.Vector4(2.0, 0.5, 3.2, 3.0),
    params: { a: 1.9, b: 5.8, c: 6.2, d: 3.1, e: 2.6, f: 1, p1: -1, g: 3.0 },
    flapSpeed: 2.1,
    rotation: 0.15,
    tilt: -0.2,
  },
  // 3: Cyan/electric — right-center, coupled to field 2
  {
    x0: 0.15, y0: -0.05, z0: -0.55,
    offsetX: 0, offsetY: 0, offsetZ: 0,
    scale: 0.062,
    chromaShift: new THREE.Vector4(4.0, 1.0, 2.0, 3.0),
    params: { a: 1.8, b: 6.0, c: 6, d: 3, e: 2.4, f: 1, p1: -1, g: 2.8 },
    flapSpeed: 2.3,
    rotation: 0.6,
    tilt: 0.15,
  },
  // 4: Mint/teal — far right, coupled to field 2
  {
    x0: 0.11, y0: -0.09, z0: -0.62,
    offsetX: 0, offsetY: 0, offsetZ: 0,
    scale: 0.066,
    chromaShift: new THREE.Vector4(1.5, 3.0, 1.0, 3.0),
    params: { a: 2.1, b: 5.7, c: 6.3, d: 3.0, e: 2.7, f: 1, p1: -1, g: 3.2 },
    flapSpeed: 2.15,
    rotation: -0.2,
    tilt: -0.1,
  },
];

export function createButterflyAttractors() {
  return CONFIGS.map(cfg =>
    createAttractor('fourwing', cfg)
  );
}

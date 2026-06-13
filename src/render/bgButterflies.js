// Background butterflies: ~50 instanced butterflies following attractor paths
// Single draw call, simplified shaders, atmospheric depth perspective

import * as THREE from 'three';
import { PALETTES, PALETTE_NAMES } from '../butterflyColors.js';
import {
  BUTTERFLY_WIDTH, BUTTERFLY_HEIGHT,
  BG_BUTTERFLY_COUNT, BG_Z_NEAR, BG_Z_FAR,
  BG_SCALE_MIN, BG_SCALE_MAX,
  BG_BRIGHTNESS,
  THREAD_DISP_SCALE,
  THREAD_DISP_NEAR, THREAD_DISP_FAR, THREAD_DISP_MAX_DIST,
  BG_THREAD_COUNT, BG_THREAD_GLOW_COUNT, BG_THREAD_GLOW_SPREAD_MIN, BG_THREAD_GLOW_SPREAD_MAX, BG_THREAD_CORE_OPACITY, BG_THREAD_GLOW_OPACITY,
} from '../config.js';

// Depth-of-field strength range (drives blur intensity per butterfly)
const BG_DOF_MIN = 0.1;   // near butterflies: subtle blur
const BG_DOF_MAX = 0.55;   // far butterflies: stronger blur

// Thomas attractor parameters (per-butterfly independent states)
const BG_THOMAS_B_MIN = 0.205;    // varied b → decorrelated orbits
const BG_THOMAS_B_MAX = 0.211;
const BG_THOMAS_DT = 0.0055;       // per sub-step (similar to foreground DT*18=0.0072)
const BG_STEPS_PER_FRAME = 12;    // same as foreground STEPS_PER_FRAME
const BG_ORBIT_SCALE = 0.65;       // same as GUIDE_SCALE
const BG_OFFSET_RADIUS_MIN = 2.4;  // spread offsets so butterflies fill full screen
const BG_OFFSET_RADIUS_MAX = 9.0;

// Paper-inspired velocity-dependent flight (Eq 2-3, Table 3)
const FLAP_SPEED_REST = 3.5;      // Hz at rest
const FLAP_SPEED_FAST = 5.0;      // Hz at full speed
const FLAP_AMP_REST = 0.12;       // low amplitude at rest
const FLAP_AMP_FAST = 0.20;       // high amplitude when moving
const SIGMOID_K = 8.0;            // sigmoid sharpness
const SIGMOID_MID = 0.015;        // speed midpoint for sigmoid

// Orientation from velocity
const HEADING_MAX = Math.PI / 6;  // ±30° max — gentle tilt toward travel direction
const HEADING_SMOOTH = 0.02;      // heading EMA factor (slow, organic transitions)
const PITCH_GAIN = 8.0;           // speed → X forward pitch
const PITCH_MAX = 0.35;           // ±~20° max pitch
const BOB_AMPLITUDE = 0.03;       // vertical bobbing from flap cycle
const VEL_SMOOTH = 0.05;          // velocity EMA smoothing (lower = smoother)

// Background thread attractor
const BG_THREAD_POINTS = 110;
const BG_NH_DT = 0.015;
const BG_NH_STEPS_PER_FRAME = 5;   // half-rate updates, double steps → matches foreground speed

// Thread shimmer brightness
const BG_SHIMMER_MIN = 0.6;
const BG_SHIMMER_MAX = 1.6;

// Rainbow sheen: full-arc hue spread across glow strands (0 to this value in hue)
const BG_THREAD_RAINBOW_SPREAD = 0.25;  // 0.15 hue = 54° arc

// --- HSL Color Generation ---

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h, s;
  const l = (max + min) / 2;
  if (max === min) { h = 0; s = 0; }
  else {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

function rand(min, max) { return min + Math.random() * (max - min); }

function generatePalettes(count) {
  // Extract base hues from 5 existing palettes
  const baseHues = PALETTE_NAMES.map(name => {
    const c = PALETTES[name].colorADark;
    return rgbToHsl(c.r, c.g, c.b)[0];
  });

  const palettes = []; // Each: [ADark, ALight, BDark, BLight, CDark, CLight] as [r,g,b]

  for (let i = 0; i < count; i++) {
    // Pick random base hue near one of the 5 existing
    const baseIdx = Math.floor(Math.random() * baseHues.length);
    const hA = (baseHues[baseIdx] + (Math.random() - 0.5) * 0.16 + 1) % 1;

    // Random harmony for B and C hues
    const harmonyType = Math.floor(Math.random() * 3);
    let hB, hC;
    if (harmonyType === 0) {
      // Analogous: ±30-60 degrees
      hB = (hA + rand(0.083, 0.167)) % 1;
      hC = (hA - rand(0.083, 0.167) + 1) % 1;
    } else if (harmonyType === 1) {
      // Triadic: ±120 degrees
      hB = (hA + 0.333 + rand(-0.05, 0.05) + 1) % 1;
      hC = (hA + 0.667 + rand(-0.05, 0.05) + 1) % 1;
    } else {
      // Split-complementary: 150 and 210 degrees
      hB = (hA + 0.417 + rand(-0.04, 0.04) + 1) % 1;
      hC = (hA + 0.583 + rand(-0.04, 0.04) + 1) % 1;
    }

    const aDark = hslToRgb(hA, rand(0.65, 0.95), rand(0.45, 0.65));
    const aLight = hslToRgb(hA, rand(0.50, 0.85), rand(0.75, 0.95));
    const bDark = hslToRgb(hB, rand(0.65, 0.95), rand(0.45, 0.65));
    const bLight = hslToRgb(hB, rand(0.50, 0.85), rand(0.75, 0.95));
    const cDark = hslToRgb(hC, rand(0.65, 0.95), rand(0.45, 0.65));
    const cLight = hslToRgb(hC, rand(0.50, 0.85), rand(0.75, 0.95));

    palettes.push([aDark, aLight, bDark, bLight, cDark, cLight]);
  }
  return palettes;
}

function createPaletteTexture(palettes) {
  const width = palettes.length; // 50
  const height = 6; // ADark, ALight, BDark, BLight, CDark, CLight
  const data = new Float32Array(width * height * 4);

  for (let i = 0; i < palettes.length; i++) {
    for (let row = 0; row < 6; row++) {
      const idx = (row * width + i) * 4;
      const [r, g, b] = palettes[i][row];
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = 1.0;
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  return tex;
}

// --- Shaders ---

const bgVertexShader = /* glsl */ `
  attribute float aPhaseOffset;
  attribute float aFlapSpeed;
  attribute float aFlapAmplitude;
  attribute float aInstanceId;

  uniform float uTime;

  varying vec2 vUv;
  varying float vDepth;
  varying float vInstanceId;

  void main() {
    vUv = uv;
    vInstanceId = aInstanceId;

    vec3 pos = position;

    // Wing distance: 0 at body center, 1 at wing tips
    float wingDist = abs(uv.x - 0.5) * 2.0;

    // Wing flap
    float flap = sin(uTime * aFlapSpeed + aPhaseOffset) * aFlapAmplitude * wingDist;
    pos.y += flap;

    // Static Z curvature
    pos.z += wingDist * wingDist * 0.08;

    // Dynamic Z from flap
    pos.z -= flap * 0.3;

    // Antenna sway
    float antHeight = smoothstep(0.55, 0.78, uv.y);
    float antCenter = 1.0 - smoothstep(0.0, 0.25, abs(uv.x - 0.5));
    float antMask = antHeight * antCenter;
    float antTime = uTime * 0.7 + aPhaseOffset * 1.6;
    float antSwayX = sin(antTime) * 0.015 + sin(antTime * 1.7 + 0.8) * 0.008;
    float antSwayY = cos(antTime * 1.3 + 0.5) * 0.006;
    pos.x += antSwayX * antMask;
    pos.y += antSwayY * antMask;

    vec4 worldPos = instanceMatrix * vec4(pos, 1.0);
    vec4 viewPos = viewMatrix * worldPos;
    vDepth = -viewPos.z;  // view-space depth (positive = further from camera)
    gl_Position = projectionMatrix * viewPos;
  }
`;

const bgFragmentShader = /* glsl */ `
  precision mediump float;

  uniform sampler2D uMaskRGB;
  uniform sampler2D uLuminance;
  uniform sampler2D uPaletteTex;
  uniform float uPaletteWidth;
  uniform float uBrightness;

  varying vec2 vUv;
  varying float vDepth;
  varying float vInstanceId;

  vec3 getPaletteColor(float row) {
    float u = (vInstanceId + 0.5) / uPaletteWidth;
    float v = (row + 0.5) / 6.0;
    return texture2D(uPaletteTex, vec2(u, v)).rgb;
  }

  // Hue rotation via RGB rotation matrix
  vec3 hueShift(vec3 col, float angle) {
    float s = sin(angle);
    float c = cos(angle);
    vec3 k = vec3(0.57735);
    return col * c + cross(k, col) * s + k * dot(k, col) * (1.0 - c);
  }

  void main() {
    // DOF blur: foreground at depth ~6-8, bg at ~10-13
    // Start at 9 so all bg butterflies get blur, foreground stays crisp
    float dofAmount = smoothstep(9.5, 13.0, vDepth) * 0.09;

    // 5-tap cross blur on mask and luminance textures
    vec3 masks = texture2D(uMaskRGB, vUv).rgb * 0.4
               + texture2D(uMaskRGB, vUv + vec2(dofAmount, 0.0)).rgb * 0.15
               + texture2D(uMaskRGB, vUv - vec2(dofAmount, 0.0)).rgb * 0.15
               + texture2D(uMaskRGB, vUv + vec2(0.0, dofAmount)).rgb * 0.15
               + texture2D(uMaskRGB, vUv - vec2(0.0, dofAmount)).rgb * 0.15;

    float detail = texture2D(uLuminance, vUv).r * 0.4
                 + texture2D(uLuminance, vUv + vec2(dofAmount, 0.0)).r * 0.15
                 + texture2D(uLuminance, vUv - vec2(dofAmount, 0.0)).r * 0.15
                 + texture2D(uLuminance, vUv + vec2(0.0, dofAmount)).r * 0.15
                 + texture2D(uLuminance, vUv - vec2(0.0, dofAmount)).r * 0.15;

    float maskA = masks.r;
    float maskB = masks.g;
    float maskC = masks.b;
    float totalMask = maskA + maskB + maskC;

    // Wing distance for hue shift
    float wingDist = abs(vUv.x - 0.5) * 2.0;
    float shiftA = wingDist * 0.85;
    float shiftB = wingDist * -0.65;
    float shiftC = wingDist * 0.45;

    // Sample palette colors (rows: 0=ADark, 1=ALight, 2=BDark, 3=BLight, 4=CDark, 5=CLight)
    vec3 colorA = hueShift(mix(getPaletteColor(0.0), getPaletteColor(1.0), detail), shiftA);
    vec3 colorB = hueShift(mix(getPaletteColor(2.0), getPaletteColor(3.0), detail), shiftB);
    vec3 colorC = hueShift(mix(getPaletteColor(4.0), getPaletteColor(5.0), detail), shiftC);

    vec3 color = (colorA * maskA + colorB * maskB + colorC * maskC) / max(totalMask, 0.4);

    // Inner glow: soft radial brightening from body center
    float distFromCenter = length(vUv - vec2(0.5));
    float innerGlow = smoothstep(0.35, 0.0, distFromCenter) * 0.7;
    color += color * innerGlow;

    // Edge fade: softens silhouette more for deeper butterflies
    float edgeSoftness = 0.7 + dofAmount * 8.0;  // near: ~0.7, far: ~1.1
    float edgeFade = smoothstep(0.05, edgeSoftness, totalMask);
    float finalAlpha = smoothstep(0.0, 0.5 + dofAmount * 6.0, totalMask);

    color *= edgeFade;
    color = min(color, vec3(1.5));

    float lum = dot(color, vec3(0.299, 0.587, 0.114));
    color = mix(color, vec3(lum), 0.3);  // 0.0 = full color, 1.0 = grayscale  

    gl_FragColor = vec4(color * uBrightness, finalAlpha);
  }
`;

// --- Movement State ---

function createMovementState(count) {
  const states = [];

  for (let i = 0; i < count; i++) {
    const thomasState = {
      x: (Math.random() - 0.5) * 4,
      y: (Math.random() - 0.5) * 4,
      z: (Math.random() - 0.5) * 4,
    };
    const thomasB = rand(BG_THOMAS_B_MIN, BG_THOMAS_B_MAX);

    // Fixed world-space offset for scatter distribution
    const angle = Math.random() * Math.PI * 2;
    const radius = rand(BG_OFFSET_RADIUS_MIN, BG_OFFSET_RADIUS_MAX);
    const offsetX = Math.cos(angle) * radius;
    const offsetY = Math.sin(angle) * radius;

    // Z depth
    const z = rand(BG_Z_NEAR, BG_Z_FAR);
    const depthT = (z - BG_Z_NEAR) / (BG_Z_FAR - BG_Z_NEAR);
    const scale = BG_SCALE_MAX - depthT * (BG_SCALE_MAX - BG_SCALE_MIN);
    const depthFade = BG_DOF_MIN + depthT * (BG_DOF_MAX - BG_DOF_MIN);

    // Fixed Y rotation: slight angle variation, never edge-on
    // Max ±35° keeps wings always clearly visible
    const r = Math.random();
    let yRot;
    if (r < 0.4) yRot = rand(-0.1, 0.1);                                          // mostly facing camera
    else yRot = rand(0.15, 0.6) * (Math.random() < 0.5 ? -1 : 1);                 // gentle angle, max ~35°

    states.push({
      thomasState, thomasB,
      offsetX, offsetY,
      z, scale, depthFade,
      yRot,
      // Previous position for velocity computation
      prevX: 0, prevY: 0,
      // Smoothed velocity (EMA filtered)
      sVelX: 0, sVelY: 0,
      // Smoothed heading angle (EMA filtered, prevents snapping)
      smoothHeading: 0,
      prevHeading: 0,
      // Smoothed flap drive (prevents erratic wing changes)
      smoothDrive: 0,
      // Flap phase accumulator (for body bob)
      flapPhase: Math.random() * Math.PI * 2,
    });
  }

  // Prewarm: settle into attractor basins + initialize prevX/prevY
  for (let w = 0; w < 3000; w++) {
    for (let i = 0; i < count; i++) {
      const st = states[i];
      const s = st.thomasState;
      const b = st.thomasB;
      const sx = s.x, sy = s.y, sz = s.z;
      s.x = sx + (Math.sin(sy) - b * sx) * BG_THOMAS_DT;
      s.y = sy + (Math.sin(sz) - b * sy) * BG_THOMAS_DT;
      s.z = sz + (Math.sin(sx) - b * sz) * BG_THOMAS_DT;
      s.x = Math.max(-5, Math.min(5, s.x));
      s.y = Math.max(-5, Math.min(5, s.y));
      s.z = Math.max(-5, Math.min(5, s.z));
    }
  }
  // Snapshot positions after prewarm so first-frame velocity isn't a huge jump
  for (let i = 0; i < count; i++) {
    const st = states[i];
    st.prevX = st.thomasState.x * BG_ORBIT_SCALE + st.offsetX;
    st.prevY = st.thomasState.y * BG_ORBIT_SCALE + st.offsetY;
  }

  return states;
}

// --- Public API ---

export function createBgButterflies(sharedTextures, bgScene) {
  const count = BG_BUTTERFLY_COUNT;
  const { maskRGB, luminance } = sharedTextures;

  // Generate color palettes and create DataTexture
  const palettes = generatePalettes(count);
  const paletteTex = createPaletteTexture(palettes);

  // Create instanced geometry
  const baseGeom = new THREE.PlaneGeometry(BUTTERFLY_WIDTH, BUTTERFLY_HEIGHT, 32, 24);
  const instancedGeom = new THREE.InstancedBufferGeometry();
  instancedGeom.index = baseGeom.index;
  instancedGeom.attributes.position = baseGeom.attributes.position;
  instancedGeom.attributes.uv = baseGeom.attributes.uv;
  instancedGeom.attributes.normal = baseGeom.attributes.normal;

  // Instance attributes
  const phaseOffsets = new Float32Array(count);
  const flapSpeeds = new Float32Array(count);
  const flapAmplitudes = new Float32Array(count);
  const instanceIds = new Float32Array(count);

  const movementStates = createMovementState(count);

  for (let i = 0; i < count; i++) {
    phaseOffsets[i] = Math.random() * Math.PI * 2;
    flapSpeeds[i] = rand(1.5, 2.5);
    flapAmplitudes[i] = rand(0.10, 0.18);
    instanceIds[i] = i;
  }

  instancedGeom.setAttribute('aPhaseOffset', new THREE.InstancedBufferAttribute(phaseOffsets, 1));
  instancedGeom.setAttribute('aFlapSpeed', new THREE.InstancedBufferAttribute(flapSpeeds, 1));
  instancedGeom.setAttribute('aFlapAmplitude', new THREE.InstancedBufferAttribute(flapAmplitudes, 1));
  instancedGeom.setAttribute('aInstanceId', new THREE.InstancedBufferAttribute(instanceIds, 1));

  // Material
  const material = new THREE.ShaderMaterial({
    vertexShader: bgVertexShader,
    fragmentShader: bgFragmentShader,
    uniforms: {
      uTime: { value: 0 },
      uMaskRGB: { value: maskRGB },
      uLuminance: { value: luminance },
      uPaletteTex: { value: paletteTex },
      uPaletteWidth: { value: count },
      uBrightness: { value: BG_BRIGHTNESS },
    },
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  // Instanced mesh
  const mesh = new THREE.InstancedMesh(instancedGeom, material, count);
  mesh.frustumCulled = false;
  bgScene.add(mesh);

  // ==========================================
  // BG THREADS (CPU Nosé-Hoover, same style as foreground)
  // ==========================================
  // 1. Build sparse random topology — no duplicate pairs
  const threadPairs = [];
  const pairSet = new Set();
  while (threadPairs.length < BG_THREAD_COUNT) {
    const a = Math.floor(Math.random() * count);
    let b = Math.floor(Math.random() * count);
    if (b === a) continue;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (pairSet.has(key)) continue;
    pairSet.add(key);
    // Power distribution: most threads dim, few bright (simulates varied QMI)
    const raw = Math.pow(Math.random(), 2.0); // skewed toward 0
    threadPairs.push({ a, b, alpha: 0.022 + raw * 0.8 }); // 0.03–1.0, clustered low
  }

  // 2. Batched thread geometry (2 draw calls total: 1 core + 1 glow)
  const numThreads = threadPairs.length;
  const N = BG_THREAD_POINTS;

  // Precompute sine envelope and interpolation fractions
  const envelope = new Float32Array(N);
  const pCache = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const frac = i / (N - 1);
    envelope[i] = Math.sin(frac * Math.PI);
    pCache[i] = frac;
  }

  // Core: all 100 threads packed into one LineSegments geometry
  // Each thread has N points → N-1 segments → (N-1)*2 vertices for LineSegments
  const coreVertsPerThread = (N - 1) * 2;
  const totalCoreVerts = numThreads * coreVertsPerThread;
  const corePositions = new Float32Array(totalCoreVerts * 3);
  const coreColors = new Float32Array(totalCoreVerts * 3);

  // Glow: 6 offset copies of each thread, all packed into one LineSegments
  const glowVertsPerThread = coreVertsPerThread * BG_THREAD_GLOW_COUNT;
  const totalGlowVerts = numThreads * glowVertsPerThread;
  const glowPositions = new Float32Array(totalGlowVerts * 3);
  const glowColors = new Float32Array(totalGlowVerts * 3);

  // Per-thread glow offsets and spread (pre-generated)
  const threadGlowOffsets = [];
  const threadGlowSpread = new Float32Array(numThreads);
  for (let t = 0; t < numThreads; t++) {
    const offsets = [];
    for (let g = 0; g < BG_THREAD_GLOW_COUNT; g++) {
      const angle = (g / BG_THREAD_GLOW_COUNT) * Math.PI * 2 + Math.random() * 0.5;
      const radius = 0.3 + Math.random() * 0.7;
      offsets.push({ cos: Math.cos(angle) * radius, sin: Math.sin(angle) * radius });
    }
    threadGlowOffsets.push(offsets);
    threadGlowSpread[t] = BG_THREAD_GLOW_SPREAD_MIN + Math.random() * (BG_THREAD_GLOW_SPREAD_MAX - BG_THREAD_GLOW_SPREAD_MIN);
  }

  // Per-thread base color data (stored for shimmer modulation)
  const threadColorData = [];
  for (let t = 0; t < numThreads; t++) {
    const pair = threadPairs[t];
    const palA = palettes[pair.a];
    const palB = palettes[pair.b];
    const r = (palA[0][0] + palB[0][0]) * 0.5;
    const g = (palA[0][1] + palB[0][1]) * 0.5;
    const b = (palA[0][2] + palB[0][2]) * 0.5;
    const col = new THREE.Color(r, g, b);
    col.offsetHSL(0, 0.2, 0.18);
    threadColorData.push({
      r: col.r, g: col.g, b: col.b,
      coreAlpha: pair.alpha * BG_THREAD_CORE_OPACITY,
      glowAlpha: pair.alpha * BG_THREAD_GLOW_OPACITY,
      prevNhX: 0, prevNhY: 0,  // for velocity-based shimmer
    });

    // Core vertex colors with tip fade (sin envelope fades to 0 at endpoints)
    const coreBase = t * coreVertsPerThread * 3;
    const coreAlpha = pair.alpha * BG_THREAD_CORE_OPACITY;
    for (let i = 0; i < N - 1; i++) {
      const fade0 = envelope[i];
      const fade1 = envelope[i + 1];
      const idx0 = coreBase + i * 6;
      const idx1 = idx0 + 3;
      coreColors[idx0] = col.r * coreAlpha * fade0;
      coreColors[idx0 + 1] = col.g * coreAlpha * fade0;
      coreColors[idx0 + 2] = col.b * coreAlpha * fade0;
      coreColors[idx1] = col.r * coreAlpha * fade1;
      coreColors[idx1 + 1] = col.g * coreAlpha * fade1;
      coreColors[idx1 + 2] = col.b * coreAlpha * fade1;
    }

    // Glow vertex colors with tip fade + rainbow hue shift per strand
    const glowBase = t * glowVertsPerThread * 3;
    const glowAlpha = pair.alpha * BG_THREAD_GLOW_OPACITY;
    const strandCol = col.clone();
    for (let gIdx = 0; gIdx < BG_THREAD_GLOW_COUNT; gIdx++) {
      // Full-arc hue shift: 0 to +spread across strands
      const hueShift = (gIdx / (BG_THREAD_GLOW_COUNT - 1)) * BG_THREAD_RAINBOW_SPREAD;
      strandCol.copy(col);
      strandCol.offsetHSL(hueShift, 0, 0);
      const gBase = glowBase + gIdx * (N - 1) * 6;
      for (let i = 0; i < N - 1; i++) {
        const fade0 = envelope[i];
        const fade1 = envelope[i + 1];
        const idx0 = gBase + i * 6;
        const idx1 = idx0 + 3;
        glowColors[idx0] = strandCol.r * glowAlpha * fade0;
        glowColors[idx0 + 1] = strandCol.g * glowAlpha * fade0;
        glowColors[idx0 + 2] = strandCol.b * glowAlpha * fade0;
        glowColors[idx1] = strandCol.r * glowAlpha * fade1;
        glowColors[idx1 + 1] = strandCol.g * glowAlpha * fade1;
        glowColors[idx1 + 2] = strandCol.b * glowAlpha * fade1;
      }
    }
  }

  // Per-thread brightness DataTexture (updated once per frame — 40 floats vs 183K)
  const shimmerData = new Float32Array(numThreads * 4); // RGBA per thread
  for (let t = 0; t < numThreads; t++) shimmerData[t * 4] = 1.0; // init brightness = 1
  const shimmerTex = new THREE.DataTexture(shimmerData, numThreads, 1, THREE.RGBAFormat, THREE.FloatType);
  shimmerTex.needsUpdate = true;

  // Per-vertex thread index attribute (maps vertex → thread for shimmer lookup)
  const coreThreadIdx = new Float32Array(totalCoreVerts);
  for (let t = 0; t < numThreads; t++) {
    const base = t * coreVertsPerThread;
    for (let i = 0; i < coreVertsPerThread; i++) coreThreadIdx[base + i] = (t + 0.5) / numThreads;
  }
  const glowThreadIdx = new Float32Array(totalGlowVerts);
  for (let t = 0; t < numThreads; t++) {
    const base = t * glowVertsPerThread;
    for (let i = 0; i < glowVertsPerThread; i++) glowThreadIdx[base + i] = (t + 0.5) / numThreads;
  }

  // Shared thread line shader
  const threadLineVert = /* glsl */ `
    attribute float aThreadIdx;
    attribute vec3 color;
    uniform sampler2D uShimmer;
    varying vec3 vColor;
    void main() {
      float brightness = texture2D(uShimmer, vec2(aThreadIdx, 0.5)).r;
      vColor = color * brightness;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;
  const threadLineFrag = /* glsl */ `
    varying vec3 vColor;
    void main() {
      gl_FragColor = vec4(vColor, 1.0);
    }
  `;

  // Create batched core geometry + mesh
  const coreGeo = new THREE.BufferGeometry();
  const corePosAttr = new THREE.BufferAttribute(corePositions, 3);
  corePosAttr.setUsage(THREE.DynamicDrawUsage);
  coreGeo.setAttribute('position', corePosAttr);
  const coreColorAttr = new THREE.BufferAttribute(coreColors, 3);
  coreGeo.setAttribute('color', coreColorAttr);
  coreGeo.setAttribute('aThreadIdx', new THREE.BufferAttribute(coreThreadIdx, 1));
  const coreMat = new THREE.ShaderMaterial({
    vertexShader: threadLineVert,
    fragmentShader: threadLineFrag,
    uniforms: { uShimmer: { value: shimmerTex } },
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
  const coreMesh = new THREE.LineSegments(coreGeo, coreMat);
  coreMesh.frustumCulled = false;
  bgScene.add(coreMesh);

  // Create batched glow geometry + mesh
  const glowGeo = new THREE.BufferGeometry();
  const glowPosAttr = new THREE.BufferAttribute(glowPositions, 3);
  glowPosAttr.setUsage(THREE.DynamicDrawUsage);
  glowGeo.setAttribute('position', glowPosAttr);
  const glowColorAttr = new THREE.BufferAttribute(glowColors, 3);
  glowGeo.setAttribute('color', glowColorAttr);
  glowGeo.setAttribute('aThreadIdx', new THREE.BufferAttribute(glowThreadIdx, 1));
  const glowMat = new THREE.ShaderMaterial({
    vertexShader: threadLineVert,
    fragmentShader: threadLineFrag,
    uniforms: { uShimmer: { value: shimmerTex } },
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
  const glowMesh = new THREE.LineSegments(glowGeo, glowMat);
  glowMesh.frustumCulled = false;
  bgScene.add(glowMesh);

  // Per-thread NH state + trail (CPU data only, no GPU objects)
  const bgThreads = threadPairs.map(pair => {
    const nhState = {
      x: (Math.random() - 0.5) * 2,
      y: (Math.random() - 0.5) * 2,
      z: (Math.random() - 0.5) * 2,
    };
    const trail = new Float32Array(N * 2);
    let trailHead = 0;

    // Prewarm trail (6 steps × 0.01 dt = 0.06 ODE time per entry)
    for (let w = 0; w < N + 200; w++) {
      for (let s = 0; s < BG_NH_STEPS_PER_FRAME; s++) {
        const dx = nhState.y;
        const dy = -nhState.x + nhState.y * nhState.z;
        const dz = 1.0 - nhState.y * nhState.y;
        nhState.x += dx * BG_NH_DT;
        nhState.y += dy * BG_NH_DT;
        nhState.z += dz * BG_NH_DT;
      }
      if (w >= 200) {
        trail[trailHead * 2] = nhState.x * THREAD_DISP_SCALE;
        trail[trailHead * 2 + 1] = nhState.y * THREAD_DISP_SCALE;
        trailHead = (trailHead + 1) % N;
      }
    }

    return { a: pair.a, b: pair.b, nhState, trail, trailHead };
  });

  // Current positions buffer for thread endpoints
  const currentPositions = new Float32Array(count * 3);
  let threadFrame = 0;
  // ==========================================

  // Pre-allocate reusable objects
  const _matrix = new THREE.Matrix4();
  const _position = new THREE.Vector3();
  const _quaternion = new THREE.Quaternion();
  const _scale = new THREE.Vector3();
  const _euler = new THREE.Euler();

  function update(elapsed) {
    material.uniforms.uTime.value = elapsed;

    // --- 1. Update all butterfly positions ---
    for (let i = 0; i < count; i++) {
      const st = movementStates[i];

      // Step Thomas attractor (multiple sub-steps)
      const s = st.thomasState;
      const b = st.thomasB;
      for (let step = 0; step < BG_STEPS_PER_FRAME; step++) {
        const sx = s.x, sy = s.y, sz = s.z;
        s.x = sx + (Math.sin(sy) - b * sx) * BG_THOMAS_DT;
        s.y = sy + (Math.sin(sz) - b * sy) * BG_THOMAS_DT;
        s.z = sz + (Math.sin(sx) - b * sz) * BG_THOMAS_DT;
      }
      if (s.x > 5) s.x = 5; else if (s.x < -5) s.x = -5;
      if (s.y > 5) s.y = 5; else if (s.y < -5) s.y = -5;
      if (s.z > 5) s.z = 5; else if (s.z < -5) s.z = -5;

      // Position
      const posX = s.x * BG_ORBIT_SCALE + st.offsetX;
      const posY = s.y * BG_ORBIT_SCALE + st.offsetY;

      // Velocity (smoothed via EMA)
      const rawVx = posX - st.prevX;
      const rawVy = posY - st.prevY;
      st.sVelX += (rawVx - st.sVelX) * VEL_SMOOTH;
      st.sVelY += (rawVy - st.sVelY) * VEL_SMOOTH;
      st.prevX = posX;
      st.prevY = posY;
      const speed = Math.sqrt(st.sVelX * st.sVelX + st.sVelY * st.sVelY);

      // Orientation from velocity
      let targetHeading = st.smoothHeading;
      if (speed > 0.001) {
        targetHeading = -Math.atan2(st.sVelX, st.sVelY);
        targetHeading = Math.max(-HEADING_MAX, Math.min(HEADING_MAX, targetHeading));
      }
      let hDiff = targetHeading - st.smoothHeading;
      if (hDiff > Math.PI) hDiff -= 2 * Math.PI;
      if (hDiff < -Math.PI) hDiff += 2 * Math.PI;
      st.smoothHeading += hDiff * HEADING_SMOOTH;
      const heading = Math.max(-HEADING_MAX, Math.min(HEADING_MAX, st.smoothHeading));

      // Velocity-dependent flap (sigmoid)
      const sigT = 1.0 / (1.0 + Math.exp(-SIGMOID_K * (speed - SIGMOID_MID)));
      const headingRate = Math.abs(heading - st.prevHeading);
      st.prevHeading = heading;
      const turnBoost = Math.min(0.6, headingRate * 10);
      const rawDrive = Math.max(sigT, sigT + turnBoost);
      st.smoothDrive += (rawDrive - st.smoothDrive) * 0.08;
      const flapDrive = Math.min(1.0, st.smoothDrive);
      flapSpeeds[i] = FLAP_SPEED_REST + (FLAP_SPEED_FAST - FLAP_SPEED_REST) * flapDrive;
      flapAmplitudes[i] = FLAP_AMP_REST + (FLAP_AMP_FAST - FLAP_AMP_REST) * flapDrive;

      st.flapPhase += flapSpeeds[i] * 0.033;
      const pitchFromSpeed = Math.min(PITCH_MAX, speed * PITCH_GAIN);
      const pitchBob = sigT * 0.07 * Math.cos(st.flapPhase - Math.PI / 2);
      const bob = Math.sin(st.flapPhase) * BOB_AMPLITUDE * sigT;
      const wobbleY = Math.sin(elapsed * 0.12 + i * 1.7) * 0.06;

      const rotX = pitchFromSpeed + pitchBob;
      const rotY = st.yRot + wobbleY;
      const rotZ = heading;

      _position.set(posX, posY + bob, st.z);
      _euler.set(rotX, rotY, rotZ);
      _quaternion.setFromEuler(_euler);
      _scale.set(st.scale, st.scale, st.scale);

      _matrix.compose(_position, _quaternion, _scale);
      mesh.setMatrixAt(i, _matrix);

      // Save position for thread endpoints
      currentPositions[i * 3] = posX;
      currentPositions[i * 3 + 1] = posY + bob;
      currentPositions[i * 3 + 2] = st.z;
    }

    instancedGeom.attributes.aFlapSpeed.needsUpdate = true;
    instancedGeom.attributes.aFlapAmplitude.needsUpdate = true;
    mesh.instanceMatrix.needsUpdate = true;

    // --- 2. Update background threads (batched into 2 draw calls) ---
    const advanceNH = (threadFrame++ & 1) === 0;
    const coreArr = corePosAttr.array;
    const glowArr = glowPosAttr.array;

    for (let t = 0; t < bgThreads.length; t++) {
      const thread = bgThreads[t];

      // Advance NH trail every other frame
      if (advanceNH) {
        const nh = thread.nhState;
        for (let s = 0; s < BG_NH_STEPS_PER_FRAME; s++) {
          const dx = nh.y;
          const dy = -nh.x + nh.y * nh.z;
          const dz = 1.0 - nh.y * nh.y;
          nh.x += dx * BG_NH_DT;
          nh.y += dy * BG_NH_DT;
          nh.z += dz * BG_NH_DT;
        }
        const ti = thread.trailHead * 2;
        thread.trail[ti] = nh.x * THREAD_DISP_SCALE;
        thread.trail[ti + 1] = nh.y * THREAD_DISP_SCALE;
        thread.trailHead = (thread.trailHead + 1) % N;
      }

      // Endpoint positions
      const ax = currentPositions[thread.a * 3];
      const ay = currentPositions[thread.a * 3 + 1];
      const az = currentPositions[thread.a * 3 + 2];
      const bx = currentPositions[thread.b * 3];
      const by = currentPositions[thread.b * 3 + 1];
      const bz = currentPositions[thread.b * 3 + 2];

      // Perpendicular direction
      const sdx = bx - ax, sdy = by - ay;
      const strandLen = Math.sqrt(sdx * sdx + sdy * sdy) || 0.001;
      const perpX = -sdy / strandLen, perpY = sdx / strandLen;

      // Displacement amplitude
      const distFrac = Math.min(strandLen / THREAD_DISP_MAX_DIST, 1.0);
      const amp = THREAD_DISP_NEAR + (THREAD_DISP_FAR - THREAD_DISP_NEAR) * distFrac;

      // Hoist deltas outside inner loop
      const deltaX = bx - ax;
      const deltaY = by - ay;
      const deltaZ = bz - az;

      // Backward-walking pointer replaces expensive modulo
      let trailPtr = thread.trailHead - 1;
      if (trailPtr < 0) trailPtr += N;

      // Write core path into batched buffer (LineSegments: pairs of vertices)
      const coreBase = t * coreVertsPerThread * 3;
      for (let i = 0; i < N - 1; i++) {
        const p0 = pCache[i];
        const p1 = pCache[i + 1];
        const env0 = envelope[i];
        const env1 = envelope[i + 1];

        const ti0 = trailPtr;
        let ti1 = trailPtr - 1;
        if (ti1 < 0) ti1 += N;

        const dXY0 = thread.trail[ti0 * 2] * env0 * amp;
        const dZ0 = thread.trail[ti0 * 2 + 1] * env0 * amp * 0.5;
        const dXY1 = thread.trail[ti1 * 2] * env1 * amp;
        const dZ1 = thread.trail[ti1 * 2 + 1] * env1 * amp * 0.5;

        const vi = coreBase + i * 6;
        coreArr[vi] = ax + deltaX * p0 + perpX * dXY0;
        coreArr[vi + 1] = ay + deltaY * p0 + perpY * dXY0;
        coreArr[vi + 2] = az + deltaZ * p0 + dZ0;
        coreArr[vi + 3] = ax + deltaX * p1 + perpX * dXY1;
        coreArr[vi + 4] = ay + deltaY * p1 + perpY * dXY1;
        coreArr[vi + 5] = az + deltaZ * p1 + dZ1;

        trailPtr = ti1;
      }

      // Write glow lines with hoisted multipliers
      const offsets = threadGlowOffsets[t];
      const glowBase = t * glowVertsPerThread * 3;
      for (let g = 0; g < BG_THREAD_GLOW_COUNT; g++) {
        const off = offsets[g];
        const gBase = glowBase + g * coreVertsPerThread * 3;
        const perpXCos = perpX * off.cos;
        const perpYCos = perpY * off.cos;
        const offSin = off.sin;

        for (let i = 0; i < N - 1; i++) {
          const spread0 = threadGlowSpread[t] * envelope[i];
          const spread1 = threadGlowSpread[t] * envelope[i + 1];

          const ci = coreBase + i * 6;
          const vi = gBase + i * 6;
          glowArr[vi] = coreArr[ci] + perpXCos * spread0;
          glowArr[vi + 1] = coreArr[ci + 1] + perpYCos * spread0;
          glowArr[vi + 2] = coreArr[ci + 2] + offSin * spread0;
          glowArr[vi + 3] = coreArr[ci + 3] + perpXCos * spread1;
          glowArr[vi + 4] = coreArr[ci + 4] + perpYCos * spread1;
          glowArr[vi + 5] = coreArr[ci + 5] + offSin * spread1;
        }
      }
    }

    // --- 3. Shimmer: update per-thread brightness in DataTexture (40 floats) ---
    for (let t = 0; t < bgThreads.length; t++) {
      const nh = bgThreads[t].nhState;
      const shimmerRaw = Math.sin(nh.x * 1.8 + nh.y * 2.0 + nh.z * 1.5) * 0.5 + 0.5;
      shimmerData[t * 4] = BG_SHIMMER_MIN + shimmerRaw * (BG_SHIMMER_MAX - BG_SHIMMER_MIN);
    }
    shimmerTex.needsUpdate = true;
    corePosAttr.needsUpdate = true;
    glowPosAttr.needsUpdate = true;
  }

  function dispose() {
    // Instanced butterfly mesh
    instancedGeom.dispose();
    material.dispose();
    paletteTex.dispose();

    // Thread meshes
    coreGeo.dispose();
    coreMat.dispose();
    glowGeo.dispose();
    glowMat.dispose();
    shimmerTex.dispose();
  }

  return { update, dispose };
}

import * as THREE from 'three';
import {
  SPARKLE_BURST_FREQ, SPARKLE_BURST_DECAY, SPARKLE_BREATHE_AMP, SPARKLE_BREATHE_FREQ,
  SPARKLE_FADE_RATE,
  THREAD_POINT_COUNT_MIN, THREAD_POINT_COUNT_MAX,
  THREAD_DISP_NEAR, THREAD_DISP_FAR, THREAD_DISP_MAX_DIST,
  THREAD_ALPHA_LERP, THREAD_ALPHA_FLOOR,
  THREAD_GLOW_COUNT, THREAD_GLOW_SPREAD, THREAD_GLOW_OPACITY, THREAD_CORE_OPACITY,
  THREAD_PARTICLE_COUNT, THREAD_PARTICLE_SIZE,
  THREAD_PARTICLE_SPEED_MIN, THREAD_PARTICLE_SPEED_MAX,
  THREAD_NH_DT, THREAD_NH_STEPS, THREAD_DISP_SCALE,
  pairKey,
} from '../config.js';
import * as timeline from '../quantum/quantumTimeline.js';
import { qmiToThreadAlpha } from '../quantum/quantumMapping.js';
import { FIELD_MAPPING } from '../physics/butterflyAttractors.js';

// =============================================
// ENTANGLEMENT THREAD SHADERS
// =============================================
const threadVertexShader = /* glsl */ `
  attribute float aPhase;
  attribute float aFade;
  varying float vPhase;
  varying float vSparkle;
  varying float vFade;
  uniform float u_pointSize;
  uniform float u_ticks;
  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float t1 = fract(sin(aPhase * 91.3458) * 43758.5453) * 6.2832;
    float t2 = fract(sin(aPhase * 67.7919) * 28461.3167) * 6.2832;
    vSparkle = pow(max(0.0,
      sin(u_ticks * (0.02 + fract(sin(aPhase * 43.1)) * 0.01) + t1) *
      sin(u_ticks * (0.06 + fract(sin(aPhase * 71.7)) * 0.03) + t2)
    ), 16.0);
    float sizeRand = (fract(sin(aPhase * 127.1) * 43758.5453) - 0.5) * 2.0;
    gl_PointSize = (u_pointSize + sizeRand) * (1.0 + vSparkle * 0.25);
    vPhase = aPhase;
    vFade = aFade;
  }
`;

const threadFragmentShader = /* glsl */ `
  precision mediump float;
  varying float vPhase;
  varying float vSparkle;
  varying float vFade;
  uniform vec3 u_chromaShift;
  uniform float u_alpha;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d >= 1.0) discard;
    float core = exp(-d * d * 8.0);
    float halo = exp(-d * d * 1.5) * 0.35;
    float glow = core + halo;
    vec3 color = cos(vPhase * 2.0 + u_chromaShift) * 0.6 + 0.4;
    color = mix(color, vec3(1.0), vSparkle * 0.3);
    float a = glow * u_alpha * vFade * (0.6 + vSparkle * 0.6);
    gl_FragColor = vec4(color * a, a);
  }
`;

// =============================================
// STATE
// =============================================

// Active threads: Map<pairKey, threadData>
export const activeThreads = new Map();

// Sparkle state: Map<pairKey, { startTime, releaseTime }>
export const sparkleStates = new Map();

// =============================================
// HELPERS
// =============================================

export function computeBurstBreath(t) {
  const burst = Math.exp(-SPARKLE_BURST_DECAY * t) * Math.sin(SPARKLE_BURST_FREQ * t);
  const breathe = SPARKLE_BREATHE_AMP * Math.sin(SPARKLE_BREATHE_FREQ * t);
  return Math.max(burst + breathe, 0);
}

export function pairSparkleIntensity(sparkle, now) {
  if (sparkle.releaseTime >= 0) {
    const fadeT = now - sparkle.releaseTime;
    const fadeEnv = Math.exp(-SPARKLE_FADE_RATE * fadeT);
    if (fadeEnv < 0.01) return -1; // signal: remove
    return computeBurstBreath(now - sparkle.startTime) * fadeEnv;
  }
  return computeBurstBreath(now - sparkle.startTime);
}

function stepThreadNoseHoover(st) {
  for (let s = 0; s < THREAD_NH_STEPS; s++) {
    const dx = st.y;
    const dy = -st.x + st.y * st.z;
    const dz = 1.0 - st.y * st.y;
    st.x += dx * THREAD_NH_DT;
    st.y += dy * THREAD_NH_DT;
    st.z += dz * THREAD_NH_DT;
  }
}

// =============================================
// THREAD LIFECYCLE
// =============================================

/**
 * Create a new entanglement thread between butterflies a and b.
 * @param {number} a - First butterfly index
 * @param {number} b - Second butterfly index
 * @param {Array} fields - Field attractor array (for chroma shifts)
 * @param {object} ticksUniform - Shared u_ticks uniform reference (sdfUniforms.u_ticks)
 * @param {THREE.Scene} threadScene - Scene to add thread meshes to
 */
export function createThread(a, b, fields, ticksUniform, threadScene) {
  const pointCount = THREAD_POINT_COUNT_MIN + Math.floor(Math.random() * (THREAD_POINT_COUNT_MAX - THREAD_POINT_COUNT_MIN + 1));
  const corePositions = new Float32Array(pointCount * 3);

  // Blend chroma shifts from both butterflies' mapped fields
  const csA = fields[FIELD_MAPPING[a]].particleChromaShift;
  const csB = fields[FIELD_MAPPING[b]].particleChromaShift;
  const blendedChroma = new THREE.Vector3(
    (csA.x + csB.x) / 2, (csA.y + csB.y) / 2, (csA.z + csB.z) / 2
  );
  const lineColor = new THREE.Color().setHSL(0.55, 0.4, 0.65);
  const chromaColor = new THREE.Color(
    Math.cos(blendedChroma.x) * 0.3 + 0.7,
    Math.cos(blendedChroma.y) * 0.3 + 0.7,
    Math.cos(blendedChroma.z) * 0.3 + 0.7
  );
  lineColor.lerp(chromaColor, 0.5);

  // --- Core line ---
  const coreGeo = new THREE.BufferGeometry();
  coreGeo.setAttribute('position', new THREE.BufferAttribute(corePositions, 3));
  const coreMat = new THREE.LineBasicMaterial({
    color: lineColor,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
  const coreLine = new THREE.Line(coreGeo, coreMat);
  threadScene.add(coreLine);

  // --- Glow lines ---
  const glowMat = new THREE.LineBasicMaterial({
    color: lineColor,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
  const glowLines = [];
  const glowPositionsArrays = [];
  const glowOffsets = [];
  for (let g = 0; g < THREAD_GLOW_COUNT; g++) {
    const glowPos = new Float32Array(pointCount * 3);
    const glowGeo = new THREE.BufferGeometry();
    glowGeo.setAttribute('position', new THREE.BufferAttribute(glowPos, 3));
    const line = new THREE.Line(glowGeo, glowMat);
    threadScene.add(line);
    glowLines.push(line);
    glowPositionsArrays.push(glowPos);
    const angle = (g / THREAD_GLOW_COUNT) * Math.PI * 2 + Math.random() * 0.5;
    const radius = 0.3 + Math.random() * 0.7;
    glowOffsets.push({ cos: Math.cos(angle) * radius, sin: Math.sin(angle) * radius });
  }

  // --- Flowing particles ---
  const particlePositions = new Float32Array(THREAD_PARTICLE_COUNT * 3);
  const particlePhases = new Float32Array(THREAD_PARTICLE_COUNT);
  const particleFades = new Float32Array(THREAD_PARTICLE_COUNT);
  const particleTs = new Float32Array(THREAD_PARTICLE_COUNT);
  const particleSpeeds = new Float32Array(THREAD_PARTICLE_COUNT);
  for (let i = 0; i < THREAD_PARTICLE_COUNT; i++) {
    particlePhases[i] = Math.random() * 6.2832;
    particleTs[i] = Math.random();
    particleFades[i] = Math.sin(particleTs[i] * Math.PI);
    particleSpeeds[i] = THREAD_PARTICLE_SPEED_MIN +
      Math.random() * (THREAD_PARTICLE_SPEED_MAX - THREAD_PARTICLE_SPEED_MIN);
  }
  const particleGeo = new THREE.BufferGeometry();
  particleGeo.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
  particleGeo.setAttribute('aPhase', new THREE.BufferAttribute(particlePhases, 1));
  particleGeo.setAttribute('aFade', new THREE.BufferAttribute(particleFades, 1));
  const particleMat = new THREE.ShaderMaterial({
    vertexShader: threadVertexShader,
    fragmentShader: threadFragmentShader,
    uniforms: {
      u_pointSize: { value: THREAD_PARTICLE_SIZE },
      u_ticks: ticksUniform,
      u_chromaShift: { value: blendedChroma },
      u_alpha: { value: 0.0 },
    },
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
  const particleMesh = new THREE.Points(particleGeo, particleMat);
  threadScene.add(particleMesh);

  // Private Nose-Hoover state
  const threadState = {
    x: 0.5 + Math.random() * 1.0,
    y: 0.5 + Math.random() * 1.0,
    z: (Math.random() - 0.5) * 2.0,
  };

  const trail = new Float32Array(pointCount * 2);
  for (let i = 0; i < pointCount; i++) {
    stepThreadNoseHoover(threadState);
    trail[i * 2] = threadState.x * THREAD_DISP_SCALE;
    trail[i * 2 + 1] = threadState.y * THREAD_DISP_SCALE;
  }

  return {
    coreLine, coreMat, corePositions,
    glowLines, glowMat, glowPositionsArrays, glowOffsets,
    particleMesh, particleMat, particlePositions, particleFades, particleTs, particleSpeeds,
    alphaRamp: 1.0, a, b,
    pointCount, threadState, trail, trailHead: 0,
  };
}

// =============================================
// THREAD UPDATE (per-frame visual updates)
// =============================================

/**
 * Spawn indirect threads for pairs with QMI above threshold.
 * Called after all CX groups in a snapshot complete.
 */
export function spawnIndirectThreads(numButterflies, fields, ticksUniform, threadScene, commitColorCb) {
  for (let a = 0; a < numButterflies; a++) {
    for (let b = a + 1; b < numButterflies; b++) {
      const pk = pairKey(a, b);
      if (activeThreads.has(pk)) continue;
      const qmi = timeline.getEntanglement(a, b);
      if (qmi >= 0.15) {
        activeThreads.set(pk, createThread(a, b, fields, ticksUniform, threadScene));
        commitColorCb(a);
        commitColorCb(b);
      }
    }
  }
}

/**
 * Update all active threads — positions, glow, particles, alpha.
 * Also handles pending indirect thread scan.
 */
export function updateThreads(bflyPositions, numButterflies, pendingIndirectScan, activePairsSize, fields, ticksUniform, threadScene, commitColorCb) {
  const hasQuantum = timeline.isLoaded();

  // Indirect threads: scan once after ALL CX groups in a snapshot complete
  let scanDone = false;
  if (hasQuantum && pendingIndirectScan && activePairsSize === 0) {
    scanDone = true;
    spawnIndirectThreads(numButterflies, fields, ticksUniform, threadScene, commitColorCb);
  }

  // Update all active threads
  for (const [pk, thread] of activeThreads) {
    let targetAlpha;
    if (hasQuantum) {
      const qmi = timeline.getEntanglement(thread.a, thread.b);
      targetAlpha = Math.max(qmiToThreadAlpha(qmi), THREAD_ALPHA_FLOOR);
    } else {
      targetAlpha = 1.0;
    }

    thread.alphaRamp += (targetAlpha - thread.alphaRamp) * THREAD_ALPHA_LERP;

    // Step private Nose-Hoover state and write to trail
    stepThreadNoseHoover(thread.threadState);
    const ti = thread.trailHead * 2;
    thread.trail[ti] = thread.threadState.x * THREAD_DISP_SCALE;
    thread.trail[ti + 1] = thread.threadState.y * THREAD_DISP_SCALE;
    thread.trailHead = (thread.trailHead + 1) % thread.pointCount;

    const posA = bflyPositions[thread.a];
    const posB = bflyPositions[thread.b];

    // Strand perpendicular direction in XY plane
    const sdx = posB.x - posA.x, sdy = posB.y - posA.y;
    const strandLen = Math.sqrt(sdx * sdx + sdy * sdy) || 0.001;
    const perpX = -sdy / strandLen, perpY = sdx / strandLen;

    const distFrac = Math.min(strandLen / THREAD_DISP_MAX_DIST, 1.0);
    const amp = THREAD_DISP_NEAR + (THREAD_DISP_FAR - THREAD_DISP_NEAR) * distFrac;

    // 1. Compute core path positions
    const N = thread.pointCount;
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1);
      const envelope = Math.sin(t * Math.PI);

      const trailIdx = ((thread.trailHead - 1 - i) % N + N) % N;
      const dispXY = thread.trail[trailIdx * 2] * envelope * amp;
      const dispZ = thread.trail[trailIdx * 2 + 1] * envelope * amp * 0.5;

      const bx = posA.x + (posB.x - posA.x) * t;
      const by = posA.y + (posB.y - posA.y) * t;
      const bz = posA.z + (posB.z - posA.z) * t;

      const idx = i * 3;
      thread.corePositions[idx] = bx + perpX * dispXY;
      thread.corePositions[idx + 1] = by + perpY * dispXY;
      thread.corePositions[idx + 2] = bz + dispZ;
    }
    thread.coreLine.geometry.attributes.position.needsUpdate = true;

    // 2. Offset glow lines
    for (let g = 0; g < THREAD_GLOW_COUNT; g++) {
      const glowPos = thread.glowPositionsArrays[g];
      const off = thread.glowOffsets[g];
      for (let i = 0; i < N; i++) {
        const t = i / (N - 1);
        const envelope = Math.sin(t * Math.PI);
        const spread = THREAD_GLOW_SPREAD * envelope;
        const idx = i * 3;
        glowPos[idx] = thread.corePositions[idx] + perpX * off.cos * spread;
        glowPos[idx + 1] = thread.corePositions[idx + 1] + perpY * off.cos * spread;
        glowPos[idx + 2] = thread.corePositions[idx + 2] + off.sin * spread;
      }
      thread.glowLines[g].geometry.attributes.position.needsUpdate = true;
    }

    // 3. Flow particles along core path
    for (let p = 0; p < THREAD_PARTICLE_COUNT; p++) {
      thread.particleTs[p] += thread.particleSpeeds[p];
      if (thread.particleTs[p] >= 1.0) thread.particleTs[p] -= 1.0;

      const t = thread.particleTs[p];
      thread.particleFades[p] = Math.sin(t * Math.PI);

      const fIdx = t * (N - 1);
      const i0 = Math.floor(fIdx);
      const i1 = Math.min(i0 + 1, N - 1);
      const frac = fIdx - i0;

      const idx0 = i0 * 3, idx1 = i1 * 3;
      const pidx = p * 3;
      thread.particlePositions[pidx] = thread.corePositions[idx0] + (thread.corePositions[idx1] - thread.corePositions[idx0]) * frac;
      thread.particlePositions[pidx + 1] = thread.corePositions[idx0 + 1] + (thread.corePositions[idx1 + 1] - thread.corePositions[idx0 + 1]) * frac;
      thread.particlePositions[pidx + 2] = thread.corePositions[idx0 + 2] + (thread.corePositions[idx1 + 2] - thread.corePositions[idx0 + 2]) * frac;
    }
    thread.particleMesh.geometry.attributes.position.needsUpdate = true;
    thread.particleMesh.geometry.attributes.aFade.needsUpdate = true;

    // 4. Update alpha for all materials
    thread.coreMat.opacity = THREAD_CORE_OPACITY * thread.alphaRamp;
    thread.glowMat.opacity = THREAD_GLOW_OPACITY * thread.alphaRamp;
    thread.particleMat.uniforms.u_alpha.value = thread.alphaRamp;
  }

  return scanDone;
}

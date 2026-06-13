
// Merges SDF volumetric background + field particles + texture butterflies
// with circuit-driven per-pair coupling.

import * as THREE from 'three';
import {
  stepAllCoupled, stepThomasWithB, clampState, shiftPath, computeBounds, expandBounds,
  prewarm, perturbIfNeeded, getFourWingLocal,
} from './physics/attractors.js';
import { createFields } from './physics/fields.js';
import { createButterflyAttractors, FIELD_MAPPING } from './physics/butterflyAttractors.js';
import {
  sdfVertexShader, buildSdfFragmentShader,
} from './render/sdfShaders.js';
import { vertexShader, fragmentShader } from './render/shaders.js';
import { PALETTES, PALETTE_NAMES } from './butterflyColors.js';
import { updateCoupling, getPairCoupling, getFieldCoupling } from './quantum/coupling.js';
import { connect, onHardwareFidelity } from './quantum/connection.js';
import * as timeline from './quantum/quantumTimeline.js';
import {
  rgbToHsl,
  hslToRgb,
  circularLerp,
} from './quantum/quantumMapping.js';
import {
  activeThreads, sparkleStates, pairSparkleIntensity,
  updateThreads,
} from './render/threadManager.js';
import { createCircuitController } from './quantum/circuitController.js';
import { createRenderPipeline } from './render/renderPipeline.js';
import { createBgButterflies } from './render/bgButterflies.js';
import { createStoryboard } from './story/storyboard.js';
import {
  EPSILON_ENTANGLE, EPSILON_CROSS, DT, DT_BUTTERFLY, STEPS_PER_FRAME,
  PATH_UPDATE_INTERVAL, SDF_PTS, PREWARM_STEPS, CAMERA_Z, CAMERA_FOV,
  SDF_RESOLUTION_SCALE, CHROMATIC_SPREAD,
  SPARKLE_GLOW_BASE, SPARKLE_GLOW_PEAK, SPARKLE_CHROMA_BASE, SPARKLE_CHROMA_PEAK,
  BUTTERFLY_HEIGHT, BUTTERFLY_WIDTH,
  DRIFT_IN_SPEED, SETTLED_SPEED, SETTLE_TIME,
  GUIDE_B, GUIDE_SCALE, GUIDE_INITS, GUIDE_OFFSETS_HOME,
  BASIN_ARRIVE_THRESHOLD, OFFSET_LERP_RATE,
  CHROMA_PULSE_GLOW_PEAK, CHROMA_PULSE_GLOW_BASE,
  CHROMA_PULSE_GLOW_SPREAD_PEAK, CHROMA_PULSE_GLOW_SPREAD_BASE,
  CHROMA_PULSE_SHARP_SPREAD_PEAK, CHROMA_PULSE_SHARP_SPREAD_BASE,
  DAMAGE_RESET_RATE, FOURWING_HOME_BIAS, HSL_MIX_GAIN,
  DRIFT_AMP_X, DRIFT_AMP_Y, DRIFT_FREQ_X, DRIFT_FREQ_Y,
  SDF_EXPOSURE,
} from './config.js';

// --- Storyboard mode (default) ---
// The interactive sandbox is opt-in via URL param: ?interactive=1
const STORYBOARD_MODE = !new URLSearchParams(window.location.search).has('interactive');
let motionScale = 1.0;

// =============================================
// RENDERER
// =============================================
const renderer = new THREE.WebGLRenderer({ antialias: false });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.autoClear = true;
document.body.appendChild(renderer.domElement);


// =============================================
// SCENES & CAMERAS
// =============================================

// SDF scene: fullscreen quad with ortho camera
const sdfScene = new THREE.Scene();
const sdfCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

// Butterfly meshes + threads share perspective camera
const threadScene = new THREE.Scene();  // Threads render to both screen and glow RT
const butterflyScene = new THREE.Scene();
const bgScene = new THREE.Scene();
const perspCamera = new THREE.PerspectiveCamera(
  CAMERA_FOV,
  window.innerWidth / window.innerHeight,
  0.1, 50
);
perspCamera.position.set(0, 0, CAMERA_Z);
perspCamera.lookAt(0, -0.4, 0);

// SDF render target (owned by orchestrator, shared with pipeline)
const rtOpts = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
let sdfW = Math.floor(window.innerWidth * SDF_RESOLUTION_SCALE);
let sdfH = Math.floor(window.innerHeight * SDF_RESOLUTION_SCALE);
const sdfRT = new THREE.WebGLRenderTarget(sdfW, sdfH, rtOpts);

// =============================================
// PHYSICS: CREATE ATTRACTORS
// =============================================
const fields = createFields();
const NUM_FIELDS = fields.length;
const butterflies = createButterflyAttractors();
const NUM_BUTTERFLIES = butterflies.length;

// Store original four-wing initial states (for damage reset)
const fourWingHomeStates = butterflies.map(b => ({ x: b.state.x, y: b.state.y, z: b.state.z }));

// Prewarm fields independently
for (let n = 0; n < NUM_FIELDS; n++) {
  prewarm(fields[n], PREWARM_STEPS, STEPS_PER_FRAME, DT);
}
// Prewarm butterflies independently
for (let n = 0; n < NUM_BUTTERFLIES; n++) {
  prewarm(butterflies[n], PREWARM_STEPS, STEPS_PER_FRAME, DT_BUTTERFLY);
}
// Coupled prewarm
for (let w = 0; w < 100; w++) {
  for (let s = 0; s < STEPS_PER_FRAME; s++) {
    stepAllCoupled(fields, butterflies, EPSILON_ENTANGLE, EPSILON_CROSS, DT, DT_BUTTERFLY, null, FIELD_MAPPING, null);
  }
  for (let n = 0; n < NUM_FIELDS; n++) shiftPath(fields[n]);
}
for (let n = 0; n < NUM_FIELDS; n++) computeBounds(fields[n]);

// Snapshot settled four-wing states as home (post-prewarm)
for (let i = 0; i < NUM_BUTTERFLIES; i++) {
  const s = butterflies[i].state;
  fourWingHomeStates[i].x = s.x;
  fourWingHomeStates[i].y = s.y;
  fourWingHomeStates[i].z = s.z;
}

// Per-butterfly Thomas guide states (independent attractor per butterfly)
const guideStates = GUIDE_INITS.map(ic => ({ x: ic.x, y: ic.y, z: ic.z }));
// Active offsets (lerped toward midpoint during entanglement, home when free)
const guideOffsets = GUIDE_OFFSETS_HOME.map(o => ({ x: o.x, y: o.y, z: o.z }));
// Target offsets (set to midpoint on fire, home on release)
const guideOffsetTargets = GUIDE_OFFSETS_HOME.map(o => ({ x: o.x, y: o.y, z: o.z }));
// Basin targets: null when free, { partner, lerpRate } when converging toward partner's basin
const basinTargets = new Array(NUM_BUTTERFLIES).fill(null);
// Limit-cycle stall detection: count consecutive low-velocity frames per butterfly
const guideStallCounters = new Uint16Array(NUM_BUTTERFLIES);
const STALL_VEL_THRESHOLD = 0.003;  // below this = suspiciously slow (limit cycle)
const STALL_FRAMES_BEFORE_KICK = 300; // ~5s at 60fps before we intervene
const STALL_KICK_STRENGTH = 0.15;    // brief perturbation to escape limit cycle
// Prewarm guide states to settle into their respective basins
for (let w = 0; w < 5000; w++) {
  for (let i = 0; i < NUM_BUTTERFLIES; i++) {
    stepThomasWithB(guideStates[i], GUIDE_B, DT);
  }
}

// =============================================
// SDF SHADER SETUP
// =============================================

// Per-attractor uniform arrays for SDF
const pathUniforms = [];
const boundsUniforms = [];
const chromaUniforms = [];
for (let n = 0; n < NUM_FIELDS; n++) {
  const pts = [];
  for (let i = 0; i < SDF_PTS; i++) pts.push(new THREE.Vector3());
  pathUniforms.push(pts);
  boundsUniforms.push(new THREE.Vector4());
  chromaUniforms.push(new THREE.Vector4());
}

function updateAllUniforms() {
  for (let n = 0; n < NUM_FIELDS; n++) {
    const field = fields[n];
    const buf = field.pathBuf;
    const len = field.pathLength;
    const head = field.head;
    for (let i = 0; i < SDF_PTS; i++) {
      const ri = ((head - SDF_PTS + 1 + i + len) % len) * 3;
      pathUniforms[n][i].set(buf[ri], buf[ri + 1], buf[ri + 2]);
    }
    boundsUniforms[n].set(
      field.bounds.center.x, field.bounds.center.y,
      field.bounds.center.z, field.bounds.radius
    );
    chromaUniforms[n].copy(field.chromaShift);
  }
}
updateAllUniforms();

const SDF_SPACE_FOLDS = 4;
const sdfFragShader = buildSdfFragmentShader(NUM_FIELDS, SDF_PTS, SDF_SPACE_FOLDS, CAMERA_Z);
const sdfUniforms = {
  u_ticks: { value: 0 },
  u_screen: { value: new THREE.Vector3(sdfW, sdfH, 1.0) },
  u_coreRadius: { value: 0.25 },
  u_noiseFreq: { value: 0.9 },
  u_exposure: { value: SDF_EXPOSURE },
};
for (let n = 0; n < NUM_FIELDS; n++) {
  sdfUniforms['u_path' + n] = { value: pathUniforms[n] };
  sdfUniforms['u_bounds' + n] = { value: boundsUniforms[n] };
  sdfUniforms['u_chroma' + n] = { value: chromaUniforms[n] };
}

const sdfMat = new THREE.ShaderMaterial({
  vertexShader: sdfVertexShader,
  fragmentShader: sdfFragShader,
  uniforms: sdfUniforms,
  depthWrite: false,
  depthTest: false,
  blending: THREE.AdditiveBlending,
});
const sdfQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), sdfMat);
sdfScene.add(sdfQuad);

// =============================================
// TEXTURE BUTTERFLY MESHES (5 x PlaneGeometry)
// =============================================
const textureLoader = new THREE.TextureLoader();

function loadTexture(path) {
  return new Promise((resolve, reject) => {
    textureLoader.load(path, resolve, undefined, reject);
  });
}

function createButterflyMaterial(palette, sharedTextures) {
  const { maskRGB, luminance, bump } = sharedTextures;
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uMaskRGB: { value: maskRGB },
      uLuminance: { value: luminance },
      uBump: { value: bump },
      uColorADark: { value: palette.colorADark.clone() },
      uColorALight: { value: palette.colorALight.clone() },
      uColorBDark: { value: palette.colorBDark.clone() },
      uColorBLight: { value: palette.colorBLight.clone() },
      uColorCDark: { value: palette.colorCDark.clone() },
      uColorCLight: { value: palette.colorCLight.clone() },
      uGlowIntensity: { value: 0.02 },
      uRegionAGlow: { value: 0.0 },
      uRimIntensity: { value: 0.0 },
      uRimWidth: { value: 0.06 },
      uRimTransparency: { value: 0.0 },
      uRimWhiteMix: { value: 0.2 },
      uSheenIntensity: { value: 0.0 },
      uDamageAmount: { value: 0.0 },
      uBrightness: { value: 0.3 },
      uPurity: { value: 1.0 },
      uPurityPass: { value: 0.0 },
      uEdgeBlurRadius: { value: 0.25 },
      uPixelSize: { value: 0.02 },
      uTime: { value: 0 },
      uFlapSpeed: { value: 1.5 + Math.random() * 1.0 },
      uFlapAmplitude: { value: 0.12 + Math.random() * 0.10 },
      uPhaseOffset: { value: Math.random() * Math.PI * 2 },
    },
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

function createButterflyMesh(material) {
  const geometry = new THREE.PlaneGeometry(BUTTERFLY_WIDTH, BUTTERFLY_HEIGHT, 32, 24);
  return new THREE.Mesh(geometry, material);
}

// =============================================
// INIT & RENDER LOOP
// =============================================
async function init() {
  const [maskRGB, luminance, bump] = await Promise.all([
    loadTexture('assets/textures/mask_rgb.png'),
    loadTexture('assets/textures/luminance.png'),
    loadTexture('assets/textures/bump.png'),
  ]);
  const sharedTextures = { maskRGB, luminance, bump };

  // Create background butterflies (instanced, simplified)
  const bgBflies = createBgButterflies(sharedTextures, bgScene);

  // Create 5 texture butterfly meshes
  const bflyMeshes = [];
  // Smooth-follow positions for each butterfly
  const bflyPositions = [];
  // Previous frame positions for velocity computation
  const bflyPrevPositions = [];
  // Smoothed velocity for orientation (low-pass filtered)
  const bflyVelocities = [];

  // Off-screen spawn: pick a random edge and a random position along it
  function randomOffscreenPos() {
    const edge = Math.floor(Math.random() * 4);
    const spread = (Math.random() - 0.5) * 6;
    const offDist = 5 + Math.random() * 3; // well outside frustum
    switch (edge) {
      case 0: return new THREE.Vector3(-offDist, spread, 0);       // left
      case 1: return new THREE.Vector3(offDist, spread, 0);        // right
      case 2: return new THREE.Vector3(spread, offDist, 0);        // top
      case 3: return new THREE.Vector3(spread, -offDist, 0);       // bottom
    }
  }

  // Per-butterfly drift phases (decorrelated like qbf-immersive)
  const driftPhases = [];
  // Per-butterfly show time (for storyboard settle ramp per butterfly)
  const bflyShowTimes = [];
  for (let i = 0; i < NUM_BUTTERFLIES; i++) {
    driftPhases.push(i * 1.7 + Math.random() * 0.5);
    bflyShowTimes.push(STORYBOARD_MODE ? -1 : 0); // -1 = not yet shown
  }

  for (let i = 0; i < NUM_BUTTERFLIES; i++) {
    const paletteName = PALETTE_NAMES[i % PALETTE_NAMES.length];
    const palette = PALETTES[paletteName];
    const material = createButterflyMaterial(palette, sharedTextures);
    const mesh = createButterflyMesh(material);

    // Start off-screen at a random edge
    const spawnPos = randomOffscreenPos();
    mesh.position.copy(spawnPos);

    // In storyboard mode, all butterflies start hidden
    if (STORYBOARD_MODE) {
      mesh.visible = false;
    }

    butterflyScene.add(mesh);
    bflyMeshes.push({ mesh, material, name: paletteName });
    bflyPositions.push(spawnPos.clone());
    bflyPrevPositions.push(spawnPos.clone());
    bflyVelocities.push(new THREE.Vector3(0, 0, 0));
  }

  // --- Storyboard: per-butterfly intro target override ---
  // When set, updateButterflyPositions uses this fixed position instead of guide+fourwing.
  // Null means normal guide-driven movement.
  const introTargets = new Array(NUM_BUTTERFLIES).fill(null);

  // --- Storyboard: show a butterfly from a specific side ---
  // centerOverride: if set, a {x,y,z} position to park the butterfly at
  function showButterfly(index, side, centerOverride) {
    if (index < 0 || index >= NUM_BUTTERFLIES) return;
    const mesh = bflyMeshes[index].mesh;
    const pos = bflyPositions[index];
    const offDist = 6;
    const spawnY = (Math.random() - 0.5) * 1.0;

    if (side === 'left') {
      pos.set(-offDist, spawnY, 0);
    } else {
      pos.set(offDist, spawnY, 0);
    }
    bflyPrevPositions[index].copy(pos);
    mesh.position.copy(pos);
    mesh.visible = true;
    // Record show time for per-butterfly settle ramp
    bflyShowTimes[index] = performance.now() / 1000;

    // Set fixed intro target (bypasses guide system entirely)
    if (centerOverride) {
      introTargets[index] = { x: centerOverride.x, y: centerOverride.y, z: centerOverride.z || 0 };
    }
  }

  // Release all butterflies from intro targets back to guide-driven movement.
  // Snaps guide offsets so butterflies continue smoothly from current position
  // instead of jumping to their home guide positions.
  function releaseIntroTargets() {
    for (let i = 0; i < NUM_BUTTERFLIES; i++) {
      if (introTargets[i]) {
        // Compute what the guide position would be WITHOUT the offset,
        // then set the offset so guide + offset = current butterfly position.
        const gs = guideStates[i];
        const gx = gs.x * GUIDE_SCALE;
        const gy = gs.y * GUIDE_SCALE;
        const gz = gs.z * GUIDE_SCALE;
        const pos = bflyPositions[i];
        // Set both current offset and target to match current position
        guideOffsets[i].x = pos.x - gx;
        guideOffsets[i].y = pos.y - gy;
        guideOffsets[i].z = pos.z - gz;
        // Target lerps back to home over time via OFFSET_LERP_RATE
        const home = GUIDE_OFFSETS_HOME[i];
        guideOffsetTargets[i].x = home.x;
        guideOffsetTargets[i].y = home.y;
        guideOffsetTargets[i].z = home.z;
      }
      introTargets[i] = null;
      // Reset show time so settle ramp starts fresh for the zoom-out phase
      bflyShowTimes[i] = performance.now() / 1000;
    }
  }

  function setMotionScale(scale) {
    motionScale = scale;
  }

  // --- Additive color mixing: store original palettes per butterfly ---
  const COLOR_KEYS = ['uColorADark', 'uColorALight', 'uColorBDark', 'uColorBLight', 'uColorCDark', 'uColorCLight'];
  const originalColors = []; // originalColors[i][key] = THREE.Color

  for (let i = 0; i < NUM_BUTTERFLIES; i++) {
    const uniforms = bflyMeshes[i].mesh.material.uniforms;
    const saved = {};
    for (const key of COLOR_KEYS) {
      saved[key] = uniforms[key].value.clone();
    }
    originalColors.push(saved);
  }

  // Per-butterfly QMI state — updated per-gate at the moment of thread creation,
  // NOT when the snapshot commits. This syncs color changes with visual entanglement.
  const colorQmi = Array.from({ length: NUM_BUTTERFLIES }, () => new Float32Array(NUM_BUTTERFLIES));
  const colorPurity = new Float32Array(NUM_BUTTERFLIES).fill(1.0);

  // Practical normalization: in a 5-qubit scrambling circuit, observed qmiSum
  // peaks around 2.0. Using this instead of theoretical max (8.0) which is unreachable.
  const QMI_NORM = 2.0;

  // Update color uniforms for a single butterfly based on current QMI state.
  // Called when QMI changes (gate commits), not every frame.
  function updateColorUniforms(idx) {
    const uniforms = bflyMeshes[idx].mesh.material.uniforms;

    let qmiSum = 0;
    for (let j = 0; j < NUM_BUTTERFLIES; j++) {
      if (j === idx) continue;
      qmiSum += colorQmi[idx][j];
    }

    const mixAmt = Math.min(HSL_MIX_GAIN, qmiSum / QMI_NORM);

    for (const key of COLOR_KEYS) {
      const orig = originalColors[idx][key];
      const [h, s, l] = rgbToHsl(orig.r, orig.g, orig.b);

      if (mixAmt < 0.001 || qmiSum < 0.001) {
        uniforms[key].value.setRGB(orig.r, orig.g, orig.b);
        continue;
      }

      // QMI-weighted circular hue blend from partner's corresponding uniform
      let sinSum = 0, cosSum = 0;
      for (let j = 0; j < NUM_BUTTERFLIES; j++) {
        if (j === idx) continue;
        const w = colorQmi[idx][j];
        if (w < 0.001) continue;
        const pOrig = originalColors[j][key];
        const [ph] = rgbToHsl(pOrig.r, pOrig.g, pOrig.b);
        const angle = ph * Math.PI * 2;
        sinSum += w * Math.sin(angle);
        cosSum += w * Math.cos(angle);
      }
      let blendHue = Math.atan2(sinSum, cosSum) / (Math.PI * 2);
      if (blendHue < 0) blendHue += 1;

      const h2 = circularLerp(h, blendHue, mixAmt);
      const [r, g, b] = hslToRgb(h2, s, l);
      uniforms[key].value.setRGB(r, g, b);
    }
  }

  // Snap QMI + purity state for specific butterflies from committed timeline data
  function commitColorForButterfly(idx) {
    if (!timeline.isLoaded()) return;
    const p = timeline.getPurity(idx);
    colorPurity[idx] = Number.isNaN(p) ? 1.0 : p;
    for (let j = 0; j < NUM_BUTTERFLIES; j++) {
      colorQmi[idx][j] = timeline.getEntanglement(idx, j);
    }
    updateColorUniforms(idx);
  }

  // --- Qubit labels (Q1-Q5) ---
  const labelEls = [];
  for (let i = 0; i < NUM_BUTTERFLIES; i++) {
    const el = document.createElement('div');
    el.className = 'qubit-label';
    el.textContent = `Q${i + 1}`;
    document.body.appendChild(el);
    labelEls.push(el);
  }

  function updateLabels() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    for (let i = 0; i < labelEls.length; i++) {
      const pos = bflyPositions[i].clone();
      pos.project(perspCamera);
      const sx = (pos.x * 0.5 + 0.5) * w;
      const sy = (-pos.y * 0.5 + 0.5) * h + 30; // 30px below center
      // Hide label if butterfly is off-screen
      const onScreen = sx > -20 && sx < w + 20 && sy > -20 && sy < h + 40;
      labelEls[i].style.display = onScreen ? '' : 'none';
      labelEls[i].style.left = `${sx}px`;
      labelEls[i].style.top = `${sy}px`;
    }
  }

  // --- Circuit controller ---
  const circuit = createCircuitController({
    guideStates, guideOffsetTargets, basinTargets,
    bflyPositions, bflyMeshes, perspCamera, renderer, numButterflies: NUM_BUTTERFLIES,
    commitColorForButterfly,
    fields, ticksUniform: sdfUniforms.u_ticks, threadScene,
    storyboardMode: STORYBOARD_MODE,
  });

  // --- Storyboard ---
  let storyboard = null;
  if (STORYBOARD_MODE) {
    // HUD is hidden by default in the HTML; labels are hidden here
    for (const el of labelEls) el.style.display = 'none';
    // Storyboard initialized after pipeline creation (needs bgGradeMat)
  } else {
    // Interactive mode: reveal the HUD (hidden by default to avoid a
    // flash of interactive text before the module graph loads)
    const hud = document.getElementById('hud');
    if (hud) hud.style.display = 'block';
  }

  const clock = new THREE.Clock();
  let frameCount = 0;
  const TARGET_FPS = 30;
  const FRAME_INTERVAL = 1000 / TARGET_FPS;
  let lastFrameTime = 0;

  // Orientation (paper Table 3: pitch, yaw, bank all velocity-dependent)
  const VELOCITY_SMOOTHING = 0.015;
  const BANK_STRENGTH = 0.08;
  const WOBBLE_SPEED = 0.3;
  const WOBBLE_AMP = 0.015;

  // Pitch (θ_β from paper): body tilts forward when moving
  const BASE_PITCH = 0;              // neutral at rest (radians)
  const MAX_PITCH = -25 * Math.PI / 180; // forward tilt at speed (-25°)
  const PITCH_BOB_AMP = 4 * Math.PI / 180; // pitch oscillation coupled to flap (±4°)

  // Yaw: subtle heading turn toward travel direction
  const MAX_YAW = 15 * Math.PI / 180;  // clamp to ±15° to avoid edge-on
  const YAW_SMOOTHING = 0.03;          // slow yaw tracking

  // Velocity-dependent flap modulation (from paper Eqs 2-3, gentled down)
  const BASE_FLAP_SPEED = 2.8;    // slow resting flap (just under hardcoded ~2.1-2.3)
  const MAX_FLAP_SPEED = 3.2;     // peak flap when moving (capped low)
  const BASE_FLAP_AMP = 0.10;     // gentle resting amplitude
  const MAX_FLAP_AMP = 0.14;      // peak amplitude when moving (capped low)
  const FLAP_VELOCITY_SCALE = 3.0; // sigmoid sensitivity to velocity

  // Per-butterfly random base rotations and state
  const basePitches = []; // X base (small random offset)
  const smoothYaws = [];  // smoothed yaw tracking
  const smoothTilts = []; // smoothed Z heading tilt
  for (let i = 0; i < NUM_BUTTERFLIES; i++) {
    basePitches.push((Math.random() - 0.5) * 6 * Math.PI / 180); // X: ±3° random offset
    smoothYaws.push(0);
    smoothTilts.push((Math.random() - 0.5) * 0.3); // start with slight random tilt
  }

  function updateButterflyPositions(dt, elapsed, pc) {
    for (let i = 0; i < NUM_BUTTERFLIES; i++) {
      // In storyboard mode, skip hidden butterflies so guide states
      // don't pull them on-screen before they're revealed
      if (STORYBOARD_MODE && !bflyMeshes[i].mesh.visible) continue;

      const att = butterflies[i];

      let tx, ty, tz;
      const it = introTargets[i];
      if (it) {
        // Intro mode: fixed target position, bypasses guide system entirely
        tx = it.x;
        ty = it.y;
        tz = it.z;
      } else {
        // Guide state = global position from independent Thomas attractor
        const gs = guideStates[i];
        const go = guideOffsets[i];
        const gx = gs.x * GUIDE_SCALE + go.x;
        const gy = gs.y * GUIDE_SCALE + go.y;
        const gz = gs.z * GUIDE_SCALE + go.z;

        // Target = guide position + four-wing local wobble
        const local = getFourWingLocal(att);
        tx = gx + local.x;
        ty = gy + local.y;
        tz = Math.max(-0.6, gz + local.z + 0.1);
      }

      // Sinusoidal drift — suppressed during entanglement so guide state dominates
      // Find max pair coupling for this butterfly (0 = free, 0.3 = fully entangled)
      let maxPC = 0;
      for (let j = 0; j < NUM_BUTTERFLIES; j++) {
        if (i !== j) maxPC = Math.max(maxPC, pc[i * NUM_BUTTERFLIES + j]);
      }
      const driftFade = it ? 0 : (1.0 - maxPC * 2.5); // no drift during intro
      const ph = driftPhases[i];
      const driftX = Math.sin(elapsed * DRIFT_FREQ_X + ph) * DRIFT_AMP_X * driftFade;
      const driftY = Math.sin(elapsed * DRIFT_FREQ_Y + ph * 1.3) * DRIFT_AMP_Y * driftFade;

      // Ramp follow speed: slow drift-in → tight tracking
      // In storyboard mode, each butterfly has its own settle ramp from reveal time
      const showAge = (STORYBOARD_MODE && bflyShowTimes[i] > 0)
        ? (performance.now() / 1000 - bflyShowTimes[i])
        : elapsed;
      const settleT = Math.min(showAge / SETTLE_TIME, 1.0);
      const followSpeed = (DRIFT_IN_SPEED + (SETTLED_SPEED - DRIFT_IN_SPEED) * settleT * settleT) * motionScale;
      const pos = bflyPositions[i];
      const alpha = 1.0 - Math.exp(-followSpeed * dt);
      pos.x += (tx + driftX - pos.x) * alpha;
      pos.y += (ty + driftY - pos.y) * alpha;
      pos.z += (tz - pos.z) * alpha;

      // Velocity from position delta
      const prev = bflyPrevPositions[i];
      const invDt = dt > 0.001 ? 1.0 / dt : 0;
      const rawVx = (pos.x - prev.x) * invDt;
      const rawVy = (pos.y - prev.y) * invDt;
      prev.copy(pos);

      // Low-pass filter velocity
      const vel = bflyVelocities[i];
      vel.x += (rawVx - vel.x) * VELOCITY_SMOOTHING;
      vel.y += (rawVy - vel.y) * VELOCITY_SMOOTHING;

      const speed = Math.sqrt(vel.x * vel.x + vel.y * vel.y);

      // Velocity-dependent flap: sigmoid mapping (paper Eqs 2-3)
      const t = 1.0 / (1.0 + Math.exp(-FLAP_VELOCITY_SCALE * (speed - 0.5)));
      const flapSpeed = BASE_FLAP_SPEED + (MAX_FLAP_SPEED - BASE_FLAP_SPEED) * t;
      const flapAmp = BASE_FLAP_AMP + (MAX_FLAP_AMP - BASE_FLAP_AMP) * t;

      const uniforms = bflyMeshes[i].mesh.material.uniforms;
      uniforms.uFlapSpeed.value = flapSpeed;
      uniforms.uFlapAmplitude.value = flapAmp;

      // --- Orientation (paper Table 3) ---
      const phase = i * 1.7 + 0.5;

      // X pitch: forward tilt scales with speed + bob coupled to flap cycle (phase -π/2)
      const pitchTilt = BASE_PITCH + (MAX_PITCH - BASE_PITCH) * t;
      const flapPhase = elapsed * flapSpeed + (uniforms.uPhaseOffset ? uniforms.uPhaseOffset.value : 0);
      const pitchBob = PITCH_BOB_AMP * t * Math.cos(flapPhase - Math.PI / 2);
      const pitch = basePitches[i] + pitchTilt + pitchBob;

      // Y yaw: smooth turn toward heading direction, clamped to avoid edge-on
      const targetYaw = speed > 0.05 ? Math.atan2(vel.x, 1.0) : 0; // asymmetric: x movement → yaw
      smoothYaws[i] += (Math.max(-MAX_YAW, Math.min(MAX_YAW, targetYaw)) - smoothYaws[i]) * YAW_SMOOTHING;
      const yaw = smoothYaws[i];

      // Z: slow-tracked heading tilt + gentle banking + wobble
      const rawTilt = Math.atan2(vel.y, vel.x + 0.001) * 0.15;
      smoothTilts[i] += (rawTilt - smoothTilts[i]) * 0.01; // very slow tracking
      const bank = -vel.x * BANK_STRENGTH;
      const wobble = Math.sin(elapsed * WOBBLE_SPEED + phase) * WOBBLE_AMP;

      const mesh = bflyMeshes[i].mesh;
      mesh.rotation.set(pitch, yaw, smoothTilts[i] + bank + wobble);
      mesh.position.copy(pos);
    }
  }


  // --- Render pipeline ---
  const pipeline = createRenderPipeline(
    renderer,
    { sdfScene, sdfCamera, butterflyScene, threadScene, bgScene, perspCamera },
    sdfRT, sdfUniforms, NUM_BUTTERFLIES
  );
  const compMat = pipeline.compMat;

  // Initialize storyboard now that pipeline (bgGradeMat) is available
  if (STORYBOARD_MODE) {
    storyboard = createStoryboard({
      camera: perspCamera,
      circuit,
      showButterfly,
      setMotionScale,
      releaseIntroTargets,
      sdfUniforms,
      bgGradeMat: pipeline.bgGradeMat,
      firstButterflyIndex: 2,   // dreamscape (magenta)
      damageTargetIndex: 1,     // goldenSun (yellow) — enters right, gets damaged
      numButterflies: NUM_BUTTERFLIES,
    });
    window.__storyboard = storyboard;
  }

  function animate(now) {
    requestAnimationFrame(animate);
    if (now - lastFrameTime < FRAME_INTERVAL) return;
    lastFrameTime = now;
    frameCount++;
    const dt = clock.getDelta();
    const elapsed = clock.getElapsedTime();

    // --- Coupling lerp ---
    updateCoupling();

    // --- Physics ---
    const pc = getPairCoupling();
    const fc = getFieldCoupling();
    for (let s = 0; s < STEPS_PER_FRAME; s++) {
      if (circuit.damageResetting) {
        // During reset: skip four-wing ODE entirely, just lerp toward home.
        // Still step fields so background particles keep moving.
        for (let i = 0; i < NUM_BUTTERFLIES; i++) {
          const si = butterflies[i].state;
          const h = fourWingHomeStates[i];
          si.x += (h.x - si.x) * DAMAGE_RESET_RATE;
          si.y += (h.y - si.y) * DAMAGE_RESET_RATE;
          si.z += (h.z - si.z) * DAMAGE_RESET_RATE;
        }
      } else {
        stepAllCoupled(fields, butterflies, EPSILON_ENTANGLE, EPSILON_CROSS, DT, DT_BUTTERFLY, pc, FIELD_MAPPING, fc);
        // Gentle home bias: prevents four-wing state from drifting into
        // high-energy orbits over time while preserving short-term chaotic wobble
        for (let i = 0; i < NUM_BUTTERFLIES; i++) {
          const si = butterflies[i].state;
          const h = fourWingHomeStates[i];
          si.x += (h.x - si.x) * FOURWING_HOME_BIAS;
          si.y += (h.y - si.y) * FOURWING_HOME_BIAS;
          si.z += (h.z - si.z) * FOURWING_HOME_BIAS;
        }
      }

      // Step per-butterfly Thomas guide states (independent, no coupling)
      const tdt = DT * 18.0; // ~4x slower than field THOMAS_TIME_SCALE (25.0)
      const GUIDE_VEL_THRESHOLD = 0.012;   // only triggers on post-kick high-energy spikes
      const GUIDE_HOME_RATE = 0.008;      // blend rate toward calm orbit
      for (let i = 0; i < NUM_BUTTERFLIES; i++) {
        const gs = guideStates[i];
        const sx = gs.x, sy = gs.y, sz = gs.z;
        gs.x = sx + (Math.sin(sy) - GUIDE_B * sx) * tdt;
        gs.y = sy + (Math.sin(sz) - GUIDE_B * sy) * tdt;
        gs.z = sz + (Math.sin(sx) - GUIDE_B * sz) * tdt;

        // Reactive damping: pull attractor state toward calm orbit when over-energized
        const dx = gs.x - sx, dy = gs.y - sy, dz = gs.z - sz;
        const vel = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (vel > GUIDE_VEL_THRESHOLD) {
          const home = GUIDE_INITS[i];
          gs.x += (home.x - gs.x) * GUIDE_HOME_RATE;
          gs.y += (home.y - gs.y) * GUIDE_HOME_RATE;
          gs.z += (home.z - gs.z) * GUIDE_HOME_RATE;
          guideStallCounters[i] = 0;
        } else if (vel < STALL_VEL_THRESHOLD) {
          // Limit cycle detection: velocity stays suspiciously low
          if (++guideStallCounters[i] >= STALL_FRAMES_BEFORE_KICK) {
            gs.x += (Math.random() - 0.5) * STALL_KICK_STRENGTH;
            gs.y += (Math.random() - 0.5) * STALL_KICK_STRENGTH;
            gs.z += (Math.random() - 0.5) * STALL_KICK_STRENGTH;
            guideStallCounters[i] = 0;
          }
        } else {
          guideStallCounters[i] = 0;
        }

        clampState(gs, 5.0);

        // Basin convergence: gradually blend toward partner's evolving state
        const bt = basinTargets[i];
        if (bt) {
          const partner = guideStates[bt.partner];
          const dx = partner.x - gs.x;
          const dy = partner.y - gs.y;
          const dz = partner.z - gs.z;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist < BASIN_ARRIVE_THRESHOLD) {
            // Close enough — in the same basin, let dynamics take over
            basinTargets[i] = null;
          } else {
            const r = bt.lerpRate;
            gs.x += dx * r;
            gs.y += dy * r;
            gs.z += dz * r;
          }
        }
      }
    }
    for (let n = 0; n < NUM_FIELDS; n++) {
      perturbIfNeeded(fields[n], frameCount);
      shiftPath(fields[n]);
    }

    // Check if damage reset has settled (stop blending once close enough)
    if (circuit.damageResetting) {
      let allSettled = true;
      for (let i = 0; i < NUM_BUTTERFLIES; i++) {
        const s = butterflies[i].state;
        const h = fourWingHomeStates[i];
        const dx = h.x - s.x, dy = h.y - s.y, dz = h.z - s.z;
        if (dx * dx + dy * dy + dz * dz > 0.01) { allSettled = false; break; }
      }
      if (allSettled) circuit.damageResetting = false;
    }

    // Lerp guide offsets toward targets (midpoint during entanglement, home when free)
    for (let i = 0; i < NUM_BUTTERFLIES; i++) {
      const o = guideOffsets[i];
      const t = guideOffsetTargets[i];
      o.x += (t.x - o.x) * OFFSET_LERP_RATE;
      o.y += (t.y - o.y) * OFFSET_LERP_RATE;
      o.z += (t.z - o.z) * OFFSET_LERP_RATE;
    }

    // --- Auto-play circuit ---
    circuit.update(dt, elapsed);
    if (!STORYBOARD_MODE) circuit.updateHud();

    // --- Storyboard ---
    if (storyboard) storyboard.update(dt, elapsed);

    // --- Sparkle + chroma pulse: aggregate intensities and update composite uniforms ---
    {
      let totalSparkle = 0;
      const toRemove = [];
      for (const [pk, sparkle] of sparkleStates) {
        const val = pairSparkleIntensity(sparkle, elapsed);
        if (val < 0) {
          toRemove.push(pk);
        } else {
          totalSparkle += val;
        }
      }
      for (const pk of toRemove) sparkleStates.delete(pk);

      // Aggregate chroma pulse intensity across all butterflies
      let maxChromaPulse = 0;
      for (let i = 0; i < NUM_BUTTERFLIES; i++) {
        const ci = circuit.chromaPulseIntensity(i, elapsed);
        if (ci > maxChromaPulse) maxChromaPulse = ci;
        // Per-butterfly glow intensity: purity-driven base + sparkle boost
        if (bflyMeshes[i]) {
          const imp = Math.max(0, Math.min(1, 2 * (1 - colorPurity[i])));
          const purityGlow = imp * 0.05;  // 0.0 → 0.08 as purity drops
          bflyMeshes[i].mesh.material.uniforms.uGlowIntensity.value =
            0.02 + purityGlow + ci * 0.08;
        }
      }

      // Purity-driven chromatic spread: ramp from 0.002 → 0.012 as avg purity drops
      let avgImp = 0;
      for (let i = 0; i < NUM_BUTTERFLIES; i++) {
        avgImp += Math.max(0, Math.min(1, 2 * (1 - colorPurity[i])));
      }
      avgImp /= NUM_BUTTERFLIES;
      const purityChroma = 0.002 + avgImp * 0.01; // 0.002 → 0.012

      const sparkleIntensity = Math.min(totalSparkle, 1.0);
      // Combine sparkle, chroma pulse, and purity effects on composite uniforms
      const glowI = Math.max(
        SPARKLE_GLOW_BASE + (SPARKLE_GLOW_PEAK - SPARKLE_GLOW_BASE) * sparkleIntensity,
        CHROMA_PULSE_GLOW_BASE + (CHROMA_PULSE_GLOW_PEAK - CHROMA_PULSE_GLOW_BASE) * maxChromaPulse
      );
      const sharpC = Math.max(
        purityChroma + (SPARKLE_CHROMA_PEAK - SPARKLE_CHROMA_BASE) * sparkleIntensity,
        CHROMA_PULSE_SHARP_SPREAD_BASE + (CHROMA_PULSE_SHARP_SPREAD_PEAK - CHROMA_PULSE_SHARP_SPREAD_BASE) * maxChromaPulse
      );
      compMat.uniforms.u_glowIntensity.value = glowI;
      compMat.uniforms.u_sharpChromaticSpread.value = sharpC;
      // Glow chromatic spread also modulated by chroma pulses
      compMat.uniforms.u_glowChromaticSpread.value = Math.max(
        CHROMATIC_SPREAD,
        CHROMA_PULSE_GLOW_SPREAD_BASE + (CHROMA_PULSE_GLOW_SPREAD_PEAK - CHROMA_PULSE_GLOW_SPREAD_BASE) * maxChromaPulse
      );
    }

    // --- Incremental bounds every frame (O(1)), full recompute every 500 frames ---
    for (let n = 0; n < NUM_FIELDS; n++) {
      expandBounds(fields[n]);
    }
    if (frameCount % 500 === 0) {
      for (let n = 0; n < NUM_FIELDS; n++) computeBounds(fields[n]);
    }

    // --- SDF volumetric uniforms (lower rate) ---
    if (frameCount % PATH_UPDATE_INTERVAL === 0) {
      updateAllUniforms();
      sdfMat.uniformsNeedUpdate = true;
    }
    sdfUniforms.u_ticks.value = elapsed;

    // --- Update background butterflies ---
    bgBflies.update(elapsed);

    // --- Update texture butterfly positions ---
    updateButterflyPositions(dt, elapsed, pc);

    if (updateThreads(bflyPositions, NUM_BUTTERFLIES, circuit.pendingIndirectScan, circuit.activePairs.size, fields, sdfUniforms.u_ticks, threadScene, commitColorForButterfly)) {
      circuit.pendingIndirectScan = false;
    }
    if (!STORYBOARD_MODE) updateLabels();

    // --- Update butterfly shader time ---
    for (let i = 0; i < NUM_BUTTERFLIES; i++) {
      bflyMeshes[i].mesh.material.uniforms.uTime.value = elapsed;
    }

    // --- Render all passes ---
    pipeline.renderFrame({ frameCount, colorPurity, bflyMeshes });
  }

  animate();

  // --- Start storyboard (after first frame renders) ---
  if (storyboard) {
    // Delay start slightly so the first frame renders (black screen)
    requestAnimationFrame(() => storyboard.start());
  }

  // =============================================
  // SERVER CONNECTION (graceful fallback)
  // =============================================
  try {
    connect();
    onHardwareFidelity((data) => {
      console.log(`[QBF] Hardware fidelity: Q${data.damaged_qubit + 1} f_damage=${data.f_damage} f_heal=${data.f_heal}`);
      timeline.setFidelity(data.f_damage, data.f_heal);
    });
  } catch (err) {
    console.warn(`[QBF] Socket.IO not available — standalone mode. ${err.message}`);
  }

  window.addEventListener('resize', () => pipeline.handleResize());
}

init().catch(console.error);

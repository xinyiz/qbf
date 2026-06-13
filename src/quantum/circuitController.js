import * as THREE from 'three';
import {
  BUTTERFLY_WIDTH,
  THREAD_OVERLAP_THRESHOLD,
  BASIN_LERP_BASE, BASIN_LERP_VARIATION, BASIN_ARRIVE_THRESHOLD,
  BASIN_RELEASE_KICK, GUIDE_OFFSETS_HOME,
  HOLD_DURATION_MIN, HOLD_DURATION_MAX, MAX_CONVERGE_TIME,
  GATE_STAGGER_MIN, GATE_STAGGER_MAX, GATE_STAGGER_SINGLE,
  H_PULSE_DURATION, RZ_PULSE_DURATION, H_RZ_BREATH, RZ_CX_BREATH,
  CHROMA_PULSE_ATTACK,
  LAYER_INTERVAL_MIN, LAYER_INTERVAL_MAX,
  FALLBACK_LAYERS, FALLBACK_NUM_LAYERS,
  pairKey,
} from '../config.js';
import { activeThreads, sparkleStates, createThread } from '../render/threadManager.js';
import { fireCXGate, releaseCXGate } from './coupling.js';
import { triggerInteraction } from './connection.js';
import { clampState } from '../physics/attractors.js';
import * as timeline from './quantumTimeline.js';

/**
 * Creates the circuit controller — encapsulates all circuit state machine logic.
 *
 * @param {object} deps - Injected dependencies
 * @param {Array} deps.guideStates - Per-butterfly Thomas guide states (mutated)
 * @param {Array} deps.guideOffsetTargets - Offset targets (mutated)
 * @param {Array} deps.basinTargets - Basin convergence targets (mutated)
 * @param {Array} deps.bflyPositions - Smooth-follow positions (read)
 * @param {Array} deps.bflyMeshes - Butterfly mesh data (read)
 * @param {THREE.PerspectiveCamera} deps.perspCamera - Camera for raycasting
 * @param {THREE.WebGLRenderer} deps.renderer - Renderer for cursor + event binding
 * @param {number} deps.numButterflies - Butterfly count
 * @param {Function} deps.commitColorForButterfly - Callback to snap color state
 * @param {Array} deps.fields - Field attractor array (for createThread)
 * @param {object} deps.ticksUniform - Shared u_ticks uniform (for createThread)
 * @param {THREE.Scene} deps.threadScene - Thread scene (for createThread)
 */
export function createCircuitController(deps) {
  const {
    guideStates, guideOffsetTargets, basinTargets,
    bflyPositions, bflyMeshes, perspCamera, renderer, numButterflies,
    commitColorForButterfly,
    fields, ticksUniform, threadScene,
    storyboardMode = false,
  } = deps;

  const hud = document.getElementById('hud');

  // --- Circuit state ---
  let circuitPhase = 'selecting';
  let selectedQubit = -1;
  let layerIndex = 0;
  let layerTimer = 0;
  let nextLayerInterval = LAYER_INTERVAL_MIN + Math.random() * (LAYER_INTERVAL_MAX - LAYER_INTERVAL_MIN);
  let staggerTimer = -1;
  let pendingSecondGate = null;

  const activePairs = new Map();
  const activeChromaPulses = new Map();

  // Server-driven gate pipeline state
  let gatePipeline = [];
  let gateSubPhase = 'idle';
  let gateSubTimer = 0;
  let singleGateList = [];
  let singleGateDuration = 0;
  let singleGateQubitFn = null;
  let singleGateIndex = 0;
  let singleGateTimer = 0;

  let pendingIndirectScan = false;
  let autoPlay = true;
  let damageResetting = false;

  // --- Damage visual state ---
  let damageAmount = 0;          // current uDamageAmount value on damaged butterfly
  let damageTarget = 0;          // target to lerp toward during heal
  let healSnapTotal = 0;         // total heal snapshots (for layer-by-layer lerp)
  let healSnapCount = 0;         // heal snapshots processed so far

  // --- Reset ---
  function resetCircuitState(phase) {
    circuitPhase = phase;
    layerIndex = 0;
    layerTimer = 0;
    gateSubPhase = 'idle';
    nextLayerInterval = LAYER_INTERVAL_MIN + Math.random() * (LAYER_INTERVAL_MAX - LAYER_INTERVAL_MIN);
  }

  // --- Click selection (raycasting) ---
  const raycaster = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  renderer.domElement.style.cursor = 'pointer';

  renderer.domElement.addEventListener('click', (e) => {
    if (storyboardMode) return; // Storyboard controls circuit programmatically
    if (circuitPhase !== 'selecting') return;

    mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
    mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(mouse, perspCamera);

    const meshes = bflyMeshes.map(b => b.mesh);
    const hits = raycaster.intersectObjects(meshes);
    if (hits.length === 0) return;

    const hitIdx = meshes.indexOf(hits[0].object);
    if (hitIdx < 0) return;

    selectedQubit = hitIdx;
    renderer.domElement.style.cursor = 'default';

    triggerInteraction(selectedQubit).then((response) => {
      console.log(`[QBF] Timeline loaded: ${response.timeline.length} snapshots, damaged Q${response.damaged_qubit + 1}, f_damage=${response.f_damage}, f_heal=${response.f_heal}`);
      timeline.load(response.timeline, response.damaged_qubit, response.f_damage, response.f_heal);
      resetCircuitState('scramble');
    }).catch((err) => {
      console.warn(`[QBF] Server unavailable — standalone mode. ${err.message}`);
      resetCircuitState('scramble');
    });
  });

  // --- Keyboard controls ---
  window.addEventListener('keydown', (e) => {
    if (storyboardMode) return; // Storyboard controls circuit programmatically
    if (e.key === ' ') {
      if (circuitPhase === 'waiting') {
        if (timeline.isLoaded()) {
          timeline.commitQuantumState();
          for (const [, thread] of activeThreads) {
            if (thread.a === selectedQubit || thread.b === selectedQubit) {
              thread.alphaRamp = 0;
            }
          }
          for (let i = 0; i < numButterflies; i++) commitColorForButterfly(i);

          // Apply damage visual: map fidelity [0.5, 1.0] to damageAmount [1.0, 0.0]
          // 0.5 = no recovery = full damage, 1.0 = perfect = no damage
          const fDmg = timeline.getFDamage();
          damageAmount = Math.max(0, Math.min(1, 2.0 * (1.0 - fDmg)));
          damageTarget = Math.max(0, Math.min(1, 2.0 * (1.0 - timeline.getFHeal())));
          bflyMeshes[selectedQubit].mesh.material.uniforms.uDamageAmount.value = damageAmount;
          console.log(`[QBF] Damage applied: Q${selectedQubit + 1} damageAmount=${damageAmount.toFixed(3)} (f_damage=${fDmg.toFixed(3)})`);

          // Count heal snapshots for layer-by-layer lerp
          healSnapTotal = 0;
          healSnapCount = 0;
          for (let s = timeline.getSnapshotIndex(); s < timeline.getSnapshotCount(); s++) {
            // We can't access raw snapshots directly, but we know all remaining are 'heal'
            healSnapTotal++;
          }
        }
        damageResetting = true;
        resetCircuitState('heal');
      } else if (!autoPlay) {
        autoPlay = true;
      }
    } else if (e.key === 'ArrowRight') {
      autoPlay = false;
      if (timeline.isLoaded()) timeline.advanceSnapshot();
    } else if (e.key === 'ArrowLeft') {
      autoPlay = false;
      if (timeline.isLoaded()) timeline.stepBack();
    }
  });

  // --- Gate pair fire/release ---
  function fireGatePair(a, b, elapsed) {
    fireCXGate(a, b);

    const variation = () => (Math.random() - 0.5) * 2 * BASIN_LERP_VARIATION;
    basinTargets[b] = { partner: a, lerpRate: BASIN_LERP_BASE + variation() };

    const midX = (GUIDE_OFFSETS_HOME[a].x + GUIDE_OFFSETS_HOME[b].x) / 2;
    const midY = (GUIDE_OFFSETS_HOME[a].y + GUIDE_OFFSETS_HOME[b].y) / 2;
    const midZ = (GUIDE_OFFSETS_HOME[a].z + GUIDE_OFFSETS_HOME[b].z) / 2;
    guideOffsetTargets[a] = { x: midX, y: midY, z: midZ };
    guideOffsetTargets[b] = { x: midX, y: midY, z: midZ };

    const holdDuration = HOLD_DURATION_MIN + Math.random() * (HOLD_DURATION_MAX - HOLD_DURATION_MIN);
    activePairs.set(pairKey(a, b), { a, b, holdTimer: -1, holdDuration, firedAt: elapsed });
  }

  function releasePair(pk, pair, elapsed) {
    const { a, b } = pair;
    releaseCXGate(a, b);
    const sparkle = sparkleStates.get(pk);
    if (sparkle) sparkle.releaseTime = elapsed;
    basinTargets[b] = null;
    const kick = () => (Math.random() - 0.5) * 2 * BASIN_RELEASE_KICK;
    guideStates[b].x += kick();
    guideStates[b].y += kick();
    guideStates[b].z += kick();
    clampState(guideStates[b], 5.0);
    guideOffsetTargets[a] = { x: GUIDE_OFFSETS_HOME[a].x, y: GUIDE_OFFSETS_HOME[a].y, z: GUIDE_OFFSETS_HOME[a].z };
    guideOffsetTargets[b] = { x: GUIDE_OFFSETS_HOME[b].x, y: GUIDE_OFFSETS_HOME[b].y, z: GUIDE_OFFSETS_HOME[b].z };
    activePairs.delete(pk);
  }

  // --- Chroma pulses ---
  function fireChromaPulse(butterflyIdx, duration, elapsed) {
    activeChromaPulses.set(butterflyIdx, { startTime: elapsed, duration });
  }

  function chromaPulseIntensity(butterflyIdx, elapsed) {
    const pulse = activeChromaPulses.get(butterflyIdx);
    if (!pulse) return 0;
    const t = elapsed - pulse.startTime;
    if (t < 0 || t > pulse.duration * 2) {
      activeChromaPulses.delete(butterflyIdx);
      return 0;
    }
    const attackEnd = pulse.duration * CHROMA_PULSE_ATTACK;
    if (t < attackEnd) return t / attackEnd;
    const decayT = (t - attackEnd) / (pulse.duration - attackEnd);
    return Math.exp(-3.0 * decayT);
  }

  // --- Gate parsing ---
  function parseGates(gates) {
    const hGates = [], rzGates = [], cxEven = [], cxOdd = [];
    for (const g of gates) {
      if (g[0] === 'h' || g[0] === 'rx') hGates.push(g);
      else if (g[0] === 'rz') rzGates.push(g);
      else if (g[0] === 'cx') {
        if (g[1] % 2 === 0) cxEven.push(g);
        else cxOdd.push(g);
      }
    }
    return { hGates, rzGates, cxEven, cxOdd };
  }

  // --- HUD ---
  function updateHud() {
    const pairLabels = [];
    for (const pk of activePairs.keys()) {
      if (activeThreads.has(pk)) {
        const [a, b] = pk.split(',');
        pairLabels.push(`Q${+a + 1}-Q${+b + 1}`);
      }
    }
    const entangleText = pairLabels.length > 0 ? `Entangled: ${pairLabels.join(', ')}` : '';

    const snapIdx = timeline.isLoaded() ? timeline.getSnapshotIndex() : layerIndex;
    const total = timeline.isLoaded() ? timeline.getSnapshotCount() : FALLBACK_NUM_LAYERS;

    switch (circuitPhase) {
      case 'selecting':
        hud.textContent = 'Click a butterfly to damage';
        break;
      case 'scramble':
        hud.textContent = entangleText || `Scrambling... ${snapIdx}/${total}`;
        break;
      case 'waiting': {
        const qLabel = selectedQubit >= 0 ? `Q${selectedQubit + 1}` : '?';
        hud.textContent = entangleText
          ? `${entangleText}  ·  Press Space to damage ${qLabel}`
          : `Press Space to damage ${qLabel}`;
        break;
      }
      case 'heal': {
        const fHl = timeline.isLoaded() ? timeline.getFHeal() : 0;
        hud.textContent = entangleText || `Healing... ${snapIdx}/${total}  F=${(fHl * 100).toFixed(0)}%`;
        break;
      }
      case 'done': {
        const fHlDone = timeline.isLoaded() ? timeline.getFHeal() : 0;
        hud.textContent = entangleText || `Complete  F=${(fHlDone * 100).toFixed(0)}%`;
        break;
      }
    }

    if (!autoPlay && circuitPhase !== 'selecting') {
      hud.textContent += '  [PAUSED — Space to resume]';
    }
  }

  // --- Active pairs update (overlap, hold, release, retry) ---
  function updateActivePairs(dt, elapsed) {
    const overlapDist = BUTTERFLY_WIDTH * THREAD_OVERLAP_THRESHOLD;
    const toRelease = [];
    const toRetry = [];

    for (const [pk, pair] of activePairs) {
      if (pair.holdTimer < 0) {
        const posA = bflyPositions[pair.a];
        const posB = bflyPositions[pair.b];
        if (posA && posB && posA.distanceTo(posB) < overlapDist) {
          pair.holdTimer = 0;
          sparkleStates.set(pk, { startTime: elapsed, releaseTime: -1 });
          if (!activeThreads.has(pk)) {
            activeThreads.set(pk, createThread(pair.a, pair.b, fields, ticksUniform, threadScene));
          }
          commitColorForButterfly(pair.a);
          commitColorForButterfly(pair.b);
          // Spawn indirect threads immediately
          if (timeline.isLoaded()) {
            for (let a = 0; a < numButterflies; a++) {
              for (let b = a + 1; b < numButterflies; b++) {
                const ipk = pairKey(a, b);
                if (activeThreads.has(ipk)) continue;
                const qmi = timeline.getEntanglement(a, b);
                if (qmi >= 0.15) {
                  activeThreads.set(ipk, createThread(a, b, fields, ticksUniform, threadScene));
                  commitColorForButterfly(a);
                  commitColorForButterfly(b);
                }
              }
            }
            pendingIndirectScan = false;
          }
        } else if (elapsed - pair.firedAt > MAX_CONVERGE_TIME) {
          toRetry.push([pk, pair]);
        }
        continue;
      }
      pair.holdTimer += dt;
      if (pair.holdTimer >= pair.holdDuration) {
        toRelease.push([pk, pair]);
      }
    }

    for (const [pk, pair] of toRelease) releasePair(pk, pair, elapsed);
    for (const [pk, pair] of toRetry) {
      const { a, b } = pair;
      releasePair(pk, pair, elapsed);
      fireGatePair(a, b, elapsed);
    }
  }

  // --- Stagger ---
  function updateStagger(dt, elapsed, isServerDriven) {
    if (staggerTimer < 0) return;
    staggerTimer -= dt;
    if (staggerTimer > 0) return;
    staggerTimer = -1;
    if (!pendingSecondGate) return;
    if (isServerDriven) {
      fireGatePair(pendingSecondGate[1], pendingSecondGate[2], elapsed);
    } else {
      fireGatePair(pendingSecondGate[0], pendingSecondGate[1], elapsed);
    }
    pendingSecondGate = null;
  }

  // --- Pipeline helpers ---
  function buildPipeline({ hGates, rzGates, cxEven, cxOdd }) {
    const steps = [];
    if (hGates.length > 0) {
      steps.push({ type: 'single', gates: hGates, duration: H_PULSE_DURATION, qubitFn: g => g[0] === 'h' ? g[1] : g[2] });
    }
    if (hGates.length > 0 && (rzGates.length > 0 || cxEven.length > 0 || cxOdd.length > 0)) {
      steps.push({ type: 'breath', duration: H_RZ_BREATH });
    }
    if (rzGates.length > 0) {
      steps.push({ type: 'single', gates: rzGates, duration: RZ_PULSE_DURATION, qubitFn: g => g[2] });
    }
    if (rzGates.length > 0 && (cxEven.length > 0 || cxOdd.length > 0)) {
      steps.push({ type: 'breath', duration: RZ_CX_BREATH });
    }
    if (cxEven.length > 0) steps.push({ type: 'cx', gates: cxEven });
    if (cxOdd.length > 0) steps.push({ type: 'cx', gates: cxOdd });
    return steps;
  }

  function startNextStep(elapsed) {
    if (gatePipeline.length === 0) {
      gateSubPhase = 'idle';
      pendingIndirectScan = true;
      return;
    }
    const step = gatePipeline[0];

    if (step.type === 'single') {
      gateSubPhase = 'single';
      singleGateList = step.gates;
      singleGateDuration = step.duration;
      singleGateQubitFn = step.qubitFn;
      singleGateIndex = 1;
      singleGateTimer = 0;
      fireChromaPulse(step.qubitFn(step.gates[0]), step.duration, elapsed);
    } else if (step.type === 'breath') {
      gateSubPhase = 'breath';
      gateSubTimer = 0;
    } else if (step.type === 'cx') {
      gateSubPhase = 'cx';
      staggerTimer = -1;
      pendingSecondGate = null;
      fireGatePair(step.gates[0][1], step.gates[0][2], elapsed);
      if (step.gates.length > 1) {
        pendingSecondGate = step.gates[1];
        staggerTimer = GATE_STAGGER_MIN + Math.random() * (GATE_STAGGER_MAX - GATE_STAGGER_MIN);
      }
    }
  }

  function advancePipeline(elapsed) {
    gatePipeline.shift();
    startNextStep(elapsed);
  }

  // --- Server-driven circuit ---
  function advanceServerCircuit(dt, elapsed) {
    if (circuitPhase !== 'scramble' && circuitPhase !== 'heal') return;
    if (!autoPlay) return;

    if (gateSubPhase === 'idle') {
      if (activePairs.size > 0) return;
      layerTimer += dt;
      if (layerTimer < nextLayerInterval) return;

      if (!timeline.advanceSnapshot()) {
        if (circuitPhase === 'heal' && selectedQubit >= 0) {
          // Snap to final heal target
          damageAmount = damageTarget;
          bflyMeshes[selectedQubit].mesh.material.uniforms.uDamageAmount.value = damageAmount;
        }
        circuitPhase = 'done';
        return;
      }
      if (timeline.getCurrentPhase() === 'damage') {
        circuitPhase = 'waiting';
        return;
      }

      const gates = timeline.getCurrentGates();
      if (gates.length === 0) return;

      timeline.commitQuantumState();

      // Layer-by-layer heal lerp: step damageAmount toward damageTarget
      if (circuitPhase === 'heal' && selectedQubit >= 0 && healSnapTotal > 0) {
        healSnapCount++;
        const t = healSnapCount / healSnapTotal;
        const newDamage = damageAmount + (damageTarget - damageAmount) * t;
        bflyMeshes[selectedQubit].mesh.material.uniforms.uDamageAmount.value = newDamage;
      }
      const parsed = parseGates(gates);
      gatePipeline = buildPipeline(parsed);

      const hasSingleQubitGates = parsed.hGates.length > 0 || parsed.rzGates.length > 0;
      nextLayerInterval = hasSingleQubitGates
        ? LAYER_INTERVAL_MIN + Math.random() * (LAYER_INTERVAL_MAX - LAYER_INTERVAL_MIN)
        : 0;
      layerTimer = 0;
      startNextStep(elapsed);
      return;
    }

    if (gateSubPhase === 'single') {
      singleGateTimer += dt;
      if (singleGateIndex < singleGateList.length && singleGateTimer >= GATE_STAGGER_SINGLE) {
        singleGateTimer = 0;
        fireChromaPulse(singleGateQubitFn(singleGateList[singleGateIndex]), singleGateDuration, elapsed);
        singleGateIndex++;
      }
      if (singleGateIndex >= singleGateList.length && singleGateTimer >= singleGateDuration) {
        advancePipeline(elapsed);
      }
      return;
    }

    if (gateSubPhase === 'breath') {
      gateSubTimer += dt;
      if (gateSubTimer >= gatePipeline[0].duration) advancePipeline(elapsed);
      return;
    }

    if (gateSubPhase === 'cx') {
      updateStagger(dt, elapsed, true);
      if (activePairs.size === 0 && staggerTimer < 0) advancePipeline(elapsed);
      return;
    }
  }

  // --- Standalone fallback ---
  function advanceStandaloneCircuit(dt, elapsed) {
    if (circuitPhase !== 'scramble' && circuitPhase !== 'heal') return;

    updateStagger(dt, elapsed, false);

    if (layerIndex >= FALLBACK_NUM_LAYERS) {
      if (activePairs.size > 0) return;
      circuitPhase = circuitPhase === 'scramble' ? 'waiting' : 'done';
      return;
    }

    if (activePairs.size > 0) return;

    layerTimer += dt;
    if (layerTimer < nextLayerInterval) return;
    layerTimer = 0;
    nextLayerInterval = LAYER_INTERVAL_MIN + Math.random() * (LAYER_INTERVAL_MAX - LAYER_INTERVAL_MIN);

    const li = circuitPhase === 'heal' ? (FALLBACK_NUM_LAYERS - 1 - layerIndex) : layerIndex;
    const [gateA, gateB] = FALLBACK_LAYERS[li];
    layerIndex++;

    fireGatePair(gateA[0], gateA[1], elapsed);
    pendingSecondGate = gateB;
    staggerTimer = GATE_STAGGER_MIN + Math.random() * (GATE_STAGGER_MAX - GATE_STAGGER_MIN);
  }

  // --- Main update dispatch ---
  function update(dt, elapsed) {
    if (circuitPhase === 'selecting') return;

    updateActivePairs(dt, elapsed);

    if (timeline.isLoaded()) {
      advanceServerCircuit(dt, elapsed);
    } else {
      advanceStandaloneCircuit(dt, elapsed);
    }
  }

  // --- Programmatic API (for storyboard) ---

  /**
   * Trigger the circuit programmatically (same as clicking a butterfly).
   * Sends POST /trigger, loads timeline, starts scramble phase.
   */
  function triggerProgrammatic(qubitIndex) {
    selectedQubit = qubitIndex;
    renderer.domElement.style.cursor = 'default';

    triggerInteraction(selectedQubit).then((response) => {
      console.log(`[QBF] Timeline loaded: ${response.timeline.length} snapshots, damaged Q${response.damaged_qubit + 1}, f_damage=${response.f_damage}, f_heal=${response.f_heal}`);
      timeline.load(response.timeline, response.damaged_qubit, response.f_damage, response.f_heal);
      resetCircuitState('scramble');
    }).catch((err) => {
      console.warn(`[QBF] Server unavailable — standalone mode. ${err.message}`);
      resetCircuitState('scramble');
    });
  }

  /**
   * Apply damage programmatically (same as pressing Space in 'waiting' state).
   */
  function applyDamageProgrammatic() {
    if (circuitPhase !== 'waiting') return;

    if (timeline.isLoaded()) {
      timeline.commitQuantumState();
      for (const [, thread] of activeThreads) {
        if (thread.a === selectedQubit || thread.b === selectedQubit) {
          thread.alphaRamp = 0;
        }
      }
      for (let i = 0; i < numButterflies; i++) commitColorForButterfly(i);

      const fDmg = timeline.getFDamage();
      damageAmount = Math.max(0, Math.min(1, 2.0 * (1.0 - fDmg)));
      damageTarget = Math.max(0, Math.min(1, 2.0 * (1.0 - timeline.getFHeal())));
      bflyMeshes[selectedQubit].mesh.material.uniforms.uDamageAmount.value = damageAmount;
      console.log(`[QBF] Damage applied: Q${selectedQubit + 1} damageAmount=${damageAmount.toFixed(3)} (f_damage=${fDmg.toFixed(3)})`);

      healSnapTotal = 0;
      healSnapCount = 0;
      for (let s = timeline.getSnapshotIndex(); s < timeline.getSnapshotCount(); s++) {
        healSnapTotal++;
      }
    }
    damageResetting = true;
    if (!storyboardMode) {
      // In storyboard mode, heal is started separately after the freeze
      resetCircuitState('heal');
    }
  }

  /**
   * Start the heal phase programmatically.
   * In storyboard mode, called after the freeze to begin healing.
   */
  function startHealProgrammatic() {
    damageResetting = true;
    resetCircuitState('heal');
  }

  /**
   * Get the current snapshot index (for storyboard progress tracking).
   */
  function getCurrentSnapshotIndex() {
    return timeline.isLoaded() ? timeline.getSnapshotIndex() : layerIndex;
  }

  /**
   * Get the current circuit phase.
   */
  function getCircuitPhase() {
    return circuitPhase;
  }

  /**
   * Get the current timeline phase (init/scramble/damage/heal).
   */
  function getCurrentTimelinePhase() {
    return timeline.isLoaded() ? timeline.getCurrentPhase() : 'init';
  }

  /**
   * Get total snapshot count.
   */
  function getSnapshotCount() {
    return timeline.isLoaded() ? timeline.getSnapshotCount() : FALLBACK_NUM_LAYERS;
  }

  // --- Public interface ---
  return {
    get circuitPhase() { return circuitPhase; },
    get selectedQubit() { return selectedQubit; },
    get damageResetting() { return damageResetting; },
    set damageResetting(v) { damageResetting = v; },
    get autoPlay() { return autoPlay; },
    get activePairs() { return activePairs; },
    get activeChromaPulses() { return activeChromaPulses; },
    get pendingIndirectScan() { return pendingIndirectScan; },
    set pendingIndirectScan(v) { pendingIndirectScan = v; },
    update,
    updateHud,
    chromaPulseIntensity,
    // Programmatic API (storyboard)
    triggerProgrammatic,
    applyDamageProgrammatic,
    startHealProgrammatic,
    getCurrentSnapshotIndex,
    getCircuitPhase,
    getCurrentTimelinePhase,
    getSnapshotCount,
  };
}

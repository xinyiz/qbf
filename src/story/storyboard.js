/**
 * storyboard.js
 * =============
 * Master sequencer for the 8-phase narrative storyboard.
 * Drives camera, butterfly entrances, text overlays, circuit phases,
 * and user interaction into a cinematic sequence.
 *
 * All timing is driven by storyboard state — text, simulation, camera,
 * and motion are orchestrated here, not by independent timers.
 *
 * Usage:
 *   import { createStoryboard } from './storyboard.js';
 *   const story = createStoryboard({ camera, circuit, showButterfly, ... });
 *   story.start();
 *   // In animate loop:
 *   story.update(dt, elapsed);
 */

import {
  CAMERA_Z, CAMERA_Z_CLOSE,
  STORY_INTRO_SETTLE, STORY_BREATHING_DURATION, STORY_ZOOM_DURATION,
  STORY_PROMPT_TIMEOUT, STORY_FREEZE_DURATION, STORY_FREEZE_SPEED,
  STORY_MOTION_RAMP, STORY_EPILOGUE_DELAY, STORY_EPILOGUE_CROSSFADE,
  SDF_EXPOSURE,
} from '../config.js';

// Smooth hermite interpolation
function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Beat indices (matching overlay beats.jsx — 9 beats, 0-indexed)
// Chapters: SCRAMBLING (0–4), DAMAGE (5), HEALING (6–8)
const BEAT = {
  IDENTITY:      0,   // "I am a butterfly. You are a butterfly."
  INTERIORITY:   1,   // Interiority text (camera zooms out)
  INTERACTION:   2,   // Interaction text (scramble layer 2)
  MUTUAL:        3,   // Mutual transformation text (scramble layer 5)
  THE_WHOLE:     4,   // The whole text (scramble complete)
  RUPTURE:       5,   // Rupture text (damage applied)
  HELD:          6,   // Held by the field text (healing)
  RESTORATION:   7,   // "What was lost, can be recovered."
  SELF_HEALING:  8,   // "In the quantum world, reality is self-healing."
};

// Duration of the breath pause between first and second butterfly
const BREATH_PAUSE = 3.0;

// Background fade-in duration (during zoom_out)
const BG_FADE_DURATION = 3.0;
// Nominal bg dim when fully visible (matches renderPipeline BG_DIM)
const BG_DIM_TARGET = 0.9;

/**
 * @param {object} deps
 * @param {THREE.PerspectiveCamera} deps.camera
 * @param {object} deps.circuit           - Circuit controller (with programmatic API)
 * @param {Function} deps.showButterfly        - (index, side, centerOverride?) => void
 * @param {Function} deps.setMotionScale       - (scale) => void
 * @param {Function} deps.releaseIntroTargets  - () => void — release fixed targets
 * @param {object} deps.sdfUniforms            - SDF uniforms (for u_exposure fade)
 * @param {object} deps.bgGradeMat             - Bg grade material (for u_dim fade)
 * @param {number} deps.firstButterflyIndex    - Butterfly index for first intro butterfly
 * @param {number} deps.damageTargetIndex      - Butterfly index for damage target (second intro)
 * @param {number} deps.numButterflies         - Total butterfly count
 */
export function createStoryboard(deps) {
  const {
    camera, circuit, showButterfly, setMotionScale, releaseIntroTargets,
    sdfUniforms, bgGradeMat,
    firstButterflyIndex = 2,
    damageTargetIndex = 1,
    numButterflies = 5,
  } = deps;

  // Fixed positions for intro butterflies (centered above text)
  const INTRO_POS_FIRST  = { x: -0.2, y: -0.1, z: 0 };
  const INTRO_POS_SECOND = { x: 0.4, y: 0.25, z: 0 };

  // --- State ---
  let phase = 'idle';
  let phaseTimer = 0;
  let started = false;
  const shown = new Set();

  let shownBeat3 = false;
  let shownBeat4 = false;
  let shownHeld = false;
  let shownRestoration = false;
  let shownSelfHealing = false;
  let healStartSnapshotIndex = 0;

  // --- Phase transitions ---
  function enterPhase(newPhase) {
    phase = newPhase;
    phaseTimer = 0;
  }

  function setBeat(index, revealLines) {
    if (typeof window.setOverlayBeat === 'function') {
      window.setOverlayBeat(index, revealLines);
    }
  }

  // --- Background fade control ---
  function setBackgroundFade(t) {
    // t: 0 = black, 1 = fully visible
    if (sdfUniforms) sdfUniforms.u_exposure.value = SDF_EXPOSURE * t;
    if (bgGradeMat) bgGradeMat.uniforms.u_dim.value = BG_DIM_TARGET * t;
  }

  // --- Prompt cursor (glow core, timer arc, trailing label) ---
  // Replaces the OS cursor only while the prompt is active.
  const CIRC = 2 * Math.PI * 18;
  let promptEl = null, trailEl = null, arcEl = null;
  let promptRaf = null, autoFireTimeout = null;
  let dotX = 0, dotY = 0; // tracked pointer position
  let lx = 0, ly = 0, t0 = 0;
  let hasFired = false;
  const promptListeners = [];

  function addPromptListener(target, evt, fn, opts) {
    target.addEventListener(evt, fn, opts);
    promptListeners.push({ target, evt, fn, opts });
  }

  function place(el, x, y) {
    el.style.transform = `translate(${x}px,${y}px)`;
  }

  function spawnExhale() {
    if (!promptEl) return;
    const rp = document.createElement('div');
    rp.className = 'fexhale';
    rp.addEventListener('animationend', () => rp.remove());
    promptEl.appendChild(rp);
  }

  function showPrompt() {
    if (promptEl) return;
    hasFired = false;

    const stage = document.querySelector('.stage');
    const accent = stage ? getComputedStyle(stage).getPropertyValue('--accent').trim() : '#eaa6ff';

    // Glow ring + timer arc element (tracks dot position)
    promptEl = document.createElement('div');
    promptEl.className = 'fcur';
    promptEl.style.setProperty('--accent', accent);

    const core = document.createElement('div');
    core.className = 'fcore';

    const dot = document.createElement('div');
    dot.className = 'fdot';

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'farc');
    svg.setAttribute('width', '44');
    svg.setAttribute('height', '44');
    svg.setAttribute('viewBox', '0 0 44 44');
    svg.setAttribute('aria-hidden', 'true');

    const track = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    track.setAttribute('class', 'farc__track');
    track.setAttribute('cx', '22');
    track.setAttribute('cy', '22');
    track.setAttribute('r', '18');

    arcEl = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    arcEl.setAttribute('class', 'farc__arc');
    arcEl.setAttribute('cx', '22');
    arcEl.setAttribute('cy', '22');
    arcEl.setAttribute('r', '18');
    arcEl.style.strokeDasharray = String(CIRC);
    arcEl.style.strokeDashoffset = '0';

    svg.appendChild(track);
    svg.appendChild(arcEl);
    promptEl.appendChild(core);
    promptEl.appendChild(dot);
    promptEl.appendChild(svg);

    // Trailing label
    trailEl = document.createElement('div');
    trailEl.className = 'fcur fcur--trail';
    trailEl.style.setProperty('--accent', accent);
    const label = document.createElement('span');
    label.className = 'fcur__label';
    label.textContent = 'click to perturb the field';
    trailEl.appendChild(label);

    document.body.appendChild(promptEl);
    document.body.appendChild(trailEl);

    // Hide OS cursor while the prompt cursor is active
    document.body.classList.add('cursor-active');

    // Initial position: last known pointer position, or screen center
    if (!dotX && !dotY) {
      dotX = window.innerWidth * 0.5;
      dotY = window.innerHeight * 0.55;
    }
    lx = dotX; ly = dotY;
    place(promptEl, dotX, dotY);
    place(trailEl, dotX, dotY);

    // Fade in
    requestAnimationFrame(() => {
      promptEl.classList.add('is-visible');
      trailEl.classList.add('is-visible');
    });

    // Timer start
    t0 = performance.now();

    // --- Pointer events for prompt-specific behavior ---
    addPromptListener(window, 'pointermove', (e) => {
      dotX = e.clientX;
      dotY = e.clientY;
    });

    addPromptListener(window, 'pointerdown', () => {
      promptEl.classList.add('is-down');
      spawnExhale();
      t0 = performance.now();
    });

    addPromptListener(window, 'pointerup', () => {
      promptEl.classList.remove('is-down');
    });

    addPromptListener(window, 'click', () => {
      if (!hasFired) {
        hasFired = true;
        doApplyDamage();
      }
    });

    // --- rAF loop: sync prompt to dot, label lag, timer arc ---
    function loop(now) {
      if (!promptEl) return;

      // Prompt ring follows dot position exactly
      place(promptEl, dotX, dotY);

      // Lag the trailing label
      lx += (dotX - lx) * 0.11;
      ly += (dotY - ly) * 0.11;
      place(trailEl, lx, ly);

      // Timer progress
      const elapsed = now - t0;
      const p = Math.min(1, elapsed / (STORY_PROMPT_TIMEOUT * 1000));
      arcEl.style.strokeDashoffset = String(CIRC * p);

      // Warning state
      promptEl.classList.toggle('is-ending', p > 0.875);

      // Auto-fire
      if (p >= 1 && !hasFired) {
        hasFired = true;
        spawnExhale();
        promptEl.classList.add('is-autofire');
        autoFireTimeout = setTimeout(() => {
          promptEl && promptEl.classList.remove('is-autofire');
          doApplyDamage();
        }, 600);
        return;
      }

      promptRaf = requestAnimationFrame(loop);
    }
    promptRaf = requestAnimationFrame(loop);
  }

  function hidePrompt() {
    if (promptRaf) { cancelAnimationFrame(promptRaf); promptRaf = null; }
    if (autoFireTimeout) { clearTimeout(autoFireTimeout); autoFireTimeout = null; }

    for (const { target, evt, fn, opts } of promptListeners) {
      target.removeEventListener(evt, fn, opts);
    }
    promptListeners.length = 0;

    if (promptEl) { promptEl.remove(); promptEl = null; }
    if (trailEl) { trailEl.remove(); trailEl = null; }
    arcEl = null;

    // Restore OS cursor
    document.body.classList.remove('cursor-active');
  }

  function doApplyDamage() {
    if (phase !== 'prompt') return;
    hidePrompt();
    circuit.applyDamageProgrammatic();
    setBeat(BEAT.RUPTURE);
    setMotionScale(STORY_FREEZE_SPEED);
    enterPhase('freeze');
  }

  // --- Closing epigraph (E4) ---
  // Field desaturates over the crossfade while the overlay's black cover
  // fades in on top (ease-in, same duration). Once black, the epigraph
  // quotes reveal — sequencing lives in the overlay CSS delays.
  function startEpilogue() {
    const canvas = document.querySelector('canvas');
    if (canvas) {
      canvas.style.filter = 'saturate(1)';
      void canvas.offsetWidth; // flush so the transition has a start value
      canvas.style.transition = `filter ${STORY_EPILOGUE_CROSSFADE}s linear`;
      canvas.style.filter = 'saturate(0)';
    }
    if (typeof window.startOverlayEpilogue === 'function') {
      window.startOverlayEpilogue();
    }
  }

  function showRemainingButterflies() {
    for (let i = 0; i < numButterflies; i++) {
      if (shown.has(i)) continue;
      const side = Math.random() < 0.5 ? 'left' : 'right';
      showButterfly(i, side);
      shown.add(i);
    }
  }

  // --- Public API ---

  function start() {
    if (started) return;
    started = true;

    // Debug: ?epilogue=1 jumps straight to the end-of-story state so the
    // closing epigraph can be iterated on without playing the full story.
    if (new URLSearchParams(window.location.search).has('epilogue')) {
      setBackgroundFade(1);
      camera.position.z = CAMERA_Z;
      showRemainingButterflies();
      setBeat(BEAT.SELF_HEALING);
      shownSelfHealing = true;
      enterPhase('restored');
      phaseTimer = STORY_EPILOGUE_DELAY - 3; // fade-to-black begins in 3s
      return;
    }

    // Black background at start
    setBackgroundFade(0);

    // Zoomed-in camera
    camera.position.z = CAMERA_Z_CLOSE;

    enterPhase('intro_a');

    // First butterfly (magenta) enters from left, parks at center
    showButterfly(firstButterflyIndex, 'left', INTRO_POS_FIRST);
    shown.add(firstButterflyIndex);
  }

  function update(dt, elapsed) {
    if (!started || phase === 'idle' || phase === 'done') return;

    phaseTimer += dt;

    switch (phase) {
      case 'intro_a': {
        // First butterfly settles → show first line "I am a butterfly."
        if (phaseTimer >= STORY_INTRO_SETTLE) {
          setBeat(BEAT.IDENTITY, 1); // reveal only line 1
          enterPhase('intro_breath');
        }
        break;
      }

      case 'intro_breath': {
        // Pause for a breath, then bring in second butterfly (yellow)
        if (phaseTimer >= BREATH_PAUSE) {
          showButterfly(damageTargetIndex, 'right', INTRO_POS_SECOND);
          shown.add(damageTargetIndex);
          enterPhase('intro_b');
        }
        break;
      }

      case 'intro_b': {
        // Second butterfly settles → reveal full text
        if (phaseTimer >= STORY_INTRO_SETTLE) {
          setBeat(BEAT.IDENTITY, 2); // reveal both lines
          enterPhase('breathing');
        }
        break;
      }

      case 'breathing': {
        // Hold for 3 breaths (~9s)
        if (phaseTimer >= STORY_BREATHING_DURATION) {
          // Release intro butterflies from fixed positions to guide-driven movement
          releaseIntroTargets();
          showRemainingButterflies();
          setBeat(BEAT.INTERIORITY);
          enterPhase('zoom_out');
        }
        break;
      }

      case 'zoom_out': {
        // Animate camera + fade in background
        const zoomT = smoothstep(0, STORY_ZOOM_DURATION, phaseTimer);
        camera.position.z = CAMERA_Z_CLOSE + (CAMERA_Z - CAMERA_Z_CLOSE) * zoomT;

        const fadeT = smoothstep(0, BG_FADE_DURATION, phaseTimer);
        setBackgroundFade(fadeT);

        if (phaseTimer >= STORY_ZOOM_DURATION) {
          camera.position.z = CAMERA_Z;
          setBackgroundFade(1);
          circuit.triggerProgrammatic(damageTargetIndex);
          enterPhase('scrambling');
          shownBeat3 = false;
          shownBeat4 = false;
        }
        break;
      }

      case 'scrambling': {
        const snapIdx = circuit.getCurrentSnapshotIndex();
        const circPhase = circuit.circuitPhase;

        if (!shownBeat3 && snapIdx >= 3) {
          setBeat(BEAT.INTERACTION);
          shownBeat3 = true;
        }

        if (!shownBeat4 && snapIdx >= 5) {
          setBeat(BEAT.MUTUAL);
          shownBeat4 = true;
        }

        if (circPhase === 'waiting' || circPhase === 'done') {
          setBeat(BEAT.THE_WHOLE);
          enterPhase('prompt');
        }
        break;
      }

      case 'prompt': {
        if (phaseTimer >= 15.0) {
          showPrompt(); // idempotent — no-op once the cursor exists
        }
        // Auto-fire handled by cursor timer rAF loop, not phaseTimer
        break;
      }

      case 'freeze': {
        if (phaseTimer >= STORY_FREEZE_DURATION) {
          // Start the heal circuit now (not during freeze)
          circuit.startHealProgrammatic();
          healStartSnapshotIndex = circuit.getCurrentSnapshotIndex();
          enterPhase('healing');
        }
        break;
      }

      case 'healing': {
        // Gradually ramp motion back to full speed
        const rampT = Math.min(1, phaseTimer / STORY_MOTION_RAMP);
        const motionT = STORY_FREEZE_SPEED + (1.0 - STORY_FREEZE_SPEED) * smoothstep(0, 1, rampT);
        setMotionScale(motionT);

        const healProgress = circuit.getCurrentSnapshotIndex() - healStartSnapshotIndex;

        // Show HELD at absolute snapshot 9 (healProgress = 9 - healStart)
        if (!shownHeld && healProgress >= 2) {
          setBeat(BEAT.HELD);
          shownHeld = true;
        }

        // Show RESTORATION at absolute snapshot 12 (healProgress = 12 - healStart)
        if (!shownRestoration && healProgress >= 5) {
          setBeat(BEAT.RESTORATION);
          shownRestoration = true;
        }

        if (circuit.circuitPhase === 'done') {
          setMotionScale(1.0);
          enterPhase('restored');
        }
        break;
      }

      case 'restored': {
        // Hold restoration text, then show final beat
        if (!shownSelfHealing && phaseTimer >= 8.0) {
          setBeat(BEAT.SELF_HEALING);
          shownSelfHealing = true;
        }
        // After the hold, desaturate + fade to black, then epigraph
        if (phaseTimer >= STORY_EPILOGUE_DELAY) {
          startEpilogue();
          enterPhase('done');
        }
        break;
      }

      case 'done':
        break;
    }
  }

  // Initialize black + close-up immediately (start() is deferred one frame,
  // so without this the first rendered frame flashes the full visible field).
  setBackgroundFade(0);
  camera.position.z = CAMERA_Z_CLOSE;

  return {
    start,
    update,
    get phase() { return phase; },
    get started() { return started; },
  };
}

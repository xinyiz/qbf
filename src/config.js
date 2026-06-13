// =============================================
// TUNABLE CONSTANTS
// =============================================

// Physics
export const EPSILON_ENTANGLE = 0.1;
export const EPSILON_CROSS = 0.015;
export const DT = 0.0004;
export const DT_BUTTERFLY = 0.00038;
export const STEPS_PER_FRAME = 12;
export const PATH_UPDATE_INTERVAL = 2;
export const SDF_PTS = 60;
export const PREWARM_STEPS = 80000;
export const CAMERA_Z = 8.0;
export const CAMERA_FOV = 2 * Math.atan(0.5) * 180 / Math.PI; // ~53.1 degrees
export const SDF_RESOLUTION_SCALE = 0.5;
export const SDF_RENDER_INTERVAL = 2;
export const SDF_EXPOSURE = 1.6;

// Rim glow + sheen (foreground butterflies)
export const RIM_INTENSITY = 1.75;
export const RIM_WIDTH = 0.028;
export const RIM_WHITE_MIX = 0.15;
export const CENTER_TRANSPARENCY = 0.2;
export const SHEEN_INTENSITY = 0.2;
export const REGION_A_BLOOM = 0.4;

// Glow + blur
export const GLOW_RESOLUTION_SCALE = 0.64;
export const BLOOM_RESOLUTION_SCALE = 0.8;
export const GLOW_BLUR_RADIUS = 8.0;
export const CHROMATIC_SPREAD = 0.01;

// Sparkle effect — entanglement glow burst
export const SPARKLE_GLOW_BASE = 0.2;
export const SPARKLE_GLOW_PEAK = 2.92;
export const SPARKLE_CHROMA_BASE = 0.001;
export const SPARKLE_CHROMA_PEAK = 0.012;
export const SPARKLE_BURST_FREQ = 8.0;
export const SPARKLE_BURST_DECAY = 2.5;
export const SPARKLE_BREATHE_AMP = 0.15;
export const SPARKLE_BREATHE_FREQ = 1.2;
export const SPARKLE_FADE_RATE = 2.0;
export const SHARP_BLUR_MIN = 0.3;
export const SHARP_BLUR_MAX = 0.95;
export const THREAD_BLUR_RADIUS = 5.0;

// Butterfly geometry
export const BUTTERFLY_HEIGHT = 0.7;
export const BUTTERFLY_ASPECT = 2603 / 1928;
export const BUTTERFLY_WIDTH = BUTTERFLY_HEIGHT * BUTTERFLY_ASPECT;

// Butterfly position tracking
export const DRIFT_IN_SPEED = 0.5;
export const SETTLED_SPEED = 3.0;
export const SETTLE_TIME = 8.0;

// Per-butterfly Thomas guide states
export const GUIDE_B = 0.2075;
export const GUIDE_SCALE = 0.62;
export const GUIDE_INITS = [
  { x: -1.1, y: 0.8, z: 1.3 },
  { x: 1.1, y: 1.1, z: -0.1 },
  { x: 0.7, y: -1.2, z: 0.5 },
  { x: -0.5, y: -0.9, z: 1.1 },
  { x: 0.9, y: 0.3, z: -1.2 },
];
export const GUIDE_OFFSETS_HOME = [
  { x: -2.7, y: -0.4, z: 0.3 },
  { x: -1.0, y: -1.2, z: 0.0 },
  { x: -1.2, y: -1.2, z: 0.0 },
  { x: 0.8, y: -1.3, z: -0.2 },
  { x: 1.4, y: -0.8, z: 0.0 },
];
export const BASIN_LERP_BASE = 0.004;
export const BASIN_LERP_VARIATION = 0.006;
export const BASIN_ARRIVE_THRESHOLD = 0.15;
export const BASIN_RELEASE_KICK = 0.6;
export const OFFSET_LERP_RATE = 0.006;

// Entanglement thread strands
export const THREAD_POINT_COUNT_MIN = 280;
export const THREAD_POINT_COUNT_MAX = 300;
export const THREAD_DISP_NEAR = 0.05;
export const THREAD_DISP_FAR = 0.6;
export const THREAD_DISP_MAX_DIST = 6.0;
export const THREAD_OVERLAP_THRESHOLD = 0.6;
export const THREAD_ALPHA_LERP = 0.04;
export const THREAD_ALPHA_FLOOR = 0.2;

// Thread visual: line bundle + flowing particles (foreground)
export const THREAD_GLOW_COUNT = 20;
export const THREAD_GLOW_SPREAD = 0.08;
export const THREAD_GLOW_OPACITY = 0.1;
export const THREAD_CORE_OPACITY = 0.3;

// Thread visual (background)
export const BG_THREAD_COUNT = 44;
export const BG_THREAD_GLOW_COUNT = 6;
export const BG_THREAD_GLOW_SPREAD_MIN = 0.07;
export const BG_THREAD_GLOW_SPREAD_MAX = 0.12;
export const BG_THREAD_GLOW_OPACITY = 0.24;
export const BG_THREAD_CORE_OPACITY = 0.9;
export const THREAD_PARTICLE_COUNT = 100;
export const THREAD_PARTICLE_SIZE = 7.0;
export const THREAD_PARTICLE_SPEED_MIN = 0.002;
export const THREAD_PARTICLE_SPEED_MAX = 0.006;

// Nose-Hoover attractor for thread trajectory shape
export const THREAD_NH_DT = 0.01;
export const THREAD_NH_STEPS = 3;
export const THREAD_DISP_SCALE = 0.5;

// Gate animation timing — waltz rhythm
export const WALTZ_BEAT = 1.0;
export const H_PULSE_DURATION = WALTZ_BEAT;
export const RZ_PULSE_DURATION = WALTZ_BEAT;
export const GATE_STAGGER_SINGLE = WALTZ_BEAT * 0.5;
export const H_RZ_BREATH = WALTZ_BEAT * 0.5;
export const RZ_CX_BREATH = WALTZ_BEAT;
export const CHROMA_PULSE_GLOW_PEAK = 2.0;
export const CHROMA_PULSE_GLOW_BASE = 1.0;
export const CHROMA_PULSE_GLOW_SPREAD_PEAK = 0.05;
export const CHROMA_PULSE_GLOW_SPREAD_BASE = 0.03;
export const CHROMA_PULSE_SHARP_SPREAD_PEAK = 0.02;
export const CHROMA_PULSE_SHARP_SPREAD_BASE = 0.006;
export const CHROMA_PULSE_ATTACK = 0.3;

// CX gate timing — waltz-derived
export const GATE_STAGGER_MIN = WALTZ_BEAT * 2.0;
export const GATE_STAGGER_MAX = WALTZ_BEAT * 3.0;
export const HOLD_DURATION_MIN = WALTZ_BEAT * 6;
export const HOLD_DURATION_MAX = WALTZ_BEAT * 9;
export const MAX_CONVERGE_TIME = WALTZ_BEAT * 8;
export const LAYER_INTERVAL_MIN = WALTZ_BEAT * 0.5;
export const LAYER_INTERVAL_MAX = WALTZ_BEAT * 0.5;

// Damage reset
export const DAMAGE_RESET_RATE = 0.03;
export const FOURWING_HOME_BIAS = 0.0005;

// HSL color mixing
export const HSL_MIX_GAIN = 1.0;

// Fallback standalone scramble layers
export const FALLBACK_LAYERS = [
  [[0, 1], [2, 3]],
  [[0, 2], [3, 4]],
  [[0, 3], [1, 4]],
  [[0, 4], [1, 2]],
  [[1, 3], [2, 4]],
];
export const FALLBACK_NUM_LAYERS = FALLBACK_LAYERS.length;

// Background butterflies
export const BG_BUTTERFLY_COUNT = 34;
export const BG_Z_NEAR = -2.3;
export const BG_Z_FAR = -4.0;
export const BG_SCALE_MIN = 0.5;
export const BG_SCALE_MAX = 0.8;
export const BG_BRIGHTNESS = 0.5;

// Storyboard camera
export const CAMERA_Z_CLOSE = 2.8;

// Storyboard phase timing (seconds)
export const STORY_INTRO_SETTLE = 5.0;       // time for butterfly to settle after entering
export const STORY_BREATHING_DURATION = 9.0; // 3 breaths ~9s
export const STORY_ZOOM_DURATION = 9.0;      // camera zoom-out duration
export const STORY_PROMPT_TIMEOUT = 40.0;    // auto-click after 40s
export const STORY_FREEZE_DURATION = 20.0;   // near-freeze hold after damage
export const STORY_MOTION_RAMP = 6.0;        // seconds to lerp motion back to full speed
export const STORY_FREEZE_SPEED = 0.05;      // motion multiplier during freeze

// Closing epigraph (E4 "The last thing")
// Hold the last story beat, then the field desaturates and fades fully to
// black; only once black do the epigraph quotes reveal.
export const STORY_EPILOGUE_DELAY = 40.0;     // healing end → fade-to-black begins
export const STORY_EPILOGUE_CROSSFADE = 20.0; // desaturate + fade-to-black duration

// Sinusoidal drift
export const DRIFT_AMP_X = 0.8;
export const DRIFT_AMP_Y = 0.6;
export const DRIFT_FREQ_X = 0.1;
export const DRIFT_FREQ_Y = 0.08;

// Utility
export function pairKey(a, b) {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

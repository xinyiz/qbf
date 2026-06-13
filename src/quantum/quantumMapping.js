/**
 * quantumMapping.js
 * =================
 * Pure functions mapping quantum observables to visual parameters.
 * Isolated for easy tuning — no state, no side effects.
 */

// Dead zone below which QMI is treated as noise floor (invisible)
const QMI_NOISE_FLOOR = 0.005;

/**
 * Map QMI value to thread alpha.
 *
 * Dead zone + sqrt remap. Designed so the damage event creates a visible
 * "darkening" — Q2's threads fade noticeably when ancilla severs correlations.
 *
 *   QMI < 0.005 ->  0.0   (invisible — below noise floor)
 *   QMI 0.005-1.0 -> sqrt((qmi - 0.005) / 0.995)
 *
 * Examples:
 *   QMI 0.003 -> 0.0   (invisible)
 *   QMI 0.01  -> 0.07  (faint wisp)
 *   QMI 0.10  -> 0.31  (clearly present)
 *   QMI 0.50  -> 0.70
 *   QMI 1.00  -> 1.0   (full opacity — direct CX pair during hold)
 */
export function qmiToThreadAlpha(qmi) {
  if (qmi < QMI_NOISE_FLOOR) return 0.0;
  return Math.sqrt((qmi - QMI_NOISE_FLOOR) / (1.0 - QMI_NOISE_FLOOR));
}

// =============================================
// HSL Utilities
// =============================================

/**
 * Convert RGB [0,1] to HSL. Returns [h, s, l] with h on [0,1].
 */
export function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) return [0, 0, l];

  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;

  return [h, s, l];
}

/**
 * Convert HSL to RGB. All values on [0,1].
 */
export function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];

  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;

  function hue2rgb(t) {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1/6) return p + (q - p) * 6 * t;
    if (t < 1/2) return q;
    if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
    return p;
  }

  return [hue2rgb(h + 1/3), hue2rgb(h), hue2rgb(h - 1/3)];
}

/**
 * Shortest-path circular lerp between two hues on [0,1].
 */
export function circularLerp(h1, h2, t) {
  let diff = h2 - h1;
  if (diff > 0.5) diff -= 1;
  if (diff < -0.5) diff += 1;
  let h = h1 + diff * t;
  if (h < 0) h += 1;
  if (h > 1) h -= 1;
  return h;
}


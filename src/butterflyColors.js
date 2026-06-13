import * as THREE from 'three';

/**
 * Pastel palettes with more color saturation.
 * "Light" colors stay vibrant rather than washing toward white.
 */
export const PALETTES = {
  // Coral/salmon + teal + lavender
  roseGarden: {
    colorADark: new THREE.Color(0.86, 0.39, 0.52),
    colorALight: new THREE.Color(0.96, 0.58, 0.73),
    colorBDark: new THREE.Color(0.9, 0.9, 0.5),
    colorBLight: new THREE.Color(0.9, 0.7, 0.6),
    colorCDark: new THREE.Color(0.35, 0.4, 0.9),
    colorCLight: new THREE.Color(0.5, 0.55, 0.95),
  },

  // Golden yellow + coral + turquoise
  goldenSun: {
    colorADark: new THREE.Color(0.92, 0.74, 0.42),
    colorALight: new THREE.Color(0.98, 0.84, 0.46),
    colorBDark: new THREE.Color(0.88, 0.32, 0.68),
    colorBLight: new THREE.Color(0.93, 0.6, 0.7),
    colorCDark: new THREE.Color(0.3, 0.65, 0.7),
    colorCLight: new THREE.Color(0.4, 0.8, 0.75),
  },

  // Orchid + mint + coral
  dreamscape: {
    colorADark: new THREE.Color(0.68, 0.25, 0.66),
    colorALight: new THREE.Color(0.84, 0.61, 0.73),
    colorBDark: new THREE.Color(0.25, 0.40, 0.71),
    colorBLight: new THREE.Color(0.76, 0.80, 0.80),
    colorCDark: new THREE.Color(0.91, 0.60, 0.39),
    colorCLight: new THREE.Color(0.90, 0.70, 0.60),
  },

  // Carnation pink + aqua + lemon
  candySwirl: {
    colorADark: new THREE.Color(0.23, 0.75, 0.84),
    colorALight: new THREE.Color(0.43, 0.84, 0.90),
    colorBDark: new THREE.Color(0.95, 0.87, 0.43),
    colorBLight: new THREE.Color(0.97, 0.89, 0.51),
    colorCDark: new THREE.Color(0.75, 0.4, 0.7),
    colorCLight: new THREE.Color(0.75, 0.7, 0.9),
  },

  // Periwinkle + sage + blush
  softSpectrum: {
    colorADark: new THREE.Color(0.38, 0.38, 0.78),
    colorALight: new THREE.Color(0.70, 0.62, 0.95),
    colorBDark: new THREE.Color(0.42, 0.79, 0.42),
    colorBLight: new THREE.Color(0.65, 0.95, 0.6),
    colorCDark: new THREE.Color(0.75, 0.4, 0.5),
    colorCLight: new THREE.Color(0.92, 0.6, 0.65),
  },
};

export const PALETTE_NAMES = Object.keys(PALETTES);

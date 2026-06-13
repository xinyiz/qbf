// --- Butterfly shader ---

export const vertexShader = /* glsl */ `
  uniform float uTime;
  uniform float uFlapSpeed;
  uniform float uFlapAmplitude;
  uniform float uPhaseOffset;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec3 pos = position;

    // Wing distance: 0 at body center, 1 at wing tips
    float wingDist = abs(uv.x - 0.5) * 2.0;

    // --- Wing flap ---
    float flap = sin(uTime * uFlapSpeed + uPhaseOffset) * uFlapAmplitude * wingDist;

    pos.y += flap;

    // Static Z curvature: wings curve forward at tips for 3D dimensionality
    pos.z += wingDist * wingDist * 0.08;

    // Dynamic Z from flap — wing tips come toward viewer on downstroke
    pos.z -= flap * 0.3;

    // --- Antenna sway (additive, decorrelated from flap) ---
    // Mask: upper-center region, stronger toward antenna tips
    float antHeight = smoothstep(0.55, 0.78, uv.y);
    float antCenter = 1.0 - smoothstep(0.0, 0.25, abs(uv.x - 0.5));
    float antMask = antHeight * antCenter;

    // Slow organic sway — different frequency/phase from flap
    float antTime = uTime * 0.7 + uPhaseOffset * 1.6;
    float antSwayX = sin(antTime) * 0.015 + sin(antTime * 1.7 + 0.8) * 0.008;
    float antSwayY = cos(antTime * 1.3 + 0.5) * 0.006;

    pos.x += antSwayX * antMask;
    pos.y += antSwayY * antMask;

    vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
    vWorldPos = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

export const fragmentShader = /* glsl */ `
  uniform sampler2D uMaskRGB;
  uniform sampler2D uLuminance;
  uniform sampler2D uBump;

  uniform vec3 uColorADark;
  uniform vec3 uColorALight;
  uniform vec3 uColorBDark;
  uniform vec3 uColorBLight;
  uniform vec3 uColorCDark;
  uniform vec3 uColorCLight;

  uniform float uGlowIntensity;
  uniform float uRegionAGlow;    // extra emissive boost for region A (glow pass only)
  uniform float uBrightness;     // output multiplier: 1.0 for glow source, lower for sharp pass
  uniform float uPurity;         // Tr(ρ²): 1.0 = pure, 0.5 = maximally mixed
  uniform float uPurityPass;     // 1.0 = output purity as grayscale, 0.0 = normal render
  uniform float uEdgeBlurRadius; // silhouette blur radius in UV space (scaled by impurity)
  uniform float uPixelSize;      // coarse grid cell size in UV space (matches glow pixelation)
  uniform float uRimIntensity;     // edge glow strength (0 = off)
  uniform float uRimWidth;         // how far glow extends into wing (in mask-density units)
  uniform float uRimTransparency;  // center transparency (0 = fully opaque, 1 = fully transparent at center)
  uniform float uRimWhiteMix;      // 0 = own color, 1 = pure white rim
  uniform float uSheenIntensity;   // specular sheen strength
  uniform float uDamageAmount;     // 0.0 = healthy, 1.0 = fully damaged (dims + desaturates)

  varying vec2 vUv;
  varying vec3 vWorldPos;

  // Sum of mask channels at a UV position (defines silhouette density)
  float maskSum(vec2 uv) {
    vec3 m = texture2D(uMaskRGB, uv).rgb;
    return m.r + m.g + m.b;
  }

  // Hue rotation via RGB rotation matrix
  vec3 hueShift(vec3 col, float angle) {
    float s = sin(angle);
    float c = cos(angle);
    vec3 k = vec3(0.57735); // 1/sqrt(3)
    return col * c + cross(k, col) * s + k * dot(k, col) * (1.0 - c);
  }

  void main() {
    vec3 masks = texture2D(uMaskRGB, vUv).rgb;
    float detail = texture2D(uLuminance, vUv).r;

    float maskA = masks.r;
    float maskB = masks.g;
    float maskC = masks.b;
    float totalMask = maskA + maskB + maskC;

    // Wing distance: 0 at body, 1 at tips (symmetric)
    float wingDist = abs(vUv.x - 0.5) * 2.0;

    // Per-zone hue shift: rotation from inner to outer wing
    float shiftA = wingDist * 0.85;
    float shiftB = wingDist * -0.65;
    float shiftC = wingDist * 0.45;

    vec3 colorA = hueShift(mix(uColorADark, uColorALight, detail), shiftA);
    vec3 colorB = hueShift(mix(uColorBDark, uColorBLight, detail), shiftB);
    vec3 colorC = hueShift(mix(uColorCDark, uColorCLight, detail), shiftC);

    vec3 color = (colorA * maskA + colorB * maskB + colorC * maskC) / max(totalMask, 0.4);


    float glowFactor = detail * detail * uGlowIntensity;
    color += color * glowFactor;

    // Region A bloom boost (glow pass only)
    color += color * maskA * uRegionAGlow;

    float impurity = uPurityPass > 0.5 ? 0.0 : clamp(2.0 * (1.0 - uPurity), 0.0, 1.0);

    float silhouetteMask = totalMask;
    if (impurity > 0.0) {
      float r = impurity * uEdgeBlurRadius;
      float bm = maskSum(vUv) * 0.25;
      bm += maskSum(vUv + vec2( r,  0.0)) * 0.125;
      bm += maskSum(vUv + vec2(-r,  0.0)) * 0.125;
      bm += maskSum(vUv + vec2( 0.0,  r)) * 0.125;
      bm += maskSum(vUv + vec2( 0.0, -r)) * 0.125;
      bm += maskSum(vUv + vec2( r,  r)) * 0.0625;
      bm += maskSum(vUv + vec2(-r,  r)) * 0.0625;
      bm += maskSum(vUv + vec2( r, -r)) * 0.0625;
      bm += maskSum(vUv + vec2(-r, -r)) * 0.0625;
      silhouetteMask = bm;
    }

    // Save pre-fade color for rim glow (edgeFade drives color to ~0 at edges)
    vec3 preFadeColor = color;

    float edgeOuter = mix(1.0, 0.20, impurity);
    float edgeFade = smoothstep(0.05, edgeOuter, silhouetteMask);
    color *= edgeFade;

    float finalAlpha = mix(smoothstep(0.0, 0.9, silhouetteMask), smoothstep(0.0, 0.4, silhouetteMask), impurity);

    // --- Procedural 3D dome for sheen + fresnel ---
    float wingCenterX = vUv.x < 0.5 ? 0.3 : 0.7;
    float dnx = (vUv.x - wingCenterX) * 4.0;
    float dny = (vUv.y - 0.5) * 4.0;
    vec3 domeNormal = normalize(vec3(-dnx, -dny, 2.5));
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    vec3 lightDir = normalize(vec3(0.5, 1.0, 1.0));
    vec3 halfVec = normalize(lightDir + viewDir);

    // 3D dome shading: diffuse gives curvature, specular gives satin highlight
    float wingMask = smoothstep(0.1, 0.5, totalMask);
    float diffuse = max(dot(domeNormal, lightDir), 0.0);
    float shading = mix(1.0 - uSheenIntensity * 0.3, 1.0, diffuse); // subtle light/shadow
    color *= mix(1.0, shading, wingMask);

    float spec = pow(max(dot(domeNormal, halfVec), 0.0), 6.0);
    color += spec * uSheenIntensity * 0.5 * preFadeColor * wingMask;

    // --- Rim glow at wing silhouette edge ---
    if (uRimIntensity > 0.0) {
      // Sample mask at uRimWidth distance in 4 directions (UV space)
      // If any nearby sample is outside the wing, we're in the rim zone
      float w = uRimWidth;
      float nearby = min(
        min(maskSum(vUv + vec2(w, 0.0)), maskSum(vUv - vec2(w, 0.0))),
        min(maskSum(vUv + vec2(0.0, w)), maskSum(vUv - vec2(0.0, w)))
      );
      // Inside wing but near edge: totalMask > 0, nearby ~ 0
      float rimFactor = smoothstep(0.05, 0.3, totalMask) * (1.0 - smoothstep(0.0, 0.5, nearby));

      // 3D fresnel modulates rim: brighter where dome curves away from camera
      float fresnel = pow(1.0 - max(dot(viewDir, domeNormal), 0.0), 2.0);
      float dynamicRim = rimFactor * (fresnel * 1.5 + 0.3);

      vec3 rimColor = mix(preFadeColor, vec3(1.0), uRimWhiteMix);
      color += rimColor * dynamicRim * uRimIntensity;

      // Center transparency: peaks at body center, fades toward all edges
      float cx = 1.0 - abs(vUv.x - 0.5) * 2.0;
      float cy = 1.0 - abs(vUv.y - 0.5) * 2.0;
      float centerWeight = cx * cy * smoothstep(0.1, 0.5, totalMask);
      finalAlpha *= mix(1.0, 1.0 - uRimTransparency, centerWeight);
    }

    color = min(color, vec3(1.5));

    // Damage effect: desaturate + dim based on uDamageAmount
    if (uDamageAmount > 0.0) {
      float lum = dot(color, vec3(0.299, 0.587, 0.114));
      color = mix(color, vec3(lum), uDamageAmount * 0.8);  // desaturate up to 80%
      color *= 1.0 - uDamageAmount * 0.6;                  // dim to 40% at full damage
    }

    if (uPurityPass > 0.5) {
      gl_FragColor = vec4(vec3(uPurity), finalAlpha);
    } else {
      gl_FragColor = vec4(color * uBrightness, finalAlpha);
    }
  }
`;

// --- Post-processing: separable 9-tap Gaussian blur ---

export const blurVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`;

export const blurFragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D u_tex;
  uniform vec2 u_direction;

  void main() {
    vec4 sum = vec4(0.0);
    sum += texture2D(u_tex, vUv - 4.0 * u_direction) * 0.0162;
    sum += texture2D(u_tex, vUv - 3.0 * u_direction) * 0.0540;
    sum += texture2D(u_tex, vUv - 2.0 * u_direction) * 0.1218;
    sum += texture2D(u_tex, vUv - 1.0 * u_direction) * 0.1950;
    sum += texture2D(u_tex, vUv)                      * 0.2261;
    sum += texture2D(u_tex, vUv + 1.0 * u_direction) * 0.1950;
    sum += texture2D(u_tex, vUv + 2.0 * u_direction) * 0.1218;
    sum += texture2D(u_tex, vUv + 3.0 * u_direction) * 0.0540;
    sum += texture2D(u_tex, vUv + 4.0 * u_direction) * 0.0162;
    gl_FragColor = sum;
  }
`;

// --- Post-processing: composite glow onto screen (single texture) ---

export const compositeFragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D u_tex;
  uniform float u_intensity;
  uniform float u_chromaticSpread;

  void main() {
    vec2 toCenter = vUv - 0.5;
    float r = texture2D(u_tex, vUv + toCenter * u_chromaticSpread).r;
    float g = texture2D(u_tex, vUv).g;
    float b = texture2D(u_tex, vUv - toCenter * u_chromaticSpread).b;
    gl_FragColor = vec4(vec3(r, g, b) * u_intensity, 1.0);
  }
`;

// --- Post-processing: merged composite (glow + sharp in one pass) ---

export const mergedCompositeFragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D u_glowTex;
  uniform sampler2D u_sharpTex;
  uniform float u_glowIntensity;
  uniform float u_sharpIntensity;
  uniform float u_glowChromaticSpread;
  uniform float u_sharpChromaticSpread;
  uniform float u_sharpSaturation;

  void main() {
    vec2 toCenter = vUv - 0.5;

    // Glow: wide chromatic spread
    float gr = texture2D(u_glowTex, vUv + toCenter * u_glowChromaticSpread).r;
    float gg = texture2D(u_glowTex, vUv).g;
    float gb = texture2D(u_glowTex, vUv - toCenter * u_glowChromaticSpread).b;
    vec3 glow = vec3(gr, gg, gb) * u_glowIntensity;

    // Sharp: chromatic sampling
    float sr = texture2D(u_sharpTex, vUv + toCenter * u_sharpChromaticSpread).r;
    float sg = texture2D(u_sharpTex, vUv).g;
    float sb = texture2D(u_sharpTex, vUv - toCenter * u_sharpChromaticSpread).b;
    vec3 sharp = vec3(sr, sg, sb) * u_sharpIntensity;

    // Saturation boost on sharp layer
    float sharpLum = dot(sharp, vec3(0.299, 0.587, 0.114));
    sharp = mix(vec3(sharpLum), sharp, u_sharpSaturation);

    // Sequential screen blend: sharp over glow
    vec3 combined = sharp + glow * (1.0 - sharp);
    gl_FragColor = vec4(combined, 1.0);
  }
`;

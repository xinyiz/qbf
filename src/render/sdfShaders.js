// --- SDF + Particle Shaders ---
// Extracted from qbf-immersive/main.js

export const sdfVertexShader = /* glsl */ `
  void main() {
    gl_Position = vec4(position, 1.0);
  }
`;

/**
 * Build a dynamic SDF fragment shader for volumetric attractor rendering.
 * @param {number} numFields - Number of Thomas attractor fields
 * @param {number} sdfPts - Path points used for SDF rendering
 * @param {number} spaceFolds - Number of space folding iterations
 * @param {number} cameraZ - Camera depth offset in ray marcher
 */
export function buildSdfFragmentShader(numFields, sdfPts, spaceFolds, cameraZ) {
  const lines = [];
  lines.push('precision mediump float;');
  lines.push(`const int TOTAL_PTS = ${sdfPts};`);
  lines.push('uniform vec3 u_screen;');
  lines.push('uniform float u_ticks;');
  lines.push('uniform float u_coreRadius;');
  lines.push('uniform float u_noiseFreq;');
  lines.push('uniform float u_exposure;');

  for (let n = 0; n < numFields; n++) {
    lines.push(`uniform vec3 u_path${n}[${sdfPts}];`);
    lines.push(`uniform vec4 u_bounds${n};`);
    lines.push(`uniform vec4 u_chroma${n};`);
  }

  lines.push('');
  lines.push('float sdLine(vec3 p, vec3 a, vec3 b) {');
  lines.push('    vec3 pa = p - a, ba = b - a;');
  lines.push('    float h = clamp(dot(pa, ba) / clamp(dot(ba, ba), 0.0001, 1000.0), 0.0, 1.0);');
  lines.push('    return length(pa - ba * h);');
  lines.push('}');
  lines.push('');
  lines.push('void main() {');
  lines.push('    vec2 fc = gl_FragCoord.xy;');
  lines.push('    vec4 acc = vec4(0.0);');
  lines.push('    float depth = 0.0;');
  lines.push('    float step_val = 0.0;');
  lines.push('    float t_scaled = u_ticks * 0.3;');
  lines.push('    float glowMargin = u_coreRadius + 5.0;');
  lines.push('    vec3 ray_dir = normalize(vec3(fc * 2.0 - u_screen.xy, -u_screen.y * 2.0));');
  lines.push('');
  lines.push('    for (float k = 0.0; k < 140.0; k++) {');
  lines.push('        vec3 rawPos = depth * ray_dir;');
  lines.push(`        rawPos.z += ${cameraZ.toFixed(1)};`);
  lines.push('        vec3 pos = rawPos;');
  lines.push('');
  lines.push('        step_val = 1.0;');
  lines.push(`        for (int m = 0; m < ${spaceFolds}; m++) {`);
  lines.push('            vec3 shift = pos.yzx * step_val * u_noiseFreq;');
  lines.push('            shift += depth * 0.1 + t_scaled * 0.5;');
  lines.push('            pos += cos(shift + vec3(1.0, 2.0, 3.0)) / step_val;');
  lines.push('            step_val *= 1.4285714;');
  lines.push('        }');
  lines.push('');
  lines.push('        float d_min = 1000.0;');
  lines.push('        float depthFade = smoothstep(0.0, 2.0, depth);');
  lines.push('        float expFade = exp(-depth * 0.05);');

  for (let n = 0; n < numFields; n++) {
    lines.push('');
    lines.push('        {');
    lines.push('            float d = 1000.0;');
    lines.push(`            vec3 cd = rawPos - u_bounds${n}.xyz;`);
    lines.push('            float prox = 1.0 / (1.0 + dot(cd, cd) * 0.3);');
    // Branchless bounds gate: step() instead of if()
    lines.push(`            float inBounds = step(distance(rawPos, u_bounds${n}.xyz) - u_bounds${n}.w, glowMargin);`);
    lines.push(`            if (inBounds > 0.5) {`);
    lines.push(`                vec3 prev = u_path${n}[0];`);
    lines.push('                for (int i = 1; i < TOTAL_PTS; i++) {');
    lines.push(`                    vec3 next = u_path${n}[i];`);
    lines.push('                    d = min(d, sdLine(pos, prev, next));');
    lines.push('                    prev = next;');
    lines.push('                }');
    lines.push('            }');
    lines.push(`            vec3 color = cos(depth * 0.5 + pos * 0.2 + u_chroma${n}.xyz) * 0.45 + 0.55;`);
    lines.push(`            float scatter = 0.01 * u_chroma${n}.w / (d * d + 0.05);`);
    lines.push('            acc += vec4(color, 1.0) * scatter * prox * depthFade * expFade;');
    lines.push('            d_min = min(d_min, d);');
    lines.push('        }');
  }


  lines.push('');
  lines.push('        float core_diff = abs(u_coreRadius - d_min);');
  lines.push('        step_val = 0.06 + core_diff * 0.1;');
  lines.push('        depth += step_val;');
  lines.push('        if (acc.a > 8.0 || depth > 10.0) break;');
  lines.push('    }');
  lines.push('');
  lines.push('    vec3 tone = 1.0 - exp(-acc.rgb * u_exposure);');
  lines.push('    gl_FragColor = vec4(tone, 1.0);');
  lines.push('}');

  return lines.join('\n');
}

/**
 * Build field particle vertex shader with space folding.
 * @param {number} spaceFolds - Number of space folding iterations
 */
export function buildFieldParticleVertexShader(spaceFolds) {
  return /* glsl */ `
    attribute float aIndex;
    attribute float aPhase;
    varying float vAge;
    varying float vSparkle;
    uniform float u_pointSize;
    uniform float u_ticks;
    uniform float u_noiseFreq;
    uniform float u_head;
    uniform float u_pathLen;
    void main() {
      float age = mod(aIndex - u_head - 1.0 + u_pathLen, u_pathLen) / (u_pathLen - 1.0);
      vec3 pos = position;
      float t_scaled = u_ticks * 0.3;
      float depth = length(pos);
      float sv = 1.0;
      for (int m = 0; m < ${spaceFolds}; m++) {
        vec3 shift = pos.yzx * sv * u_noiseFreq;
        shift += depth * 0.1 + t_scaled * 0.5;
        pos += cos(shift + vec3(1.0, 2.0, 3.0)) / sv;
        sv *= 1.4285714;
      }
      float t1 = fract(sin(aPhase * 91.3458) * 43758.5453) * 6.2832;
      float t2 = fract(sin(aPhase * 67.7919) * 28461.3167) * 6.2832;
      float sparkle = pow(max(0.0, sin(u_ticks * (0.01 + fract(sin(aPhase * 43.1)) * 0.005) + t1) * sin(u_ticks * (0.05 + fract(sin(aPhase * 71.7)) * 0.02) + t2)), 20.0);
      vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
      gl_Position = projectionMatrix * mvPos;
      float sizeRand = (fract(sin(aPhase * 127.1) * 43758.5453) - 0.5) * 4.0;
      float trailTaper = 0.66 + 0.34 * age * 6.2832;
      gl_PointSize = (u_pointSize + sizeRand) * trailTaper * (1.0 + sparkle * 0.05) / -mvPos.z;
      vAge = age;
      vSparkle = sparkle;
    }
  `;
}

/**
 * Build field particle fragment shader.
 * @param {number} particleAlpha - Max opacity for trail points
 */
export function buildFieldParticleFragmentShader(particleAlpha) {
  return /* glsl */ `
    precision mediump float;
    varying float vAge;
    varying float vSparkle;
    uniform vec3 u_chromaShift;
    void main() {
      float d = length(gl_PointCoord - 0.5) * 2.0;
      if (d >= 1.0) discard;
      float glow = exp(-d * d * 0.1) * (1.0 - d * d);
      float trailPos = vAge * 6.2832;
      vec3 color = cos(trailPos * 2.0 + u_chromaShift) * 0.6 + 0.4;
      color = mix(color, vec3(1.0), vSparkle * 0.01);
      float a = glow * vAge * (${particleAlpha.toFixed(1)} + vSparkle * 0.1);
      gl_FragColor = vec4(color * a, a);
    }
  `;
}

/** Simple texture blit fragment shader for upscaling sdfRT to screen. */
export const sdfBlitFragmentShader = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D u_tex;
  void main() {
    gl_FragColor = texture2D(u_tex, vUv);
  }
`;

/** Passthrough vertex shader for fullscreen quads with UV. */
export const blitVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`;

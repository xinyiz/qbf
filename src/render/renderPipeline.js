import * as THREE from 'three';
import {
  SDF_RESOLUTION_SCALE, SDF_RENDER_INTERVAL,
  GLOW_RESOLUTION_SCALE, BLOOM_RESOLUTION_SCALE, GLOW_BLUR_RADIUS, CHROMATIC_SPREAD,
  SPARKLE_GLOW_BASE, SPARKLE_CHROMA_BASE,
  SHARP_BLUR_MIN, SHARP_BLUR_MAX, THREAD_BLUR_RADIUS,
  BUTTERFLY_WIDTH, BUTTERFLY_HEIGHT,
  RIM_INTENSITY, RIM_WIDTH, RIM_WHITE_MIX, CENTER_TRANSPARENCY, SHEEN_INTENSITY, REGION_A_BLOOM,
} from '../config.js';
import {
  sdfBlitFragmentShader, blitVertexShader,
} from './sdfShaders.js';
import {
  blurVertexShader, blurFragmentShader,
  mergedCompositeFragmentShader,
} from './shaders.js';

/**
 * Creates the multi-pass render pipeline.
 *
 * @param {THREE.WebGLRenderer} renderer
 * @param {object} scenes - { sdfScene, sdfCamera, butterflyScene, threadScene, perspCamera }
 * @param {THREE.WebGLRenderTarget} sdfRT - SDF render target (owned by orchestrator)
 * @param {object} sdfUniforms - SDF uniforms (for u_screen resize)
 * @param {number} numButterflies
 */
export function createRenderPipeline(renderer, scenes, sdfRT, sdfUniforms, numButterflies) {
  const { sdfScene, sdfCamera, butterflyScene, threadScene, bgScene, perspCamera } = scenes;

  const rtOpts = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };

  // --- Background composite render target + grading (reduced res) ---
  let bgW = Math.floor(window.innerWidth * BLOOM_RESOLUTION_SCALE);
  let bgH = Math.floor(window.innerHeight * BLOOM_RESOLUTION_SCALE);
  const bgCompositeRT = new THREE.WebGLRenderTarget(bgW, bgH, rtOpts);
  const bgBlurRT1 = new THREE.WebGLRenderTarget(bgW, bgH, rtOpts);
  const bgBlurRT2 = new THREE.WebGLRenderTarget(bgW, bgH, rtOpts);
  const BG_BLUR_RADIUS = 0.5;
  const BG_DESATURATION = 0.02;
  const BG_DIM = 0.9;

  const BG_CHROMATIC_SPREAD = 0.006;

  const bgGradeMat = new THREE.ShaderMaterial({
    vertexShader: blurVertexShader,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform sampler2D u_tex;
      uniform float u_desaturation;
      uniform float u_dim;
      uniform float u_chromaticSpread;

      void main() {
        vec2 toCenter = vUv - 0.5;

        // Chromatic aberration: split R/G/B channels radially
        float r = texture2D(u_tex, vUv + toCenter * u_chromaticSpread).r;
        float g = texture2D(u_tex, vUv).g;
        float b = texture2D(u_tex, vUv - toCenter * u_chromaticSpread).b;
        vec3 col = vec3(r, g, b);

        float lum = dot(col, vec3(0.299, 0.587, 0.114));
        vec3 graded = mix(col, vec3(lum), u_desaturation);
        graded *= u_dim;

        gl_FragColor = vec4(graded, 1.0);
      }
    `,
    uniforms: {
      u_tex: { value: null },
      u_desaturation: { value: BG_DESATURATION },
      u_dim: { value: BG_DIM },
      u_chromaticSpread: { value: BG_CHROMATIC_SPREAD },
    },
    depthWrite: false,
    depthTest: false,
    transparent: true,
    blending: THREE.AdditiveBlending,
  });
  const bgGradeScene = new THREE.Scene();
  bgGradeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bgGradeMat));

  // --- Render targets ---
  let glowW = Math.floor(window.innerWidth * GLOW_RESOLUTION_SCALE);
  let glowH = Math.floor(window.innerHeight * GLOW_RESOLUTION_SCALE);
  const bflyRT = new THREE.WebGLRenderTarget(glowW, glowH, rtOpts);
  const blurRT1 = new THREE.WebGLRenderTarget(glowW, glowH, rtOpts);
  const blurRT2 = new THREE.WebGLRenderTarget(glowW, glowH, rtOpts);

  let sharpW = window.innerWidth;
  let sharpH = window.innerHeight;
  const sharpRT = new THREE.WebGLRenderTarget(sharpW, sharpH, rtOpts);
  const sharpPerBfly = [];
  const sharpBlurPerBfly = [];
  for (let i = 0; i < numButterflies; i++) {
    sharpPerBfly.push(new THREE.WebGLRenderTarget(sharpW, sharpH, rtOpts));
    sharpBlurPerBfly.push(new THREE.WebGLRenderTarget(sharpW, sharpH, rtOpts));
  }


  let threadW = window.innerWidth;
  let threadH = window.innerHeight;
  let threadBloomW = Math.floor(window.innerWidth * BLOOM_RESOLUTION_SCALE);
  let threadBloomH = Math.floor(window.innerHeight * BLOOM_RESOLUTION_SCALE);
  const threadRT = new THREE.WebGLRenderTarget(threadW, threadH, rtOpts);
  const threadBlurRT1 = new THREE.WebGLRenderTarget(threadBloomW, threadBloomH, rtOpts);
  const threadBlurRT2 = new THREE.WebGLRenderTarget(threadBloomW, threadBloomH, rtOpts);

  // Reusable vector for scissor projection
  const _v = new THREE.Vector3();

  // --- Post-processing scenes & materials ---
  const blurScene = new THREE.Scene();
  const blurCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const blurMat = new THREE.ShaderMaterial({
    vertexShader: blurVertexShader,
    fragmentShader: blurFragmentShader,
    uniforms: {
      u_tex: { value: null },
      u_direction: { value: new THREE.Vector2() },
    },
    depthWrite: false,
    depthTest: false,
  });
  const blurQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blurMat);
  blurScene.add(blurQuad);

  // SDF blit
  const blitMat = new THREE.ShaderMaterial({
    vertexShader: blitVertexShader,
    fragmentShader: sdfBlitFragmentShader,
    uniforms: { u_tex: { value: sdfRT.texture } },
    depthWrite: false,
    depthTest: false,
  });
  const blitScene = new THREE.Scene();
  blitScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blitMat));

  // Merge blit — additive for combining per-butterfly sharp RTs
  const mergeMat = new THREE.ShaderMaterial({
    vertexShader: blitVertexShader,
    fragmentShader: sdfBlitFragmentShader,
    uniforms: { u_tex: { value: null } },
    depthWrite: false,
    depthTest: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
  });
  const mergeScene = new THREE.Scene();
  mergeScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mergeMat));

  // Merged composite (glow + sharp, screen blend)
  const compMat = new THREE.ShaderMaterial({
    vertexShader: blurVertexShader,
    fragmentShader: mergedCompositeFragmentShader,
    uniforms: {
      u_glowTex: { value: null },
      u_sharpTex: { value: null },
      u_glowIntensity: { value: SPARKLE_GLOW_BASE },
      u_sharpIntensity: { value: 2.8 },
      u_glowChromaticSpread: { value: CHROMATIC_SPREAD },
      u_sharpChromaticSpread: { value: SPARKLE_CHROMA_BASE },
      u_sharpSaturation: { value: 1.4 },
    },
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcColorFactor,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
  const compScene = new THREE.Scene();
  compScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), compMat));

  // Thread bloom blit
  const threadBlitMat = new THREE.ShaderMaterial({
    vertexShader: blurVertexShader,
    fragmentShader: /* glsl */ `
      precision mediump float;
      varying vec2 vUv;
      uniform sampler2D u_tex;
      uniform sampler2D u_blurTex;
      void main() {
        vec3 sharp = texture2D(u_tex, vUv).rgb;
        vec3 bloom = texture2D(u_blurTex, vUv).rgb;
        gl_FragColor = vec4(sharp + bloom, 1.0);
      }
    `,
    uniforms: {
      u_tex: { value: null },
      u_blurTex: { value: null },
    },
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
    transparent: true,
  });
  const threadBlitScene = new THREE.Scene();
  threadBlitScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), threadBlitMat));

  // --- 9-pass render sequence ---
  function renderFrame({ frameCount, colorPurity, bflyMeshes }) {
    // PASS 1: SDF volumetric background -> sdfRT (half-res, every Nth frame)
    if (frameCount % SDF_RENDER_INTERVAL === 0) {
      renderer.setRenderTarget(sdfRT);
      renderer.setClearColor(0x06061a, 1);
      renderer.clear();
      renderer.render(sdfScene, sdfCamera);
    }

    // PASS 2: Blit sdfRT -> screen (aurora, ungraded)
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x06061a, 1);
    renderer.clear();
    renderer.render(blitScene, blurCamera);
    renderer.autoClear = false;

    // PASS 2a: Bg butterflies + threads -> bgCompositeRT (for grading)
    if (bgScene) {
      renderer.setRenderTarget(bgCompositeRT);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(bgScene, perspCamera);
    }

    // PASS 2b/2c: Gaussian blur bgCompositeRT
    blurMat.uniforms.u_tex.value = bgCompositeRT.texture;
    blurMat.uniforms.u_direction.value.set(BG_BLUR_RADIUS / bgW, 0);
    renderer.setRenderTarget(bgBlurRT1);
    renderer.clear();
    renderer.render(blurScene, blurCamera);

    blurMat.uniforms.u_tex.value = bgBlurRT1.texture;
    blurMat.uniforms.u_direction.value.set(0, BG_BLUR_RADIUS / bgH);
    renderer.setRenderTarget(bgBlurRT2);
    renderer.clear();
    renderer.render(blurScene, blurCamera);

    // PASS 2d: Color grade blurred bg -> screen (composited over aurora)
    renderer.setRenderTarget(null);
    bgGradeMat.uniforms.u_tex.value = bgBlurRT2.texture;
    renderer.render(bgGradeScene, blurCamera);

    // PASS 3: Threads -> threadRT
    renderer.setRenderTarget(threadRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(threadScene, perspCamera);

    // PASS 3b/3c: Gaussian blur threadRT (reduced-res bloom)
    blurMat.uniforms.u_tex.value = threadRT.texture;
    blurMat.uniforms.u_direction.value.set(THREAD_BLUR_RADIUS / threadBloomW, 0);
    renderer.setRenderTarget(threadBlurRT1);
    renderer.clear();
    renderer.render(blurScene, blurCamera);

    blurMat.uniforms.u_tex.value = threadBlurRT1.texture;
    blurMat.uniforms.u_direction.value.set(0, THREAD_BLUR_RADIUS / threadBloomH);
    renderer.setRenderTarget(threadBlurRT2);
    renderer.clear();
    renderer.render(blurScene, blurCamera);

    // PASS 3d: Composite bloomed threads -> screen (additive)
    renderer.setRenderTarget(null);
    threadBlitMat.uniforms.u_tex.value = threadRT.texture;
    threadBlitMat.uniforms.u_blurTex.value = threadBlurRT2.texture;
    renderer.render(threadBlitScene, blurCamera);

    // PASS 4: Texture butterflies -> bflyRT (glow source)
    for (let i = 0; i < numButterflies; i++) {
      const imp = Math.max(0, Math.min(1, 2 * (1 - colorPurity[i])));
      bflyMeshes[i].mesh.material.uniforms.uBrightness.value = 1.0 + imp * 0.24;
      bflyMeshes[i].mesh.material.uniforms.uRegionAGlow.value = REGION_A_BLOOM;
      bflyMeshes[i].mesh.material.uniforms.uRimIntensity.value = 0.0;
      bflyMeshes[i].mesh.material.uniforms.uSheenIntensity.value = SHEEN_INTENSITY;
      bflyMeshes[i].mesh.material.uniforms.uPurity.value = colorPurity[i];
    }
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(bflyRT);
    renderer.clear();
    renderer.render(butterflyScene, perspCamera);

    // PASS 5a/5b: Gaussian blur bflyRT
    blurMat.uniforms.u_tex.value = bflyRT.texture;
    blurMat.uniforms.u_direction.value.set(GLOW_BLUR_RADIUS / glowW, 0);
    renderer.setRenderTarget(blurRT1);
    renderer.clear();
    renderer.render(blurScene, blurCamera);

    blurMat.uniforms.u_tex.value = blurRT1.texture;
    blurMat.uniforms.u_direction.value.set(0, GLOW_BLUR_RADIUS / glowH);
    renderer.setRenderTarget(blurRT2);
    renderer.clear();
    renderer.render(blurScene, blurCamera);

    // PASS 6+7: Per-butterfly sharp render + purity-driven blur (scissored)
    // Clear per-butterfly sharp RTs at full resolution (merge reads entire texture)
    for (let i = 0; i < numButterflies; i++) {
      renderer.setRenderTarget(sharpPerBfly[i]);
      renderer.clear();
    }
    // Save visibility state before per-butterfly isolation renders
    const savedVisible = [];
    for (let i = 0; i < numButterflies; i++) {
      savedVisible[i] = bflyMeshes[i].mesh.visible;
    }

    renderer.setScissorTest(true);
    for (let i = 0; i < numButterflies; i++) {
      // Skip butterflies that are hidden (e.g. storyboard not yet revealed)
      if (!savedVisible[i]) continue;

      const imp = Math.max(0, Math.min(1, 2 * (1 - colorPurity[i])));
      bflyMeshes[i].mesh.material.uniforms.uBrightness.value = 0.36 * (1.0 - 0.15 * imp);
      bflyMeshes[i].mesh.material.uniforms.uRegionAGlow.value = 0.0;
      bflyMeshes[i].mesh.material.uniforms.uRimIntensity.value = RIM_INTENSITY;
      bflyMeshes[i].mesh.material.uniforms.uRimWidth.value = RIM_WIDTH;
      bflyMeshes[i].mesh.material.uniforms.uRimTransparency.value = CENTER_TRANSPARENCY;
      bflyMeshes[i].mesh.material.uniforms.uRimWhiteMix.value = RIM_WHITE_MIX;
      bflyMeshes[i].mesh.material.uniforms.uSheenIntensity.value = SHEEN_INTENSITY;

      for (let j = 0; j < numButterflies; j++) {
        bflyMeshes[j].mesh.visible = (j === i);
      }

      // Compute scissor rect from butterfly screen-space bounding box
      const radius = SHARP_BLUR_MIN + imp * (SHARP_BLUR_MAX - SHARP_BLUR_MIN);
      const blurPad = radius * 4; // 9-tap kernel spans ±4 * radius pixels
      const pos = bflyMeshes[i].mesh.position;
      _v.set(pos.x, pos.y, pos.z);
      _v.project(perspCamera);
      const cx = (_v.x * 0.5 + 0.5) * sharpW;
      const cy = (_v.y * 0.5 + 0.5) * sharpH;
      // Butterfly half-size in pixels (approximate via FOV)
      const dist = Math.abs(perspCamera.position.z - pos.z);
      const worldPerPixel = 2 * dist * Math.tan(perspCamera.fov * Math.PI / 360) / sharpH;
      const halfW = (BUTTERFLY_WIDTH * 0.5) / worldPerPixel + blurPad;
      const halfH = (BUTTERFLY_HEIGHT * 0.5) / worldPerPixel + blurPad;
      const sx = Math.max(0, Math.floor(cx - halfW));
      const sy = Math.max(0, Math.floor(cy - halfH));
      const sw = Math.max(1, Math.min(sharpW, Math.ceil(cx + halfW)) - sx);
      const sh = Math.max(1, Math.min(sharpH, Math.ceil(cy + halfH)) - sy);
      renderer.setScissor(sx, sy, sw, sh);

      renderer.setRenderTarget(sharpPerBfly[i]);
      renderer.clear();
      renderer.render(butterflyScene, perspCamera);

      blurMat.uniforms.u_tex.value = sharpPerBfly[i].texture;
      blurMat.uniforms.u_direction.value.set(radius / sharpW, 0);
      renderer.setRenderTarget(sharpBlurPerBfly[i]);
      renderer.clear();
      renderer.render(blurScene, blurCamera);

      blurMat.uniforms.u_tex.value = sharpBlurPerBfly[i].texture;
      blurMat.uniforms.u_direction.value.set(0, radius / sharpH);
      renderer.setRenderTarget(sharpPerBfly[i]);
      renderer.clear();
      renderer.render(blurScene, blurCamera);
    }
    renderer.setScissorTest(false);

    // Restore visibility to saved state (respects storyboard hidden butterflies)
    for (let i = 0; i < numButterflies; i++) {
      bflyMeshes[i].mesh.visible = savedVisible[i];
    }

    // Merge per-butterfly sharp RTs
    renderer.setRenderTarget(sharpRT);
    renderer.clear();
    for (let i = 0; i < numButterflies; i++) {
      mergeMat.uniforms.u_tex.value = sharpPerBfly[i].texture;
      renderer.render(mergeScene, blurCamera);
    }


    // PASS 9: Merged composite (glow + sharp) -> screen
    renderer.setRenderTarget(null);
    compMat.uniforms.u_glowTex.value = blurRT2.texture;
    compMat.uniforms.u_sharpTex.value = sharpRT.texture;
    renderer.render(compScene, blurCamera);

    // Reset for next frame
    renderer.autoClear = true;
  }

  // --- Resize handler ---
  function handleResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;

    perspCamera.aspect = w / h;
    perspCamera.updateProjectionMatrix();
    renderer.setSize(w, h);

    // Background composite render targets (reduced res)
    bgW = Math.floor(w * BLOOM_RESOLUTION_SCALE);
    bgH = Math.floor(h * BLOOM_RESOLUTION_SCALE);
    bgCompositeRT.setSize(bgW, bgH);
    bgBlurRT1.setSize(bgW, bgH);
    bgBlurRT2.setSize(bgW, bgH);

    // SDF render target
    const newSdfW = Math.floor(w * SDF_RESOLUTION_SCALE);
    const newSdfH = Math.floor(h * SDF_RESOLUTION_SCALE);
    sdfRT.setSize(newSdfW, newSdfH);
    sdfUniforms.u_screen.value.set(newSdfW, newSdfH, 1.0);

    // Glow render targets
    glowW = Math.floor(w * GLOW_RESOLUTION_SCALE);
    glowH = Math.floor(h * GLOW_RESOLUTION_SCALE);
    bflyRT.setSize(glowW, glowH);
    blurRT1.setSize(glowW, glowH);
    blurRT2.setSize(glowW, glowH);

    // Sharp render targets
    sharpW = w;
    sharpH = h;
    sharpRT.setSize(sharpW, sharpH);
    for (let i = 0; i < numButterflies; i++) {
      sharpPerBfly[i].setSize(sharpW, sharpH);
      sharpBlurPerBfly[i].setSize(sharpW, sharpH);
    }

    // Thread targets (core full res, bloom reduced)
    threadW = w;
    threadH = h;
    threadBloomW = Math.floor(w * BLOOM_RESOLUTION_SCALE);
    threadBloomH = Math.floor(h * BLOOM_RESOLUTION_SCALE);
    threadRT.setSize(threadW, threadH);
    threadBlurRT1.setSize(threadBloomW, threadBloomH);
    threadBlurRT2.setSize(threadBloomW, threadBloomH);
  }

  function dispose() {
    // Render targets
    bgCompositeRT.dispose();
    bgBlurRT1.dispose();
    bgBlurRT2.dispose();
    bflyRT.dispose();
    blurRT1.dispose();
    blurRT2.dispose();
    sharpRT.dispose();
    threadRT.dispose();
    threadBlurRT1.dispose();
    threadBlurRT2.dispose();
    sharpPerBfly.forEach(rt => rt.dispose());
    sharpBlurPerBfly.forEach(rt => rt.dispose());

    // Materials
    bgGradeMat.dispose();
    blurMat.dispose();
    blitMat.dispose();
    mergeMat.dispose();
    compMat.dispose();
    threadBlitMat.dispose();

    // Geometries (one shared PlaneGeometry(2,2) per scene)
    blurQuad.geometry.dispose();
    bgGradeScene.children[0].geometry.dispose();
    blitScene.children[0].geometry.dispose();
    mergeScene.children[0].geometry.dispose();
    compScene.children[0].geometry.dispose();
    threadBlitScene.children[0].geometry.dispose();
  }

  return {
    compMat,
    bgGradeMat,
    blurCamera,
    renderFrame,
    handleResize,
    dispose,
  };
}

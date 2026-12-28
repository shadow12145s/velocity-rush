import * as THREE from '/vendor/three.module.js';

/**
 * VELOCITY RUSH — Real-time Graphics Pipeline
 *
 * Implements four GPU-friendly, zero-dependency visual systems scaled per
 * graphics preset (`low` | `medium` | `high` | `ultra`):
 *  1. Procedural HDRI Lighting (equirectangular sky/studio -> PMREM envMap)
 *  2. Real Planar Reflection (mirrored virtual camera -> WebGLRenderTarget)
 *  3. Volumetric Fog (FogExp2 + soft drifting light-shaft / ground-mist shader)
 *  4. Filmic Color Grading (ACES, split-toning, vignette, halation, nitro CA)
 */

const QUALITY_REFLECT_SIZE = {
  low: 0,
  medium: 256,
  high: 512,
  ultra: 1024,
};

const ENVIRONMENT_GRADES = {
  neon_city:       { shadowTint: [0.02, 0.05, 0.12], highlightTint: [1.05, 0.98, 1.06], exposure: 1.08, contrast: 1.09, saturation: 1.16, vignette: 0.34, bloom: 0.24 },
  tech_highway:    { shadowTint: [0.02, 0.06, 0.11], highlightTint: [0.96, 1.03, 1.08], exposure: 1.06, contrast: 1.06, saturation: 1.12, vignette: 0.28, bloom: 0.20 },
  digital_circuit: { shadowTint: [0.01, 0.03, 0.12], highlightTint: [0.94, 1.02, 1.10], exposure: 1.10, contrast: 1.12, saturation: 1.20, vignette: 0.36, bloom: 0.28 },
  mountain_tech:   { shadowTint: [0.03, 0.05, 0.09], highlightTint: [1.06, 1.02, 0.96], exposure: 1.04, contrast: 1.05, saturation: 1.08, vignette: 0.24, bloom: 0.15 },
  industrial_cyber:{ shadowTint: [0.04, 0.03, 0.07], highlightTint: [1.09, 0.99, 0.90], exposure: 1.05, contrast: 1.10, saturation: 1.14, vignette: 0.36, bloom: 0.22 },
};

function hasDOM() {
  return typeof document !== 'undefined' && typeof document.createElement === 'function';
}

function hexCss(value, fallback = '#00e5ff') {
  try {
    return '#' + new THREE.Color(value).getHexString();
  } catch {
    return fallback;
  }
}

/* ---------------- 1. Procedural HDRI Lighting ---------------- */

/**
 * Generate a procedural equirectangular studio/sky HDRI environment map and
 * prefilter it with PMREMGenerator so MeshPhysicalMaterial clearcoat, chrome
 * and wet asphalt reflect realistic skies, neon softboxes and horizon glow.
 */
export function buildProceduralHDRI(renderer, env, mode = 'world') {
  if (!renderer || !hasDOM() || typeof THREE.PMREMGenerator !== 'function') return null;
  try {
    const pal = (env && env.palette) || {
      skyTop: 0x040814, skyHorizon: 0x102040, sun: 0x7fd4ff,
      neonPrimary: 0x00e5ff, neonSecondary: 0xff2bd6, hemiGround: 0x090e1c,
    };
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // Base sky-to-ground gradient
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0.0, hexCss(pal.skyTop, '#040814'));
    grad.addColorStop(0.42, hexCss(pal.skyHorizon, '#102040'));
    grad.addColorStop(0.50, mode === 'showroom' ? '#1e354d' : hexCss(pal.sun, '#7fd4ff'));
    grad.addColorStop(0.56, hexCss(pal.hemiGround, '#0a101d'));
    grad.addColorStop(1.0, '#04060b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Bright horizon rim band (gives cars clean automotive beltline reflections)
    const band = ctx.createLinearGradient(0, 114, 0, 140);
    band.addColorStop(0, 'rgba(255,255,255,0)');
    band.addColorStop(0.5, mode === 'showroom' ? 'rgba(200,245,255,0.58)' : 'rgba(190,235,255,0.42)');
    band.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = band;
    ctx.fillRect(0, 114, canvas.width, 26);

    // Overhead softbox strips (showroom/streetlamp specular streaks)
    const addSoftbox = (x, y, w, h, color, alpha) => {
      const g = ctx.createRadialGradient(x, y, 2, x, y, Math.max(w, h));
      const c = new THREE.Color(color);
      const rgb = `${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)}`;
      g.addColorStop(0, `rgba(${rgb},${alpha})`);
      g.addColorStop(0.45, `rgba(${rgb},${alpha * 0.45})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - w, y - h, w * 2, h * 2);
    };

    if (mode === 'showroom') {
      addSoftbox(140, 46, 130, 32, 0xe8fbff, 0.95);
      addSoftbox(370, 52, 120, 28, 0xfff0dd, 0.80);
      addSoftbox(95, 112, 95, 40, pal.neonPrimary, 0.85);
      addSoftbox(420, 116, 95, 38, pal.neonSecondary, 0.78);
      addSoftbox(256, 26, 180, 22, 0xffffff, 0.65);
    } else {
      addSoftbox(128, 92, 68, 68, pal.sun, 0.92); // Sun/moon disc
      addSoftbox(64, 122, 76, 26, pal.neonPrimary, 0.72);
      addSoftbox(360, 118, 90, 28, pal.neonSecondary, 0.65);
      addSoftbox(256, 54, 160, 22, 0xc8ebff, 0.35);
      addSoftbox(445, 126, 58, 20, pal.neonPrimary, 0.55);
    }

    // Crisp city/gantry silhouette specular ticks along the horizon
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    for (let i = 0; i < 24; i++) {
      const rx = (i * 22 + (i % 3) * 5) % canvas.width;
      const rw = 2 + (i % 4) * 2;
      const rh = 3 + (i % 5) * 3;
      ctx.fillRect(rx, 126 - rh, rw, rh);
    }

    const eqTex = new THREE.CanvasTexture(canvas);
    eqTex.mapping = THREE.EquirectangularReflectionMapping;
    eqTex.colorSpace = THREE.SRGBColorSpace;
    eqTex.needsUpdate = true;

    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const rt = pmrem.fromEquirectangular(eqTex);

    eqTex.dispose();
    pmrem.dispose();

    return {
      texture: rt.texture,
      dispose() {
        try { rt.dispose(); } catch { /* ignore */ }
      },
    };
  } catch (e) {
    console.warn('[graphics] HDRI generation skipped:', e && e.message);
    return null;
  }
}

/* ---------------- 2. Real Planar Reflection ---------------- */

/**
 * Lightweight real planar reflector across plane y = planeY.
 * Renders the scene from a mirrored virtual camera into a scaled
 * WebGLRenderTarget and samples it with Schlick Fresnel + subtle ripple noise.
 */
export class PlanarReflector {
  constructor({ quality = 'high', planeY = 0, wetness = 0.6, width = 140, depth = 140 } = {}) {
    this.quality = quality;
    this.planeY = planeY;
    this.wetness = wetness;
    this.size = QUALITY_REFLECT_SIZE[quality] || 0;
    this.rt = null;
    this.mesh = null;
    this.material = null;
    this.virtualCamera = null;
    this._target = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._frame = 0;
    this._enabled = this.size > 0 && wetness > 0.08;
    if (this._enabled) this._init(width, depth);
  }

  _init(width, depth) {
    this.rt = new THREE.WebGLRenderTarget(this.size, this.size, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.virtualCamera = new THREE.PerspectiveCamera();
    const geo = new THREE.PlaneGeometry(width, depth, 1, 1);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        tReflect: { value: this.rt.texture },
        uTime: { value: 0 },
        uStrength: { value: Math.min(0.55, 0.14 + this.wetness * 0.42) },
        uRipple: { value: this.wetness > 0.35 ? 0.0045 : 0.001 },
        uTint: { value: new THREE.Color(0x88d4ff) },
      },
      vertexShader: /* glsl */`
        varying vec4 vClipPos;
        varying vec3 vWorldPos;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorldPos = world.xyz;
          vClipPos = projectionMatrix * viewMatrix * world;
          gl_Position = vClipPos;
        }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D tReflect;
        uniform float uTime;
        uniform float uStrength;
        uniform float uRipple;
        uniform vec3 uTint;
        varying vec4 vClipPos;
        varying vec3 vWorldPos;

        void main() {
          // Project current fragment into NDC -> flipped mirror UV
          vec2 ndc = (vClipPos.xy / max(0.0001, vClipPos.w)) * 0.5 + 0.5;
          vec2 uv = vec2(ndc.x, 1.0 - ndc.y);

          // Subtle rain-ripple distortion along world coordinates
          float r1 = sin(vWorldPos.x * 0.9 + uTime * 3.1) * cos(vWorldPos.z * 0.85 - uTime * 2.4);
          float r2 = sin((vWorldPos.x + vWorldPos.z) * 1.4 - uTime * 4.2);
          uv += vec2(r1, r2) * uRipple;
          uv = clamp(uv, 0.002, 0.998);

          vec3 refl = texture2D(tReflect, uv).rgb;

          // Schlick Fresnel so reflection is strongest at grazing cinematic angles
          vec3 V = normalize(cameraPosition - vWorldPos);
          float ndv = clamp(abs(V.y), 0.0, 1.0);
          float fresnel = pow(1.0 - ndv, 3.0) * 0.85 + 0.15;

          // Soft circular edge fade so the reflector never shows hard borders
          float distCam = length(vWorldPos.xz - cameraPosition.xz);
          float edgeFade = 1.0 - smoothstep(26.0, 68.0, distCam);

          float alpha = clamp(uStrength * fresnel * edgeFade, 0.0, 0.62);
          gl_FragColor = vec4(refl * mix(vec3(1.0), uTint, 0.18), alpha);
        }
      `,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = this.planeY;
    this.mesh.renderOrder = 2;
    this.mesh.name = 'planarReflector';
  }

  isActive() {
    return !!(this._enabled && this.rt && this.mesh);
  }

  setQuality(quality, wetness = this.wetness) {
    if (quality === this.quality && Math.abs(wetness - this.wetness) < 0.02) return;
    const parent = this.mesh ? this.mesh.parent : null;
    this.dispose();
    this.quality = quality;
    this.wetness = wetness;
    this.size = QUALITY_REFLECT_SIZE[quality] || 0;
    this._enabled = this.size > 0 && wetness > 0.08;
    if (this._enabled) {
      this._init(140, 140);
      if (parent && this.mesh) parent.add(this.mesh);
    }
  }

  setTint(hex) {
    if (this.material && this.material.uniforms.uTint) {
      this.material.uniforms.uTint.value.setHex(hex);
    }
  }

  /**
   * Render mirrored scene reflection into internal render target.
   * Call right before the main render pass.
   */
  update(renderer, scene, camera, dt = 0.016, followPos = null) {
    if (!this.isActive() || !renderer || !scene || !camera || typeof renderer.setRenderTarget !== 'function') return;
    const gl = renderer.getContext && renderer.getContext();
    if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) return;

    if (followPos && this.mesh) {
      this.mesh.position.x = followPos.x;
      this.mesh.position.z = followPos.z;
    }
    this.material.uniforms.uTime.value += dt;
    // Update mirror pass every 2nd frame on medium quality to save mobile GPU bandwidth.
    this._frame = (this._frame + 1) % 2;
    if (this.quality === 'medium' && this._frame === 1) return;

    // Reflect camera across horizontal plane y = planeY
    const vcam = this.virtualCamera;
    vcam.fov = camera.fov;
    vcam.aspect = camera.aspect;
    vcam.near = camera.near;
    vcam.far = camera.far;
    vcam.position.copy(camera.position);
    vcam.position.y = 2 * this.planeY - camera.position.y;

    this._target.set(0, 0, -1).applyQuaternion(camera.quaternion).add(camera.position);
    this._target.y = 2 * this.planeY - this._target.y;

    this._up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this._up.y = -this._up.y;
    vcam.up.copy(this._up).normalize();
    vcam.lookAt(this._target);
    vcam.updateProjectionMatrix();
    vcam.updateMatrixWorld();

    // Hide reflector itself (avoid self-feedback) & render mirrored world
    const prevVis = this.mesh.visible;
    const prevTarget = renderer.getRenderTarget();
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    this.mesh.visible = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, vcam);
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    this.mesh.visible = prevVis;
  }

  dispose() {
    if (this.mesh && this.mesh.parent) this.mesh.parent.remove(this.mesh);
    if (this.mesh && this.mesh.geometry) this.mesh.geometry.dispose();
    if (this.material) this.material.dispose();
    if (this.rt) this.rt.dispose();
    this.mesh = null;
    this.material = null;
    this.rt = null;
    this.virtualCamera = null;
    this._enabled = false;
  }
}

/* ---------------- 3. Volumetric Fog & Light Shafts ---------------- */

export class VolumetricFogSystem {
  constructor(scene, env, quality = 'high') {
    this.scene = scene;
    this.quality = quality;
    this.group = new THREE.Group();
    this.group.name = 'volumetricFog';
    this.materials = [];
    this.geometries = [];
    this._t = 0;
    this._init(env);
  }

  _init(env) {
    if (!this.scene || this.quality === 'low') return;
    const pal = (env && env.palette) || { neonPrimary: 0x00e5ff, neonSecondary: 0xff2bd6, sun: 0x7fd4ff };
    const layerCount = this.quality === 'ultra' ? 4 : (this.quality === 'high' ? 3 : 2);

    // Drifting low-lying ground mist planes
    const mistGeo = new THREE.PlaneGeometry(190, 190);
    this.geometries.push(mistGeo);
    for (let i = 0; i < layerCount; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uColor: { value: new THREE.Color(i % 2 === 0 ? pal.neonPrimary : pal.neonSecondary) },
          uOpacity: { value: 0.055 - i * 0.008 },
          uSeed: { value: i * 1.7 + 0.4 },
        },
        vertexShader: /* glsl */`
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */`
          uniform float uTime;
          uniform vec3 uColor;
          uniform float uOpacity;
          uniform float uSeed;
          varying vec2 vUv;

          float hash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }
          float noise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
              mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }
          void main() {
            vec2 uv = vUv * 2.0 - 1.0;
            float radial = 1.0 - smoothstep(0.25, 0.98, length(uv));
            float n = noise(vUv * 4.5 + vec2(uTime * 0.045 + uSeed, -uTime * 0.032)) * 0.65
                    + noise(vUv * 9.0 - vec2(uTime * 0.06, uTime * 0.04 + uSeed)) * 0.35;
            float a = radial * n * uOpacity;
            gl_FragColor = vec4(uColor, a);
          }
        `,
      });
      this.materials.push(mat);
      const plane = new THREE.Mesh(mistGeo, mat);
      plane.rotation.x = -Math.PI / 2;
      plane.position.y = 0.6 + i * 2.8;
      this.group.add(plane);
    }

    // Overhead volumetric light shafts (soft diagonal god-rays)
    const shaftCount = this.quality === 'ultra' ? 6 : 4;
    const shaftGeo = new THREE.ConeGeometry(8, 52, 10, 1, true);
    this.geometries.push(shaftGeo);
    for (let i = 0; i < shaftCount; i++) {
      const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color(i % 2 === 0 ? pal.sun : pal.neonPrimary) },
          uOpacity: { value: 0.055 },
        },
        vertexShader: /* glsl */`
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */`
          uniform vec3 uColor;
          uniform float uOpacity;
          varying vec2 vUv;
          void main() {
            float verticalFade = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.6, 1.0, vUv.y));
            float edge = sin(vUv.x * 3.14159265);
            gl_FragColor = vec4(uColor, verticalFade * edge * uOpacity);
          }
        `,
      });
      this.materials.push(mat);
      const shaft = new THREE.Mesh(shaftGeo, mat);
      const ang = (i / shaftCount) * Math.PI * 2;
      const dist = 28 + (i % 2) * 18;
      shaft.position.set(Math.cos(ang) * dist, 24, Math.sin(ang) * dist);
      shaft.rotation.z = Math.sin(ang) * 0.22;
      shaft.rotation.x = Math.cos(ang) * 0.14;
      this.group.add(shaft);
    }

    this.scene.add(this.group);
  }

  setEnvironment(env) {
    if (!env || !env.palette) return;
    const pal = env.palette;
    this.materials.forEach((mat, i) => {
      if (mat.uniforms.uColor) {
        mat.uniforms.uColor.value.setHex(i % 2 === 0 ? pal.neonPrimary : pal.neonSecondary);
      }
    });
  }

  update(dt, followPos) {
    this._t += dt;
    if (followPos && this.group) {
      this.group.position.x = followPos.x;
      this.group.position.z = followPos.z;
    }
    for (const mat of this.materials) {
      if (mat.uniforms.uTime) mat.uniforms.uTime.value = this._t;
    }
  }

  dispose() {
    if (this.group && this.group.parent) this.group.parent.remove(this.group);
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries = [];
    this.materials = [];
  }
}

/* ---------------- 4. Filmic Color Grading Pass ---------------- */

/**
 * Single-pass GLSL post-processing pipeline (zero addon imports):
 *  - Soft highlight halation / bloom tap kernel
 *  - ACES Filmic tone mapping
 *  - Environment-tuned lift/split-toning, contrast & saturation
 *  - Subtle filmic vignette & micro-grain anti-banding
 *  - Dynamic nitro chromatic aberration
 */
export class ColorGradingPipeline {
  constructor(renderer, quality = 'high', envId = 'neon_city') {
    this.renderer = renderer;
    this.quality = quality;
    this.enabled = quality !== 'low' && !!(renderer && renderer.domElement && typeof renderer.setRenderTarget === 'function');
    this.rt = null;
    this.quadScene = null;
    this.quadCam = null;
    this.material = null;
    this.geo = null;
    this.envId = envId;
    if (this.renderer && this.enabled) this._init();
  }

  _init() {
    const w = Math.max(2, this.renderer.domElement.width || 640);
    const h = Math.max(2, this.renderer.domElement.height || 360);
    this.rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadScene = new THREE.Scene();
    this.geo = new THREE.PlaneGeometry(2, 2);
    const g = ENVIRONMENT_GRADES[this.envId] || ENVIRONMENT_GRADES.neon_city;
    this.material = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDiffuse: { value: this.rt.texture },
        uTexel: { value: new THREE.Vector2(1 / w, 1 / h) },
        uTime: { value: 0 },
        uExposure: { value: g.exposure },
        uContrast: { value: g.contrast },
        uSaturation: { value: g.saturation },
        uVignette: { value: g.vignette },
        uBloom: { value: g.bloom },
        uShadowTint: { value: new THREE.Vector3(...g.shadowTint) },
        uHighlightTint: { value: new THREE.Vector3(...g.highlightTint) },
        uNitro: { value: 0 },
      },
      vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform vec2 uTexel;
        uniform float uTime;
        uniform float uExposure;
        uniform float uContrast;
        uniform float uSaturation;
        uniform float uVignette;
        uniform float uBloom;
        uniform vec3 uShadowTint;
        uniform vec3 uHighlightTint;
        uniform float uNitro;
        varying vec2 vUv;

        vec3 aces(vec3 x) {
          const float a = 2.51;
          const float b = 0.03;
          const float c = 2.43;
          const float d = 0.59;
          const float e = 0.14;
          return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
        }

        float rand(vec2 p) {
          return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
        }

        void main() {
          vec2 dir = vUv - 0.5;
          float ca = uNitro * 0.0042 * length(dir);
          vec3 col;
          if (ca > 0.0001) {
            col.r = texture2D(tDiffuse, vUv + dir * ca).r;
            col.g = texture2D(tDiffuse, vUv).g;
            col.b = texture2D(tDiffuse, vUv - dir * ca).b;
          } else {
            col = texture2D(tDiffuse, vUv).rgb;
          }

          // Fast 4-tap thresholded halation / soft bloom
          if (uBloom > 0.01) {
            vec2 off = uTexel * 3.5;
            vec3 b = (
              texture2D(tDiffuse, vUv + vec2(off.x, off.y)).rgb +
              texture2D(tDiffuse, vUv + vec2(-off.x, off.y)).rgb +
              texture2D(tDiffuse, vUv + vec2(off.x, -off.y)).rgb +
              texture2D(tDiffuse, vUv + vec2(-off.x, -off.y)).rgb
            ) * 0.25;
            float lumaB = dot(b, vec3(0.2126, 0.7152, 0.0722));
            col += max(vec3(0.0), b * smoothstep(0.45, 1.0, lumaB)) * uBloom;
          }

          // Exposure + ACES Filmic curve
          col *= uExposure;
          col = aces(col);

          // Split-toning (cool shadows, warm/neon highlights)
          float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col += uShadowTint * (1.0 - smoothstep(0.0, 0.5, luma));
          col *= mix(vec3(1.0), uHighlightTint, smoothstep(0.45, 1.0, luma));

          // Contrast + Saturation
          col = clamp((col - 0.5) * uContrast + 0.5, 0.0, 1.0);
          luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = clamp(mix(vec3(luma), col, uSaturation), 0.0, 1.0);

          // Filmic vignette
          float vig = 1.0 - smoothstep(0.42, 1.02, length(dir * vec2(1.18, 1.05))) * uVignette;
          col *= vig;

          // Subtle anti-banding micro-grain
          col += (rand(vUv * 512.0 + fract(uTime)) - 0.5) * 0.012;

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const quad = new THREE.Mesh(this.geo, this.material);
    this.quadScene.add(quad);
  }

  setEnvironment(envId) {
    this.envId = envId;
    if (!this.material) return;
    const g = ENVIRONMENT_GRADES[envId] || ENVIRONMENT_GRADES.neon_city;
    this.material.uniforms.uExposure.value = g.exposure;
    this.material.uniforms.uContrast.value = g.contrast;
    this.material.uniforms.uSaturation.value = g.saturation;
    this.material.uniforms.uVignette.value = g.vignette;
    this.material.uniforms.uBloom.value = g.bloom;
    this.material.uniforms.uShadowTint.value.set(...g.shadowTint);
    this.material.uniforms.uHighlightTint.value.set(...g.highlightTint);
  }

  setQuality(quality) {
    this.quality = quality;
    const shouldEnable = quality !== 'low' && !!(this.renderer && this.renderer.domElement && typeof this.renderer.setRenderTarget === 'function');
    if (shouldEnable === this.enabled) return;
    this.enabled = shouldEnable;
    if (this.enabled && !this.rt && this.renderer) this._init();
    else if (!this.enabled) this.dispose();
  }

  resize(width, height, dpr = 1) {
    if (!this.rt || !this.material) return;
    const rw = Math.max(2, Math.round(width * dpr));
    const rh = Math.max(2, Math.round(height * dpr));
    if (this.rt.width !== rw || this.rt.height !== rh) {
      this.rt.setSize(rw, rh);
      this.material.uniforms.uTexel.value.set(1 / rw, 1 / rh);
    }
  }

  render(scene, camera, nitroActive = false, dt = 0.016) {
    if (!this.renderer || !scene || !camera) return;
    if (!this.enabled || !this.rt || !this.material) {
      this.renderer.render(scene, camera);
      return;
    }
    const u = this.material.uniforms;
    u.uTime.value += dt;
    const targetNitro = nitroActive ? 1.0 : 0.0;
    u.uNitro.value += (targetNitro - u.uNitro.value) * Math.min(1, dt * 11);

    // Render 3D scene to offscreen target, then grade onto screen
    this.renderer.setRenderTarget(this.rt);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  dispose() {
    if (this.rt) { this.rt.dispose(); this.rt = null; }
    if (this.geo) { this.geo.dispose(); this.geo = null; }
    if (this.material) { this.material.dispose(); this.material = null; }
    this.quadScene = null;
    this.quadCam = null;
  }
}

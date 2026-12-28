import * as THREE from 'three';

export interface SharedShaderUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyZenith: { value: THREE.Color };
  uSkyMid: { value: THREE.Color };
  uSkyHorizon: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uCloudLight: { value: THREE.Color };
  uCloudShadow: { value: THREE.Color };
  uShadowTint: { value: THREE.Color };
  uGrassSunTint: { value: THREE.Color };
  uGrassShadowTint: { value: THREE.Color };
  uWaterShallow: { value: THREE.Color };
  uWaterDeep: { value: THREE.Color };
  uWindStrength: { value: number };
  uCelBands: { value: number };
  uOutlineStrength: { value: number };
  uCloudShadowDepth: { value: number };
  uBrushDetail: { value: number };
  uLightningFlash: { value: number };
  uLightningPos: { value: THREE.Vector3 };
  uSheetLightningFlash: { value: number };
  uSheetLightningPos: { value: THREE.Vector3 };
  uWindowGlow: { value: number };
  uWetness: { value: number };
  uSunbeamOpacity: { value: number };
  uMistOpacity: { value: number };
  uLowSunWarmth: { value: number };
  uWaterMap: { value: THREE.DataTexture };
  uWaterSimSize: { value: number };
  uDebugMode: { value: number }; // 0=Final, 1=Lighting, 2=Cel Bands, 3=Normals
}

function createEmptyWaterMap(): THREE.DataTexture {
  const data = new Uint8Array([0, 0, 0, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.flipY = false;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export function createSharedShaderUniforms(): SharedShaderUniforms {
  return {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.78, -0.43).normalize() },
    uSunColor: { value: new THREE.Color('#fff5dc') },
    uSkyZenith: { value: new THREE.Color('#0b5cc8') },
    uSkyMid: { value: new THREE.Color('#2f96ef') },
    uSkyHorizon: { value: new THREE.Color('#b9e8ff') },
    uFogColor: { value: new THREE.Color('#a8dcf7') },
    uFogDensity: { value: 0.0048 },
    uCloudLight: { value: new THREE.Color('#ffffff') },
    uCloudShadow: { value: new THREE.Color('#8d86c9') },
    uShadowTint: { value: new THREE.Color('#4f3f85') },
    uGrassSunTint: { value: new THREE.Color('#d6f55c') },
    uGrassShadowTint: { value: new THREE.Color('#3f4d82') },
    uWaterShallow: { value: new THREE.Color('#42e0cf') },
    uWaterDeep: { value: new THREE.Color('#1d4d9c') },
    uWindStrength: { value: 0.44 },
    uCelBands: { value: 4.0 },
    uOutlineStrength: { value: 0.52 },
    uCloudShadowDepth: { value: 0.54 },
    uBrushDetail: { value: 0.75 },
    uLightningFlash: { value: 0.0 },
    uLightningPos: { value: new THREE.Vector3(10, 22, -16) },
    uSheetLightningFlash: { value: 0.0 },
    uSheetLightningPos: { value: new THREE.Vector3(8, 52, -96) },
    uWindowGlow: { value: 0.1 },
    uWetness: { value: 0.0 },
    uSunbeamOpacity: { value: 0.45 },
    uMistOpacity: { value: 0.3 },
    uLowSunWarmth: { value: 0.0 },
    uWaterMap: { value: createEmptyWaterMap() },
    uWaterSimSize: { value: 128.0 },
    uDebugMode: { value: 0 },
  };
}

const GLSL_NOISE_HELPERS = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 3; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

// Analytical procedural micro-normal perturbation (Realism Rule #1 + #2)
vec3 perturbMicroNormal(vec3 N, vec3 worldPos, float scale, float strength) {
  vec2 uv = abs(N.y) > 0.6 ? worldPos.xz : (abs(N.x) > 0.6 ? worldPos.zy : worldPos.xy);
  float eps = 0.18;
  float h0 = fbm2(uv * scale);
  float hx = fbm2((uv + vec2(eps, 0.0)) * scale);
  float hy = fbm2((uv + vec2(0.0, eps)) * scale);
  vec2 grad = vec2(hx - h0, hy - h0) / eps;
  vec3 pert = abs(N.y) > 0.6
    ? vec3(-grad.x, 0.0, -grad.y)
    : (abs(N.x) > 0.6 ? vec3(0.0, -grad.y, -grad.x) : vec3(-grad.x, -grad.y, 0.0));
  return normalize(N + pert * strength);
}

// Animated submerged underwater caustics web (Realism Rule #8)
float causticPattern(vec2 p, float t) {
  vec2 p1 = p * 1.15 + vec2(t * 0.42, -t * 0.31);
  vec2 p2 = p * 1.62 + vec2(-t * 0.36, t * 0.48);
  float a = sin(p1.x * 2.4 + cos(p1.y * 2.1 + t * 0.9));
  float b = cos(p2.y * 2.5 - sin(p2.x * 2.2 - t * 0.85));
  float c = sin((p1.x + p2.y) * 1.85 + t * 0.65);
  float ridgeA = 1.0 - abs(a * 0.5 + b * 0.5);
  float ridgeB = 1.0 - abs(c * 0.6 + a * 0.4);
  return pow(clamp(max(ridgeA, ridgeB), 0.0, 1.0), 4.2);
}

// Balanced linear-space ambient curve: rich violet-indigo shadows (never black at low sun, never blown-out chalk!)
vec3 computeLuminousAmbient(vec3 skyHorizon, vec3 shadowTint, vec3 sunColor, float cel, float lowSunWarmth) {
  vec3 coolFloor = mix(vec3(0.24, 0.22, 0.36), shadowTint * 0.72 + vec3(0.08, 0.07, 0.14), 0.45);
  vec3 duskWarmFloor = mix(coolFloor, skyHorizon * 0.46 + vec3(0.10, 0.07, 0.11), 0.48);
  vec3 shadowFloor = mix(coolFloor, duskWarmFloor, lowSunWarmth);
  vec3 litTarget = mix(sunColor, vec3(0.92, 0.90, 0.88), 0.25) * 0.94;
  vec3 combined = mix(shadowFloor, litTarget, 0.22 + 0.78 * cel);
  return max(combined, vec3(0.20, 0.18, 0.30));
}

float celQuantize(float val, float bands) {
  float b = max(2.0, floor(bands + 0.5));
  float scaled = clamp(val, 0.0, 1.0) * b;
  float idx = floor(scaled);
  float frac = fract(scaled);
  float edge = smoothstep(0.42, 0.58, frac);
  return clamp((idx + edge) / b, 0.0, 1.0);
}

float cloudShadowMask(vec2 worldXZ, float time, float depth) {
  vec2 drift = worldXZ * 0.024 + vec2(time * 0.032, time * 0.018);
  float c = fbm2(drift);
  float band = smoothstep(0.48, 0.64, c);
  return 1.0 - band * depth * 0.48;
}

// Shared painterly Ghibli meadow color & lighting (Matches reference Images 1-4!)
// Used identically by BOTH Terrain and Grass Tufts so grass roots blend 100% seamlessly into the hillside!
vec3 evaluateMeadowPaint(
  vec2 worldXZ,
  vec3 N,
  vec3 L,
  float time,
  float cloudDepth,
  float brushDetail,
  float celBands,
  float lowSunWarmth,
  vec3 grassSunTint,
  vec3 grassShadowTint,
  vec3 shadowTint,
  out float outRawLight,
  out float outCel,
  out float outCShadow
) {
  // Broad organic shaded meadow patches + directional painted leaf-stroke dapple (Image 4 style)
  float macroPatch = fbm2(worldXZ * 0.11 + vec2(2.4, -1.7));
  float contourWave = fbm2(vec2(worldXZ.x * 0.30 + macroPatch * 1.35, worldXZ.y * 0.22 - macroPatch * 0.75));
  float fineBrush = fbm2(vec2(worldXZ.x * 1.15 + contourWave * 1.2, worldXZ.y * 0.52));

  float sunWrap = mix(0.36, 0.46, lowSunWarmth);
  float ndl = clamp(dot(N, L) * (1.0 - sunWrap) + sunWrap, 0.0, 1.0);
  outCShadow = cloudShadowMask(worldXZ, time, cloudDepth);
  outRawLight = clamp(ndl * outCShadow + (contourWave - 0.5) * 0.16 * brushDetail, 0.0, 1.0);
  outCel = celQuantize(outRawLight, celBands);

  // 4-stop lush Ghibli meadow ramp (deep teal-violet shadow -> rich emerald -> vibrant meadow green -> sunlit lime)
  vec3 grassDeep = mix(grassShadowTint, shadowTint, 0.36);
  vec3 grassMid = mix(grassShadowTint, vec3(0.18, 0.56, 0.36), 0.78);
  vec3 grassLush = mix(vec3(0.34, 0.70, 0.30), grassSunTint, 0.58);
  vec3 grassSun = grassSunTint;

  vec3 col = mix(grassDeep, grassMid, smoothstep(0.08, 0.36, outCel));
  col = mix(col, grassLush, smoothstep(0.34, 0.66, outCel));
  col = mix(col, grassSun, smoothstep(0.64, 0.92, outCel));

  // Crisp stepped painterly contour patches (like Image 4 Grass Tutorial step 2 -> 3)
  float patchStep = smoothstep(0.38, 0.60, macroPatch * 0.62 + contourWave * 0.38);
  float strokeTex = smoothstep(0.34, 0.68, fineBrush);
  col = mix(col * 0.87, col * 1.06, mix(patchStep, strokeTex, 0.42) * brushDetail);
  return col;
}

vec3 applyAerialFog(vec3 color, vec3 worldPos, vec3 camPos, vec3 fogColor, float density, float lightningFlash) {
  float dist = length(worldPos - camPos);
  float fogFactor = 1.0 - exp(-pow(dist * density, 1.42));
  vec3 litFog = mix(fogColor, vec3(0.84, 0.93, 1.0), lightningFlash * 0.68);
  return mix(color, litFog, clamp(fogFactor, 0.0, 0.92));
}

vec3 applyLightningIllum(vec3 baseColor, vec3 worldPos, vec3 normal, vec3 viewDir, vec3 lPos, float flash) {
  if (flash <= 0.001) return baseColor;
  vec3 toBolt = lPos - worldPos;
  float dist = length(toBolt);
  vec3 lDir = toBolt / max(dist, 0.001);
  float ndl = max(dot(normal, lDir), 0.0);
  float atten = 1.0 / (1.0 + dist * dist * 0.00048);
  float rim = pow(1.0 - max(dot(normal, viewDir), 0.0), 2.4);
  vec3 electricColor = vec3(0.76, 0.9, 1.0);
  vec3 bounce = electricColor * flash * (0.3 + ndl * 1.25 * atten + rim * 0.58);
  return baseColor * (1.0 + flash * 0.46) + bounce * 0.5;
}

vec3 applyWetSheen(vec3 color, vec3 N, vec3 L, vec3 V, vec3 skyCol, vec3 sunCol, float wetness, float puddleMask, vec3 lPos, vec3 worldPos, float lFlash) {
  if (wetness <= 0.01) return color;
  float w = wetness * (0.45 + 0.55 * puddleMask);
  vec3 damp = color * mix(1.0, 0.80, w * 0.65);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), mix(24.0, 72.0, puddleMask));
  float celSpec = smoothstep(0.28, 0.52, spec);

  vec3 sheen = skyCol * fresnel * w * 0.52 + sunCol * celSpec * w * 0.45;
  if (lFlash > 0.001) {
    vec3 lDir = normalize(lPos - worldPos);
    vec3 Hbolt = normalize(lDir + V);
    float lSpec = pow(max(dot(N, Hbolt), 0.0), 28.0);
    sheen += vec3(0.84, 0.94, 1.0) * lFlash * w * (0.38 * fresnel + lSpec * 1.35);
  }
  return damp + sheen;
}

vec3 applyShaderBreakdown(vec3 finalCol, float rawLight, float celVal, float cShadow, vec3 N, float debugMode) {
  if (debugMode < 0.5) return finalCol;
  if (debugMode < 1.5) {
    vec3 clay = vec3(0.22, 0.27, 0.36) + vec3(0.74, 0.77, 0.82) * clamp(rawLight, 0.0, 1.0);
    return clay * (0.65 + 0.35 * cShadow);
  }
  if (debugMode < 2.5) {
    vec3 low = vec3(0.11, 0.19, 0.38);
    vec3 mid = vec3(0.18, 0.62, 0.64);
    vec3 high = vec3(0.95, 0.92, 0.52);
    vec3 c = mix(low, mid, smoothstep(0.0, 0.55, celVal));
    c = mix(c, high, smoothstep(0.5, 1.0, celVal));
    return c;
  }
  return normalize(N) * 0.5 + 0.5;
}
`;

export function createSkyMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyZenith: u.uSkyZenith,
      uSkyMid: u.uSkyMid,
      uSkyHorizon: u.uSkyHorizon,
      uCloudLight: u.uCloudLight,
      uCloudShadow: u.uCloudShadow,
      uShadowTint: u.uShadowTint,
      uWindStrength: u.uWindStrength,
      uCelBands: u.uCelBands,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uSheetLightningFlash: u.uSheetLightningFlash,
      uSheetLightningPos: u.uSheetLightningPos,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uCloudLight;
      uniform vec3 uCloudShadow;
      uniform vec3 uShadowTint;
      uniform float uWindStrength;
      uniform float uCelBands;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uSheetLightningFlash;
      uniform vec3 uSheetLightningPos;
      uniform float uDebugMode;
      varying vec3 vWorldDir;

      ${GLSL_NOISE_HELPERS}

      // Curved earth-atmosphere shell intersection (prevents horizon stretching & banding)
      vec2 curvedSkyUv(vec3 dir, float shellHeight) {
        float denom = max(0.11, dir.y + 0.13 + 0.22 * dir.y * dir.y);
        return dir.xz * (shellHeight / denom);
      }

      // Continuous ring-free, grain-free Ghibli cumulus density field with billowy cauliflower lobes
      float sampleCumulusField(vec2 uv, vec2 windDrift, float scaleMul) {
        vec2 p = uv * scaleMul + windDrift;
        float morph = uTime * 0.015;
        // Domain-warped macro cloud banks with generous open cerulean sky windows
        vec2 warp = vec2(
          fbm2(p * 0.52 + vec2(morph * 0.14, 1.7)),
          fbm2(p * 0.52 + vec2(-2.3, morph * 0.11))
        );
        vec2 wp = p + (warp - 0.5) * 1.15;
        float macro = fbm2(wp * 0.56 + vec2(morph * 0.08, -morph * 0.06));
        float billowA = fbm2(wp * 1.38 - windDrift * 0.14);
        float billowB = vnoise(wp * 2.95 + windDrift * 0.22);
        float detail = vnoise(wp * 5.6 - windDrift * 0.30);

        float shape = macro * 0.52 + billowA * 0.28 + billowB * 0.13 + detail * 0.07;
        return smoothstep(0.45, 0.64, shape);
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        if (uDebugMode > 0.5) {
          vec3 dbgSky = uDebugMode < 1.5
            ? mix(vec3(0.35, 0.38, 0.44), vec3(0.16, 0.19, 0.25), clamp(dir.y, 0.0, 1.0))
            : (uDebugMode < 2.5 ? vec3(0.09, 0.13, 0.24) : (dir * 0.5 + 0.5) * 0.45);
          gl_FragColor = vec4(dbgSky, 1.0);
          return;
        }

        float h = clamp(dir.y, 0.0, 1.0);
        vec3 L = normalize(uSunDir);

        // Vivid Makoto Shinkai / Ghibli 3-stop sky dome gradient
        vec3 col = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.28, h));
        col = mix(col, uSkyZenith, smoothstep(0.20, 0.82, h));

        float sunDot = max(dot(dir, L), 0.0);
        // Night sky factor: strictly > 0 ONLY at night / deep twilight (never daylight!)
        float zenithLum = dot(uSkyZenith, vec3(0.2126, 0.7152, 0.0722));
        float nightSky = smoothstep(0.028, 0.010, zenithLum) * smoothstep(0.20, 0.07, L.y);

        // Atmospheric Mie forward scattering band near horizon when sun is low
        float lowMie = pow(sunDot, 3.0) * exp(-max(dir.y, 0.0) * 5.2) * uLowSunWarmth * (1.0 - nightSky * 0.65);
        col += uSunColor * lowMie * 0.40;

        // Crisp stylized sun disc and warm atmospheric bloom halo (softened at night/twilight)
        float sunHalo = pow(sunDot, 8.0) * 0.34 + pow(sunDot, 52.0) * 0.56;
        float sunDisc = smoothstep(0.9974, 0.9992, sunDot);
        float daySunVis = 1.0 - nightSky * 0.82;
        col += uSunColor * sunHalo * smoothstep(-0.10, 0.10, L.y) * daySunVis;
        col = mix(col, vec3(1.0, 0.98, 0.92), sunDisc * smoothstep(-0.04, 0.06, L.y) * daySunVis);

        // Crisp high-altitude pinpoint stars — strictly visible ONLY at night / deep twilight (never daylight!), round dots (not cubes!)
        float highSky = smoothstep(0.20, 0.44, h);
        float starVis = nightSky * highSky;
        if (starVis > 0.005) {
          vec2 skyPlane = dir.xz / (dir.y + 0.42);
          float starGlow = 0.0;
          vec3 starTint = vec3(0.92, 0.96, 1.0);

          vec2 p1 = skyPlane * 44.0;
          vec2 c1 = floor(p1);
          vec2 f1 = fract(p1) - 0.5;
          float r1 = hash21(c1);
          if (r1 > 0.945) {
            vec2 off1 = (vec2(hash21(c1 + 13.7), hash21(c1 + 41.3)) - 0.5) * 0.62;
            float d1 = length(f1 - off1);
            float tw1 = 0.72 + 0.28 * sin(uTime * 2.4 + r1 * 62.0);
            float dot1 = smoothstep(0.115, 0.026, d1) * tw1;
            starGlow += dot1;
            starTint = mix(vec3(0.84, 0.92, 1.0), vec3(1.0, 0.95, 0.84), hash21(c1 + 77.1));
          }

          vec2 p2 = skyPlane * 76.0 + vec2(19.4, -7.2);
          vec2 c2 = floor(p2);
          vec2 f2 = fract(p2) - 0.5;
          float r2 = hash21(c2);
          if (r2 > 0.952) {
            vec2 off2 = (vec2(hash21(c2 + 29.1), hash21(c2 + 53.9)) - 0.5) * 0.62;
            float d2 = length(f2 - off2);
            float tw2 = 0.65 + 0.35 * sin(uTime * 3.1 + r2 * 88.0);
            starGlow += smoothstep(0.112, 0.024, d2) * tw2 * 0.78;
          }

          col += starTint * starGlow * starVis * 1.35;
        }

        // High-altitude crisp diagonal brushed cirrus streaks (Images 1 & 2)
        if (dir.y > 0.07) {
          vec2 cirrusUv = curvedSkyUv(dir, 2.05);
          vec2 rotUv = vec2(cirrusUv.x * 0.82 - cirrusUv.y * 0.57, cirrusUv.x * 0.57 + cirrusUv.y * 0.82);
          float wSpeed = 0.018 + uWindStrength * 0.034;
          float streakA = fbm2(rotUv * vec2(0.55, 2.6) + vec2(uTime * wSpeed, -uTime * wSpeed * 0.28));
          float streakB = fbm2(rotUv * vec2(1.8, 3.8) - vec2(uTime * wSpeed * 0.45, 0.0));
          float wisp = smoothstep(0.58, 0.74, streakA * 0.68 + streakB * 0.32);
          float fade = smoothstep(0.07, 0.24, dir.y) * (1.0 - smoothstep(0.76, 0.98, dir.y));
          vec3 cirrusCol = mix(uCloudLight, vec3(1.0), 0.42);
          col = mix(col, cirrusCol, wisp * fade * (0.28 - nightSky * 0.16));
        }

        // CONTINUOUS VOLUMETRIC PAINTERLY ANIME CUMULUS CLOUDS (Zero rings, zero stipple, pure sculpted billows!)
        if (dir.y > 0.035) {
          float windRate = 0.034 + uWindStrength * 0.088;
          vec2 windDrift = vec2(uTime * windRate, uTime * windRate * 0.24);
          vec2 sunOff = L.xz * 0.14;

          vec3 coolShadow = mix(uCloudShadow, mix(uSkyMid, vec3(0.60, 0.75, 0.98), 0.54), 0.36);
          vec3 warmLowUnder = mix(coolShadow, mix(uSunColor, vec3(0.95, 0.66, 0.56), 0.5), 0.52);
          vec3 cloudShadowCol = mix(coolShadow, warmLowUnder, uLowSunWarmth * (1.0 - nightSky * 0.8));
          vec3 cloudCrownCol = mix(uCloudLight, vec3(1.0, 0.996, 0.985), 0.76 * (1.0 - nightSky * 0.75));
          cloudCrownCol = mix(cloudCrownCol, mix(uSunColor, vec3(1.0, 0.94, 0.82), 0.55), uLowSunWarmth * 0.52 * (1.0 - nightSky));
          vec3 cloudMidCol = mix(cloudShadowCol, cloudCrownCol, 0.58);
          float silverLining = pow(sunDot, 5.0) * 0.28 + pow(sunDot, 16.0) * 0.34;

          // Layer 1: High bright distant cumulus deck (soft airy background puffs)
          vec2 highUv = curvedSkyUv(dir, 1.72);
          float highD = sampleCumulusField(highUv + vec2(4.3, -2.7), windDrift * 0.72, 0.56);
          if (highD > 0.01) {
            float hs = sampleCumulusField(highUv + vec2(4.3, -2.7) + sunOff * 0.9, windDrift * 0.72, 0.56);
            float hLit = clamp(0.48 + (highD - hs) * 0.72 + dir.y * 0.28, 0.0, 1.0);
            vec3 hCol = mix(cloudMidCol, cloudCrownCol, smoothstep(0.28, 0.78, hLit));
            float hAlpha = smoothstep(0.04, 0.42, highD) * smoothstep(0.035, 0.18, dir.y) * 0.62;
            col = mix(col, mix(uSkyHorizon, hCol, smoothstep(0.035, 0.16, dir.y)), hAlpha);
          }

          // Layer 2: Primary sculpted Ghibli cumulus towers with 4-tap volumetric sun self-shadowing!
          vec2 mainUv = curvedSkyUv(dir, 1.24);
          float dens = sampleCumulusField(mainUv, windDrift, 0.48);
          if (dens > 0.01) {
            // 4 continuous taps marching toward sun for smooth 3D rounded puff volume (zero discrete slice rings!)
            float s1 = sampleCumulusField(mainUv + sunOff * 0.28, windDrift, 0.48);
            float s2 = sampleCumulusField(mainUv + sunOff * 0.65, windDrift, 0.48);
            float s3 = sampleCumulusField(mainUv + sunOff * 1.15, windDrift, 0.48);
            float s4 = sampleCumulusField(mainUv + sunOff * 1.75, windDrift, 0.48);
            float occl = s1 * 0.36 + s2 * 0.30 + s3 * 0.22 + s4 * 0.12;

            // Bright crown on sun-facing top puffs, luminous periwinkle shadow on thick undersides
            float crownSlope = clamp((dens - s1) * 1.35 + (dens - s2) * 0.65, -0.4, 0.6);
            float opticalLight = exp(-occl * 1.35);
            float litVal = clamp(opticalLight * 0.56 + crownSlope * 0.48 + smoothstep(0.12, 0.62, dir.y) * 0.28 + dens * 0.18, 0.0, 1.0);
            float celLit = mix(litVal, celQuantize(litVal, max(3.0, uCelBands)), 0.45);

            vec3 cRgb = mix(cloudShadowCol, cloudMidCol, smoothstep(0.12, 0.48, celLit));
            cRgb = mix(cRgb, cloudCrownCol, smoothstep(0.46, 0.78, celLit));
            cRgb += uSunColor * silverLining * (0.18 + 0.46 * opticalLight) * (1.0 - dens * 0.38) * (1.0 - nightSky * 0.85);

            if (uSheetLightningFlash > 0.001) {
              vec3 sDir = normalize(uSheetLightningPos);
              float sProx = pow(max(dot(dir, sDir), 0.0), 8.0);
              cRgb += vec3(0.82, 0.90, 1.0) * uSheetLightningFlash * sProx * 1.45;
            }
            if (uLightningFlash > 0.001) {
              vec3 bDir = normalize(uLightningPos);
              float bProx = pow(max(dot(dir, bDir), 0.0), 3.5);
              cRgb += vec3(0.88, 0.95, 1.0) * uLightningFlash * (0.28 + bProx * 1.25);
            }

            // Crisp painterly cloud silhouette that softly feathers into horizon haze
            float edgeAlpha = smoothstep(0.02, 0.26, dens);
            float skyWindow = smoothstep(0.035, 0.14, dir.y) * (1.0 - smoothstep(0.88, 0.995, dir.y) * 0.10);
            vec3 horizonBlended = mix(uSkyHorizon, cRgb, smoothstep(0.035, 0.16, dir.y));
            col = mix(col, horizonBlended, clamp(edgeAlpha * skyWindow * 0.96, 0.0, 0.96));
          }
        }

        if (uSheetLightningFlash > 0.001) {
          vec3 sDir = normalize(uSheetLightningPos);
          float sGlow = pow(max(dot(dir, sDir), 0.0), 6.0);
          col += vec3(0.74, 0.84, 1.0) * uSheetLightningFlash * sGlow * 0.48;
        }

        if (uLightningFlash > 0.001) {
          vec3 boltDir = normalize(uLightningPos);
          float boltGlow = pow(max(dot(dir, boltDir), 0.0), 2.5);
          col = mix(col, vec3(0.88, 0.95, 1.0), uLightningFlash * (0.3 + boltGlow * 0.56));
        }

        float horizonGlow = exp(-abs(dir.y) * 13.0);
        col = mix(col, mix(uSkyHorizon, vec3(1.0), 0.22), horizonGlow * 0.34);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

export function createTerrainMaterial(
  u: SharedShaderUniforms,
  paintMap: THREE.DataTexture,
  terrainSize: number
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uShadowTint: u.uShadowTint,
      uGrassSunTint: u.uGrassSunTint,
      uGrassShadowTint: u.uGrassShadowTint,
      uCelBands: u.uCelBands,
      uCloudShadowDepth: u.uCloudShadowDepth,
      uBrushDetail: u.uBrushDetail,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uWetness: u.uWetness,
      uWaterMap: u.uWaterMap,
      uWaterSimSize: u.uWaterSimSize,
      uDebugMode: u.uDebugMode,
      uPaintMap: { value: paintMap },
      uTerrainSize: { value: terrainSize },
    },
    vertexShader: /* glsl */ `
      attribute float aPath;
      attribute float aCliff;
      attribute float aWaterDepth;
      attribute float aDigMask;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vPath;
      varying float vCliff;
      varying float vWaterDepth;
      varying float vDigMask;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vPath = aPath;
        vCliff = aCliff;
        vWaterDepth = aWaterDepth;
        vDigMask = aDigMask;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uShadowTint;
      uniform vec3 uGrassSunTint;
      uniform vec3 uGrassShadowTint;
      uniform float uCelBands;
      uniform float uCloudShadowDepth;
      uniform float uBrushDetail;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uWetness;
      uniform sampler2D uWaterMap;
      uniform float uWaterSimSize;
      uniform float uDebugMode;
      uniform sampler2D uPaintMap;
      uniform float uTerrainSize;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying float vPath;
      varying float vCliff;
      varying float vWaterDepth;
      varying float vDigMask;

      ${GLSL_NOISE_HELPERS}

      void main() {
        vec3 baseN = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec2 paintUv = clamp((vWorldPos.xz + vec2(uTerrainSize * 0.5)) / uTerrainSize, 0.0, 1.0);
        vec4 paintSample = texture2D(uPaintMap, paintUv);
        float paintedDig = paintSample.r;
        float paintedPath = paintSample.g;
        float paintedGrass = paintSample.b;

        // Dual-scale procedural noise breakup + crisp dirt pebbles
        float brushMacro = fbm2(vWorldPos.xz * 0.14);
        float brushStroke = fbm2(vec2(vWorldPos.x * 0.85 + brushMacro * 1.4, vWorldPos.z * 0.32));
        float brushMicro = vnoise(vWorldPos.xz * 2.8);
        float pebbleSpeck = vnoise(vWorldPos.xz * 9.5);

        // Procedural micro-normal bump for crisp soil, cliff rock & pebble relief (kept subtle on grass so meadow stays painterly!)
        float bumpAmt = (0.06 + vCliff * 0.36 + max(vDigMask, paintedDig) * 0.24 + max(vPath, paintedPath) * 0.12) * uBrushDetail;
        vec3 N = perturbMicroNormal(baseN, vWorldPos, 1.05, bumpAmt);

        // Shared painterly meadow paint (identical to grass tuft shader -> 100% seamless ground-to-grass blending!)
        float rawLight;
        float cel;
        float cShadow;
        vec3 grassColor = evaluateMeadowPaint(
          vWorldPos.xz,
          baseN,
          L,
          uTime,
          uCloudShadowDepth,
          uBrushDetail,
          uCelBands,
          uLowSunWarmth,
          uGrassSunTint,
          uGrassShadowTint,
          uShadowTint,
          rawLight,
          cel,
          cShadow
        );

        if (paintedGrass > 0.02) {
          vec3 lushPainted = mix(vec3(0.24, 0.62, 0.32), uGrassSunTint * 0.99, cel);
          grassColor = mix(grassColor, lushPainted, paintedGrass * 0.52);
        }

        // Warm ochre winding dirt trail with hand-painted gravel pebbles & soft grassy verge (Images 1, 2, 3)
        vec3 dirtShadow = mix(vec3(0.45, 0.34, 0.48), uShadowTint, 0.34);
        vec3 dirtMid = vec3(0.75, 0.59, 0.41);
        vec3 dirtSun = vec3(0.90, 0.78, 0.56);
        vec3 dirtColor = mix(dirtShadow, dirtMid, smoothstep(0.14, 0.50, cel));
        dirtColor = mix(dirtColor, dirtSun, smoothstep(0.54, 0.88, cel));
        float pebbleDot = smoothstep(0.76, 0.88, pebbleSpeck);
        dirtColor *= 0.90 + brushMicro * 0.14 * uBrushDetail;
        dirtColor = mix(dirtColor, dirtShadow * 0.92, pebbleDot * 0.32 * uBrushDetail);

        float combinedPath = clamp(max(vPath, paintedPath) * (1.0 - paintedGrass * 0.92), 0.0, 1.0);
        float pathEdge = smoothstep(0.24, 0.58, combinedPath + (brushStroke - 0.5) * 0.24 + (brushMicro - 0.5) * 0.08);
        vec3 surface = mix(grassColor, dirtColor, pathEdge);

        // Freshly excavated soil & riverbed gravel inside dug craters/channels
        float effectiveDig = clamp(max(vDigMask, paintedDig) * (1.0 - paintedGrass * 0.94), 0.0, 1.0);
        if (effectiveDig > 0.01) {
          float digEdge = smoothstep(0.12, 0.68, effectiveDig + (brushStroke - 0.5) * 0.22);
          float strataBand = fbm2(vec2(vWorldPos.x * 0.6 + vWorldPos.z * 0.6, vWorldPos.y * 1.4));
          vec3 soilShadow = mix(vec3(0.34, 0.25, 0.39), uShadowTint, 0.42);
          vec3 soilWarm = mix(vec3(0.54, 0.38, 0.26), vec3(0.44, 0.38, 0.48), smoothstep(0.45, 0.78, strataBand));
          vec3 soilLit = vec3(0.68, 0.50, 0.35);
          vec3 dugCol = mix(soilShadow, soilWarm, smoothstep(0.14, 0.54, cel));
          dugCol = mix(dugCol, soilLit, smoothstep(0.56, 0.88, cel));
          float dampFloor = smoothstep(-0.9, 0.2, vWaterDepth);
          dugCol *= mix(1.0, 0.76, dampFloor * 0.6);
          surface = mix(surface, dugCol, digEdge);
        }

        // Faceted Anime Cliff Wall with crevice AO (Realism Rule #4)
        float strata = fbm2(vec2(vWorldPos.x * 0.35 + vWorldPos.z * 0.35, vWorldPos.y * 0.65));
        float cliffCel = celQuantize(clamp(dot(N, L) * 0.46 + 0.50 + (strata - 0.5) * 0.22, 0.0, 1.0), max(2.0, uCelBands - 1.0));
        vec3 rockDark = mix(vec3(0.28, 0.28, 0.48), uShadowTint, 0.48);
        vec3 rockMid = vec3(0.48, 0.49, 0.60);
        vec3 rockLit = vec3(0.76, 0.70, 0.64);
        vec3 rockColor = mix(rockDark, rockMid, smoothstep(0.18, 0.54, cliffCel));
        rockColor = mix(rockColor, rockLit, smoothstep(0.56, 0.88, cliffCel));
        float creviceAO = mix(0.82, 1.04, smoothstep(0.28, 0.72, strata));
        rockColor *= creviceAO;

        float cliffMask = smoothstep(0.22, 0.58, vCliff + (strata - 0.5) * 0.16);
        surface = mix(surface, rockColor, cliffMask);

        // Sample live flowing water + pond map (plus 4-tap bank soak) for wet-grass darkening & underwater caustics!
        vec2 simUv = (vWorldPos.xz + vec2(uWaterSimSize * 0.5)) / uWaterSimSize;
        float inSim = step(0.0, simUv.x) * step(simUv.x, 1.0) * step(0.0, simUv.y) * step(simUv.y, 1.0);
        vec2 texOff = vec2(1.4 / uWaterSimSize, 0.0);
        float simDepth = texture2D(uWaterMap, clamp(simUv, 0.0, 1.0)).r * 3.5 * inSim;
        float simBank = max(
          max(texture2D(uWaterMap, clamp(simUv + texOff.xy, 0.0, 1.0)).r, texture2D(uWaterMap, clamp(simUv - texOff.xy, 0.0, 1.0)).r),
          max(texture2D(uWaterMap, clamp(simUv + texOff.yx, 0.0, 1.0)).r, texture2D(uWaterMap, clamp(simUv - texOff.yx, 0.0, 1.0)).r)
        ) * 3.5 * inSim;

        // Coastal wet sand / pebble seabed near sea edge
        if (vWaterDepth > -0.65) {
          float shoreMask = smoothstep(-0.65, 0.35, vWaterDepth);
          vec3 sandCol = mix(vec3(0.76, 0.69, 0.51), vec3(0.36, 0.52, 0.58), smoothstep(0.0, 2.5, vWaterDepth));
          surface = mix(surface, sandCol * (0.72 + 0.28 * cel), shoreMask * (1.0 - cliffMask * 0.5));
        }

        // Lush water-contact darkening wherever water touches grass, banks, or riverbeds!
        float bankSoak = max(
          smoothstep(0.015, 0.24, max(simDepth, simBank * 0.85)),
          smoothstep(-0.75, 0.15, vWaterDepth)
        );
        if (bankSoak > 0.01) {
          vec3 dampTint = surface * vec3(0.56, 0.66, 0.62);
          surface = mix(surface, dampTint, bankSoak * 0.72);
        }

        // Animated UNDERWATER CAUSTICS strictly below water surface (y < waterY)
        float submergedDepth = max(vWaterDepth, simDepth);
        if (submergedDepth > 0.02) {
          float cWeb = causticPattern(vWorldPos.xz * 1.25, uTime);
          float depthFade = smoothstep(0.025, 0.20, submergedDepth) * exp(-submergedDepth * 0.38);
          vec3 causticCol = mix(vec3(0.46, 0.90, 0.96), uSunColor, 0.36);
          surface += causticCol * cWeb * depthFade * (0.58 + 0.42 * cShadow);
        }

        // Balanced sky-bounce ambient lighting (rich shadows, crisp sunlit hills!)
        vec3 ambientTint = computeLuminousAmbient(uSkyHorizon, uShadowTint, uSunColor, cel, uLowSunWarmth);
        surface *= ambientTint;

        // Gentle grazing sunlit rim along hill crests when sun is low
        float hillRim = pow(1.0 - max(dot(N, V), 0.0), 3.4) * max(dot(N, L) + 0.25, 0.0);
        surface += uSunColor * hillRim * (0.04 + uLowSunWarmth * 0.10) * cShadow;

        float puddleNoise = smoothstep(0.52, 0.68, fbm2(vWorldPos.xz * 0.32 + vec2(5.1, -2.4)));
        float puddleMask = clamp(pathEdge * puddleNoise * 1.1 + cliffMask * 0.65 + vDigMask * 0.5 + bankSoak * 0.7, 0.0, 1.0);
        surface = applyWetSheen(surface, N, L, V, uSkyHorizon, uSunColor, max(uWetness, bankSoak * 0.45), puddleMask, uLightningPos, vWorldPos, uLightningFlash);
        surface = applyLightningIllum(surface, vWorldPos, N, V, uLightningPos, uLightningFlash);
        surface = applyAerialFog(surface, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);

        surface = applyShaderBreakdown(surface, rawLight, cel, cShadow, N, uDebugMode);
        gl_FragColor = vec4(surface, 1.0);
      }
    `,
  });
}

/**
 * Seamless Painterly Swaying Meadow Grass Tuft Shader (Matches Images 1, 2, 3, & 4 "GRASS TUTORIAL"):
 * - Crossed 3D curved tuft geometry (NOT bumpy bush domes!) with feathered 5-blade botanical brush strokes
 * - 100% color-matched to the painted meadow terrain underneath via shared evaluateMeadowPaint()
 * - Rolling directional wind-wave sway & subtle sunlit wave-crest shimmer for lively 3D dimension
 * - Dynamically darkens into deep wet emerald wherever flowing streams, ponds, or cove water touch it!
 */
export function createGrassMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uShadowTint: u.uShadowTint,
      uGrassSunTint: u.uGrassSunTint,
      uGrassShadowTint: u.uGrassShadowTint,
      uWindStrength: u.uWindStrength,
      uCelBands: u.uCelBands,
      uCloudShadowDepth: u.uCloudShadowDepth,
      uBrushDetail: u.uBrushDetail,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uWetness: u.uWetness,
      uWaterMap: u.uWaterMap,
      uWaterSimSize: u.uWaterSimSize,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindStrength;
      uniform float uLightningFlash;

      attribute float aTuftSeed;
      attribute vec3 aGroundNormal;

      varying vec2 vUv;
      varying float vSeed;
      varying vec3 vWorldPos;
      varying vec2 vRootXZ;
      varying vec3 vGroundNormal;
      varying float vWindWave;
      varying vec3 vTint;

      void main() {
        vUv = uv;
        vSeed = aTuftSeed;
        vGroundNormal = normalize(aGroundNormal);
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif

        vec4 rootW = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vRootXZ = rootW.xz;

        // Rolling hillside wind gusts traveling diagonally across the meadow!
        float gustSpeed = 1.65 + uWindStrength * 2.4;
        float waveA = sin(rootW.x * 0.16 + rootW.z * 0.13 - uTime * gustSpeed);
        float waveB = cos(rootW.x * 0.34 - rootW.z * 0.25 - uTime * (gustSpeed * 1.28) + aTuftSeed * 6.28);
        float windAmt = (waveA * 0.68 + waveB * 0.32);
        vWindWave = waveA * 0.5 + 0.5;

        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        float bend = uv.y * uv.y;
        float amp = 0.12 + uWindStrength * 0.34 + uLightningFlash * 0.14;
        wp.x += windAmt * amp * bend;
        wp.z += windAmt * amp * 0.62 * bend;
        // Slight realistic arc dip when blades bend strongly in wind
        wp.y -= abs(windAmt) * amp * 0.18 * bend;

        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uShadowTint;
      uniform vec3 uGrassSunTint;
      uniform vec3 uGrassShadowTint;
      uniform float uWindStrength;
      uniform float uCelBands;
      uniform float uCloudShadowDepth;
      uniform float uBrushDetail;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uWetness;
      uniform sampler2D uWaterMap;
      uniform float uWaterSimSize;
      uniform float uDebugMode;

      varying vec2 vUv;
      varying float vSeed;
      varying vec3 vWorldPos;
      varying vec2 vRootXZ;
      varying vec3 vGroundNormal;
      varying float vWindWave;
      varying vec3 vTint;

      ${GLSL_NOISE_HELPERS}

      // Single graceful curved painterly grass blade stroke (Image 4 & Ghibli meadow tuft style)
      float bladeStroke(vec2 uv, float baseX, float lean, float widthBase, float heightMax) {
        float hNorm = uv.y / max(heightMax, 0.1);
        if (hNorm < 0.0 || hNorm > 1.0) return 0.0;
        float center = baseX + lean * hNorm * hNorm;
        // Soft curved botanical taper: fuller base, gracefully curving feathery tip
        float halfW = widthBase * pow(1.0 - hNorm, 0.72);
        float dist = abs(uv.x - center);
        return 1.0 - smoothstep(halfW * 0.65, halfW, dist);
      }

      void main() {
        float flip = vSeed > 0.5 ? 1.0 : -1.0;
        vec2 uv = vec2(flip > 0.0 ? vUv.x : (1.0 - vUv.x), vUv.y);
        float s1 = sin(vSeed * 19.3) * 0.05;
        float s2 = cos(vSeed * 31.7) * 0.04;

        // 5 organically fanning painted grass-leaf strokes per card (feathered silhouette, NOT round dome or rigid spike!)
        float mask = 0.0;
        mask = max(mask, bladeStroke(uv, 0.24 + s1, -0.18, 0.115, 0.76 + s2));
        mask = max(mask, bladeStroke(uv, 0.37, -0.09 + s2, 0.125, 0.90));
        mask = max(mask, bladeStroke(uv, 0.50 + s2, 0.03 + s1, 0.130, 0.98));
        mask = max(mask, bladeStroke(uv, 0.64, 0.12 - s1, 0.120, 0.86 - s2));
        mask = max(mask, bladeStroke(uv, 0.77 - s1, 0.20, 0.110, 0.72 + s1));
        // Subtle painted brush jitter along blade margins
        float brushGrain = fbm2(vec2(uv.x * 7.5 + vSeed * 4.2, uv.y * 4.5));
        if (mask + (brushGrain - 0.5) * 0.14 < 0.44 || uv.y < 0.01) discard;

        vec3 N = normalize(vGroundNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        // Evaluate the EXACT SAME meadow paint color as the terrain directly beneath this tuft!
        float rawLight;
        float cel;
        float cShadow;
        vec3 groundPaint = evaluateMeadowPaint(
          vRootXZ,
          N,
          L,
          uTime,
          uCloudShadowDepth,
          uBrushDetail,
          uCelBands,
          uLowSunWarmth,
          uGrassSunTint,
          uGrassShadowTint,
          uShadowTint,
          rawLight,
          cel,
          cShadow
        );

        // Seamless base blend (uv.y = 0..0.28 matches terrain 100%), gently lifting toward sunlit painterly tips for 3D dimension!
        float tipFactor = smoothstep(0.18, 0.95, uv.y);
        vec3 sunlitTip = mix(groundPaint * 1.08, mix(uGrassSunTint, vec3(0.86, 0.94, 0.52), 0.24), 0.34 * cel);
        vec3 col = mix(groundPaint, sunlitTip, tipFactor * 0.85);
        // Subtle painterly bristle shading & delicate per-tuft hue variation
        col *= mix(0.95, 1.06, brushGrain * uBrushDetail);
        col *= mix(vec3(1.0), vTint, tipFactor * 0.45);

        // Shimmering rolling wind-wave highlight across sunlit meadow crests!
        float waveSheen = smoothstep(0.45, 0.95, vWindWave) * tipFactor * (0.06 + uWindStrength * 0.09) * cel * cShadow;
        col += mix(uGrassSunTint, uSunColor, 0.38) * waveSheen;

        // LIVE WATER-CONTACT DARKENING: streams, filled ponds (4-tap bank soak), and cove shore
        vec2 simUv = (vRootXZ + vec2(uWaterSimSize * 0.5)) / uWaterSimSize;
        float inSim = step(0.0, simUv.x) * step(simUv.x, 1.0) * step(0.0, simUv.y) * step(simUv.y, 1.0);
        vec2 texOff = vec2(1.5 / uWaterSimSize, 0.0);
        float dCenter = texture2D(uWaterMap, clamp(simUv, 0.0, 1.0)).r * 3.5 * inSim;
        float dAround = max(
          max(texture2D(uWaterMap, clamp(simUv + texOff.xy, 0.0, 1.0)).r, texture2D(uWaterMap, clamp(simUv - texOff.xy, 0.0, 1.0)).r),
          max(texture2D(uWaterMap, clamp(simUv + texOff.yx, 0.0, 1.0)).r, texture2D(uWaterMap, clamp(simUv - texOff.yx, 0.0, 1.0)).r)
        ) * 3.5 * inSim;
        float coastTouch = smoothstep(-2.45, -3.55, vWorldPos.y);
        float waterTouch = clamp(max(smoothstep(0.012, 0.18, max(dCenter, dAround * 0.85)), coastTouch), 0.0, 1.0);

        if (waterTouch > 0.01) {
          vec3 wetDarkGrass = col * vec3(0.46, 0.58, 0.55);
          col = mix(col, wetDarkGrass, waterTouch * 0.80);
        }

        // Exact same ambient tint as terrain so roots never pop darker or brighter than the hillside!
        vec3 ambientTint = computeLuminousAmbient(uSkyHorizon, uShadowTint, uSunColor, cel, uLowSunWarmth);
        col *= ambientTint;

        // Soft sunlit backlit translucency along feathery grass tips
        float backLit = pow(max(dot(-V, L), 0.0), 3.0) * tipFactor * (1.0 - waterTouch * 0.6);
        col += uSunColor * backLit * (0.14 + uLowSunWarmth * 0.16) * cShadow;

        col = applyLightningIllum(col, vWorldPos, N, V, uLightningPos, uLightningFlash);
        col = applyAerialFog(col, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        col = applyShaderBreakdown(col, rawLight, cel, cShadow, N, uDebugMode);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Clean wind-swaying wildflower blossom shader for instanced meadow flowers.
 */
export function createWildflowerMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uShadowTint: u.uShadowTint,
      uWindStrength: u.uWindStrength,
      uCelBands: u.uCelBands,
      uCloudShadowDepth: u.uCloudShadowDepth,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindStrength;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vTint;

      void main() {
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif
        vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sway = sin(uTime * (2.0 + uWindStrength * 2.2) + base.x * 0.5 + base.z * 0.4) * (0.04 + uWindStrength * 0.12);
        vec3 pos = position;
        pos.x += sway;
        vec4 wp = modelMatrix * instanceMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uShadowTint;
      uniform float uCelBands;
      uniform float uCloudShadowDepth;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uDebugMode;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vTint;

      ${GLSL_NOISE_HELPERS}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float cShadow = cloudShadowMask(vWorldPos.xz, uTime, uCloudShadowDepth);
        float ndl = clamp(dot(N, L) * 0.55 + 0.45, 0.0, 1.0);
        float cel = celQuantize(ndl * cShadow, uCelBands);
        vec3 col = vTint * mix(0.68, 1.02, cel);
        col *= computeLuminousAmbient(uSkyHorizon, uShadowTint, uSunColor, cel, uLowSunWarmth);
        col = applyLightningIllum(col, vWorldPos, N, V, uLightningPos, uLightningFlash);
        col = applyAerialFog(col, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        col = applyShaderBreakdown(col, ndl, cel, cShadow, N, uDebugMode);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Seamless Ghibli canopy core shader with unified crown normals,
 * Subsurface Scattering translucency (Rule #6), and luminous violet shadows.
 */
export function createFoliageMaterial(
  u: SharedShaderUniforms,
  palette: { sun: string; mid: string; shadow: string }
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uShadowTint: u.uShadowTint,
      uWindStrength: u.uWindStrength,
      uCelBands: u.uCelBands,
      uOutlineStrength: u.uOutlineStrength,
      uCloudShadowDepth: u.uCloudShadowDepth,
      uBrushDetail: u.uBrushDetail,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uWetness: u.uWetness,
      uDebugMode: u.uDebugMode,
      uLeafSun: { value: new THREE.Color(palette.sun) },
      uLeafMid: { value: new THREE.Color(palette.mid) },
      uLeafShadow: { value: new THREE.Color(palette.shadow) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindStrength;

      attribute vec3 aCrownCenter;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vTint;

      void main() {
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif

        vec4 instOrigin = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec3 pos = position;

        float flutter = sin(uTime * (2.0 + uWindStrength * 1.8) + instOrigin.x * 0.65 + instOrigin.z * 0.45 + pos.y * 1.8);
        pos.x += flutter * (0.03 + uWindStrength * 0.11);
        pos.y += cos(uTime * 1.7 + instOrigin.z * 0.8) * (0.015 + uWindStrength * 0.05);

        vec4 wp = modelMatrix * instanceMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;

        mat3 normMat = mat3(modelMatrix) * mat3(instanceMatrix);
        vec3 localN = normalize(normMat * normal);
        vec3 crownDelta = wp.xyz - aCrownCenter;
        vec3 crownN = length(crownDelta) > 0.001 ? normalize(crownDelta + vec3(0.0, 0.45, 0.0)) : localN;
        vWorldNormal = normalize(mix(localN, crownN, 0.8));

        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uShadowTint;
      uniform float uCelBands;
      uniform float uOutlineStrength;
      uniform float uCloudShadowDepth;
      uniform float uBrushDetail;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uWetness;
      uniform float uDebugMode;
      uniform vec3 uLeafSun;
      uniform vec3 uLeafMid;
      uniform vec3 uLeafShadow;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vTint;

      ${GLSL_NOISE_HELPERS}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float dapple = fbm2(vWorldPos.xy * 0.95 + vWorldPos.zy * 0.85);
        float cShadow = cloudShadowMask(vWorldPos.xz, uTime, uCloudShadowDepth);
        float ndl = dot(N, L) * 0.48 + 0.52;
        float topBias = clamp(N.y * 0.35 + 0.58, 0.0, 1.0);
        float lightVal = clamp(ndl * 0.74 * cShadow + topBias * 0.26 + (dapple - 0.5) * 0.22 * uBrushDetail, 0.0, 1.0);
        float cel = celQuantize(lightVal, uCelBands);

        // Luminous emerald-violet shadow base (never crushed black!)
        vec3 violetLeafShadow = mix(uLeafShadow, uShadowTint, 0.36);
        vec3 col = mix(violetLeafShadow, uLeafMid, smoothstep(0.10, 0.52, cel));
        col = mix(col, uLeafSun, smoothstep(0.54, 0.88, cel));
        col *= vTint;

        float rim = pow(1.0 - max(dot(N, V), 0.0), 2.3);
        float topMask = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);

        // Subsurface Scattering (SSS) backlit glowing canopy translucency (Realism Rule #6)
        float sss = pow(max(dot(-V, L), 0.0), 2.6) * (0.45 + 0.55 * rim);
        col += mix(uLeafSun, uSunColor, 0.55) * sss * (0.30 + uLowSunWarmth * 0.28) * cShadow;

        // Fresnel sunlit rim light (Realism Rule #9)
        col += uSunColor * rim * topMask * (0.24 + uLowSunWarmth * 0.14) * cShadow;
        col += vec3(0.76, 0.88, 1.0) * uWetness * rim * 0.2;

        float softContour = smoothstep(0.70, 0.94, rim) * uOutlineStrength * 0.24;
        col = mix(col, mix(violetLeafShadow, uShadowTint, 0.48), softContour);

        vec3 ambientTint = computeLuminousAmbient(uSkyHorizon, uShadowTint, uSunColor, cel, uLowSunWarmth);
        col *= ambientTint;
        col = applyLightningIllum(col, vWorldPos, N, V, uLightningPos, uLightningFlash);
        col = applyAerialFog(col, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        col = applyShaderBreakdown(col, lightVal, cel, cShadow, N, uDebugMode);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * True camera-aligned spherical billboard painterly foliage tuft shader
 * with Subsurface Scattering translucency & low-sun sky-bounce fill.
 */
export function createLeafCardMaterial(
  u: SharedShaderUniforms,
  palette: { sun: string; mid: string; shadow: string }
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uShadowTint: u.uShadowTint,
      uWindStrength: u.uWindStrength,
      uCelBands: u.uCelBands,
      uOutlineStrength: u.uOutlineStrength,
      uCloudShadowDepth: u.uCloudShadowDepth,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uDebugMode: u.uDebugMode,
      uLeafSun: { value: new THREE.Color(palette.sun) },
      uLeafMid: { value: new THREE.Color(palette.mid) },
      uLeafShadow: { value: new THREE.Color(palette.shadow) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindStrength;

      attribute vec3 aCrownCenter;
      attribute float aBillboardScale;
      attribute float aBillboardRot;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vTint;

      void main() {
        vUv = uv;
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif

        vec3 centerWorld = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sway = sin(uTime * (2.1 + uWindStrength * 2.0) + centerWorld.x * 0.7 + centerWorld.z * 0.55);
        centerWorld.x += sway * (0.04 + uWindStrength * 0.12);
        centerWorld.y += cos(uTime * 1.8 + centerWorld.z * 0.9) * (0.02 + uWindStrength * 0.05);

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

        float c = cos(aBillboardRot + sway * 0.08);
        float s = sin(aBillboardRot + sway * 0.08);
        vec2 rotated = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * aBillboardScale;

        vec3 wp = centerWorld + camRight * rotated.x + camUp * rotated.y;
        vWorldPos = wp;

        vec3 crownDelta = wp - aCrownCenter;
        vWorldNormal = length(crownDelta) > 0.001 ? normalize(crownDelta + vec3(0.0, 0.45, 0.0)) : vec3(0.0, 1.0, 0.0);

        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uShadowTint;
      uniform float uCelBands;
      uniform float uOutlineStrength;
      uniform float uCloudShadowDepth;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uDebugMode;
      uniform vec3 uLeafSun;
      uniform vec3 uLeafMid;
      uniform vec3 uLeafShadow;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vTint;

      ${GLSL_NOISE_HELPERS}

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r0 = length(p - vec2(0.0, 0.06));
        float r1 = length((p - vec2(-0.36, -0.06)) * vec2(1.08, 1.05));
        float r2 = length((p - vec2(0.36, -0.04)) * vec2(1.08, 1.05));
        float r3 = length((p - vec2(-0.2, 0.36)) * vec2(1.08, 1.1));
        float r4 = length((p - vec2(0.22, 0.34)) * vec2(1.08, 1.1));
        float shape = min(r0, min(min(r1, r2), min(r3, r4)));
        float edgeJitter = (vnoise(vUv * 9.0) - 0.5) * 0.12;
        float d = shape + edgeJitter;
        if (d > 0.54) discard;

        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float dapple = fbm2(vWorldPos.xy * 0.95 + vWorldPos.zy * 0.85);
        float cShadow = cloudShadowMask(vWorldPos.xz, uTime, uCloudShadowDepth);
        float ndl = dot(N, L) * 0.48 + 0.52;
        float topBias = clamp(N.y * 0.35 + 0.58, 0.0, 1.0);
        float rawLight = clamp(ndl * 0.74 * cShadow + topBias * 0.26 + (dapple - 0.5) * 0.18, 0.0, 1.0);
        float cel = celQuantize(rawLight, uCelBands);

        vec3 violetLeafShadow = mix(uLeafShadow, uShadowTint, 0.36);
        vec3 col = mix(violetLeafShadow, uLeafMid, smoothstep(0.10, 0.52, cel));
        col = mix(col, uLeafSun, smoothstep(0.54, 0.88, cel));
        col *= vTint;

        // Backlit SSS glow through thin outer leaf tufts (Realism Rule #6)
        float sss = pow(max(dot(-V, L), 0.0), 2.5);
        col += mix(uLeafSun, uSunColor, 0.55) * sss * (0.34 + uLowSunWarmth * 0.28) * cShadow;

        vec3 ambientTint = computeLuminousAmbient(uSkyHorizon, uShadowTint, uSunColor, cel, uLowSunWarmth);
        col *= ambientTint;
        col = applyLightningIllum(col, vWorldPos, N, V, uLightningPos, uLightningFlash);
        col = applyAerialFog(col, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        col = applyShaderBreakdown(col, rawLight, cel, cShadow, N, uDebugMode);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

export type StylizedSurfaceType =
  | 'default'
  | 'plaster'
  | 'timber'
  | 'stone'
  | 'shingle'
  | 'bark'
  | 'rock'
  | 'metal';

const SURFACE_TYPE_INDEX: Record<StylizedSurfaceType, number> = {
  default: 0,
  plaster: 1,
  timber: 2,
  stone: 3,
  shingle: 4,
  bark: 5,
  rock: 6,
  metal: 7,
};

export interface StylizedMaterialOptions {
  baseColor: string;
  shadowColor: string;
  highlightColor?: string;
  chipColor?: string;
  chipAmount?: number;
  mossTop?: boolean;
  emissiveWarm?: boolean;
  doubleSide?: boolean;
  roughness?: number; // 0.2..0.95 (Realism Rule #3 roughness separation)
  surfaceType?: StylizedSurfaceType;
}

export function createStylizedObjectMaterial(
  u: SharedShaderUniforms,
  opts: StylizedMaterialOptions
): THREE.ShaderMaterial {
  const surfaceIndex = SURFACE_TYPE_INDEX[opts.surfaceType ?? 'default'];
  return new THREE.ShaderMaterial({
    side: opts.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uShadowTint: u.uShadowTint,
      uCelBands: u.uCelBands,
      uOutlineStrength: u.uOutlineStrength,
      uCloudShadowDepth: u.uCloudShadowDepth,
      uBrushDetail: u.uBrushDetail,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uWindowGlow: u.uWindowGlow,
      uWetness: u.uWetness,
      uDebugMode: u.uDebugMode,
      uBaseColor: { value: new THREE.Color(opts.baseColor) },
      uShadowColor: { value: new THREE.Color(opts.shadowColor) },
      uHighlightColor: {
        value: new THREE.Color(opts.highlightColor ?? opts.baseColor),
      },
      uChipColor: { value: new THREE.Color(opts.chipColor ?? '#e9dfd2') },
      uChipAmount: { value: opts.chipAmount ?? 0.0 },
      uMossTop: { value: opts.mossTop ? 1.0 : 0.0 },
      uEmissiveWarm: { value: opts.emissiveWarm ? 1.0 : 0.0 },
      uRoughness: { value: opts.roughness ?? 0.82 },
      uSurfaceType: { value: surfaceIndex },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;

      void main() {
        vLocalPos = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uShadowTint;
      uniform float uCelBands;
      uniform float uOutlineStrength;
      uniform float uCloudShadowDepth;
      uniform float uBrushDetail;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uWindowGlow;
      uniform float uWetness;
      uniform float uDebugMode;

      uniform vec3 uBaseColor;
      uniform vec3 uShadowColor;
      uniform vec3 uHighlightColor;
      uniform vec3 uChipColor;
      uniform float uChipAmount;
      uniform float uMossTop;
      uniform float uEmissiveWarm;
      uniform float uRoughness;
      uniform float uSurfaceType;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;

      ${GLSL_NOISE_HELPERS}

      void main() {
        vec3 baseN = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        // Keep diffuse cel terminator clean on architectural walls; apply micro-normal relief to grain & specular!
        vec3 N = perturbMicroNormal(baseN, vWorldPos, 2.2, 0.09 * uBrushDetail);

        // Triplanar-friendly wall/roof coordinates for crisp hand-painted surface textures
        vec2 triUv = abs(baseN.y) > 0.65
          ? vWorldPos.xz
          : (abs(baseN.x) > 0.55 ? vWorldPos.zy : vWorldPos.xy);

        float strokeA = fbm2(vWorldPos.xy * 0.68 + vWorldPos.zy * 0.45);
        float strokeB = fbm2(vWorldPos.xz * 1.1 + vec2(3.7, 9.2));
        float brush = mix(strokeA, strokeB, abs(baseN.y));
        float microGrain = vnoise(triUv * 4.2);

        float cShadow = cloudShadowMask(vWorldPos.xz, uTime, uCloudShadowDepth);
        float sunWrap = mix(0.46, 0.56, uLowSunWarmth);
        float ndl = clamp(dot(baseN, L) * (1.0 - sunWrap) + sunWrap, 0.0, 1.0);
        float lightVal = clamp(ndl * cShadow + (brush - 0.5) * 0.06 * uBrushDetail, 0.0, 1.0);
        float cel = celQuantize(lightVal, uCelBands);

        vec3 base = uBaseColor * (0.94 + microGrain * 0.12 * uBrushDetail);
        float texCrevice = 1.0;

        // Rich procedural hand-painted textures per architectural/natural material (Image 1, 3, 5 fidelity!)
        if (uSurfaceType > 0.5 && uSurfaceType < 1.5) {
          // 1: Hand-troweled Plaster / Stucco with subtle washes & hairline cracks
          float trowel = fbm2(triUv * 0.55 + vec2(1.4, -0.9));
          float fineStucco = fbm2(triUv * 3.1);
          float crackLine = 1.0 - smoothstep(0.0, 0.032, abs(fbm2(triUv * 1.45 + vec2(7.1, 2.3)) - 0.5));
          base = mix(base * 0.92, uHighlightColor, smoothstep(0.38, 0.72, trowel) * 0.44 * uBrushDetail);
          base *= 0.95 + fineStucco * 0.10 * uBrushDetail;
          texCrevice *= (1.0 - crackLine * 0.18 * uBrushDetail);
        } else if (uSurfaceType > 1.5 && uSurfaceType < 2.5) {
          // 2: Oak Timber with elongated fibrous wood grain, plank joints & subtle knots
          float grainWarp = fbm2(triUv * vec2(1.2, 0.45)) * 1.6;
          float fibers = sin((triUv.x * 10.5 + triUv.y * 2.2 + grainWarp * 3.8)) * 0.5 + 0.5;
          float fineFibers = vnoise(vec2(triUv.x * 16.0, triUv.y * 2.5));
          float plankGap = smoothstep(0.95, 0.99, abs(sin(triUv.x * 5.2)));
          base = mix(base * 0.86, uHighlightColor * 0.96, (fibers * 0.65 + fineFibers * 0.35) * 0.42 * uBrushDetail);
          texCrevice *= (1.0 - plankGap * 0.24 * uBrushDetail);
        } else if (uSurfaceType > 2.5 && uSurfaceType < 3.5) {
          // 3: Carved Cobblestone / Ashlar Masonry blocks with mortar lines & hue variation
          vec2 st = triUv * vec2(1.55, 2.35);
          float rowId = floor(st.y);
          st.x += mod(rowId, 2.0) * 0.5;
          vec2 cell = floor(st);
          vec2 f = fract(st);
          float mortar = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y));
          float mortarLine = 1.0 - smoothstep(0.035, 0.095, mortar);
          float blockTone = hash21(cell + vec2(3.1, 7.4));
          vec3 stoneShift = mix(base * 0.84, mix(uHighlightColor, base * 1.12, 0.5), blockTone);
          base = mix(base, stoneShift, 0.68 * uBrushDetail);
          texCrevice *= (1.0 - mortarLine * 0.36 * uBrushDetail);
        } else if (uSurfaceType > 3.5 && uSurfaceType < 4.5) {
          // 4: Layered Stylized Roof Shingles with staggered lap shadows & mossy patina
          vec2 sh = triUv * vec2(2.4, 3.1);
          float rId = floor(sh.y);
          sh.x += mod(rId, 2.0) * 0.5;
          vec2 sc = floor(sh);
          vec2 sf = fract(sh);
          float tileTone = hash21(sc + vec2(11.2, 4.7));
          float lapShadow = smoothstep(0.0, 0.24, sf.y);
          float sideGap = smoothstep(0.03, 0.08, min(sf.x, 1.0 - sf.x));
          vec3 tileCol = mix(base * 0.85, mix(uHighlightColor, base * 1.10, 0.45), tileTone);
          base = mix(base, tileCol, 0.62 * uBrushDetail);
          texCrevice *= mix(0.76, 1.0, lapShadow * sideGap);
        } else if (uSurfaceType > 4.5 && uSurfaceType < 5.5) {
          // 5: Furrowed Oak Tree Bark with vertical fissures & warm sunlit ridge bevels
          float warp = fbm2(vWorldPos.xy * 1.1 + vWorldPos.zy * 1.1);
          float furrow = sin((vWorldPos.x + vWorldPos.z) * 11.5 + warp * 5.2) * 0.5 + 0.5;
          float barkRidge = smoothstep(0.28, 0.74, furrow);
          base = mix(base * 0.76, uHighlightColor * 0.94, barkRidge * 0.56 * uBrushDetail);
          texCrevice *= mix(0.80, 1.02, barkRidge);
        } else if (uSurfaceType > 5.5 && uSurfaceType < 6.5) {
          // 6: Faceted Anime Rock / Boulder with chiseled mineral strata & lichen speckles
          float strata = fbm2(vec2(triUv.x * 0.85, triUv.y * 1.65));
          float chiseled = celQuantize(strata, 3.0);
          float lichen = smoothstep(0.76, 0.88, vnoise(triUv * 5.2 + vec2(2.3, 6.1)));
          base = mix(base * 0.86, uHighlightColor * 0.98, chiseled * 0.52 * uBrushDetail);
          base = mix(base, vec3(0.56, 0.72, 0.48), lichen * 0.34 * uBrushDetail);
          texCrevice *= mix(0.84, 1.02, smoothstep(0.22, 0.68, strata));
        }

        if (uChipAmount > 0.01) {
          vec2 wallUv = abs(baseN.x) > 0.5 ? vWorldPos.zy : vWorldPos.xy;
          float plasterMottle = fbm2(wallUv * 0.42 + vec2(2.3, 1.1));
          base = mix(base * 0.94, uHighlightColor, smoothstep(0.42, 0.72, plasterMottle) * 0.44);
          float chipNoise = fbm2(wallUv * 0.85 + vec2(4.2, -1.8));
          float chipDetail = vnoise(wallUv * 2.4);
          float chipMask = smoothstep(0.75 - uChipAmount * 0.09, 0.79 - uChipAmount * 0.09, chipNoise * 0.78 + chipDetail * 0.22);
          base = mix(base, uChipColor, chipMask * 0.80);
        }

        if (uMossTop > 0.5) {
          float mossPatch = fbm2(vWorldPos.xz * 0.85 + vec2(1.7, -3.1));
          float mossMask = smoothstep(0.56, 0.80, baseN.y + (mossPatch - 0.5) * 0.36);
          base = mix(base, vec3(0.46, 0.74, 0.34), mossMask * 0.72);
        }

        // Luminous painterly violet-indigo shadows instead of crushed black (brighter warm bounce on walls!)
        vec3 violetShadow = mix(uShadowColor, mix(uShadowTint, base, 0.28), 0.38);
        vec3 col = mix(violetShadow, base, smoothstep(0.08, 0.46, cel));
        col = mix(col, mix(base, uHighlightColor, 0.52) * 1.12, smoothstep(0.62, 0.92, cel));
        col *= texCrevice;

        // Subtle roughness-driven specular highlight (Rule #3: matte rock vs timber vs metal)
        float specTight = mix(56.0, 10.0, clamp(uRoughness, 0.15, 0.95));
        float specAmp = (1.0 - clamp(uRoughness, 0.15, 0.95)) * 0.38;
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(N, H), 0.0), specTight) * specAmp * cShadow;
        col += uSunColor * spec;

        // Soft crevice/ground-contact Ambient Occlusion in violet-indigo (Rule #4)
        float contactAO = mix(0.86, 1.0, smoothstep(-0.35, 0.85, vLocalPos.y));
        col = mix(col * violetShadow * 1.15, col, contactAO);

        // Crisp Fresnel rim light separating silhouettes cleanly (Rule #9)
        float rim = pow(1.0 - max(dot(N, V), 0.0), 2.7);
        float sunRimMask = clamp(dot(N, L) * 0.5 + 0.6, 0.0, 1.0);
        col += mix(uSkyHorizon, uSunColor, 0.6) * rim * sunRimMask * (0.12 + uLowSunWarmth * 0.14) * cShadow;

        // Crisp plum-violet anime ink contour on grazing edges
        float inkEdge = smoothstep(0.62, 0.88, rim) * uOutlineStrength * 0.44;
        col = mix(col, mix(violetShadow, uShadowTint, 0.52) * 0.74, inkEdge);

        if (uEmissiveWarm > 0.5) {
          float glowStrength = 0.45 + uWindowGlow * 1.55 + uLowSunWarmth * 0.45;
          vec3 glow = vec3(1.0, 0.86, 0.52) * glowStrength;
          col = mix(col, glow, clamp(0.45 + uWindowGlow * 0.55, 0.0, 1.0));
        } else {
          vec3 ambientTint = computeLuminousAmbient(uSkyHorizon, uShadowTint, uSunColor, cel, uLowSunWarmth);
          col *= ambientTint;
          col = applyWetSheen(col, N, L, V, uSkyHorizon, uSunColor, uWetness, 0.75, uLightningPos, vWorldPos, uLightningFlash);
        }

        col = applyLightningIllum(col, vWorldPos, N, V, uLightningPos, uLightningFlash);
        col = applyAerialFog(col, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        col = applyShaderBreakdown(col, lightVal, cel, cShadow, N, uDebugMode);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Crisp inverted-hull anime ink outline material tinted deep plum-violet rather than black.
 */
export function createInkOutlineMaterial(
  u: SharedShaderUniforms,
  baseThickness = 0.05
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uOutlineStrength: u.uOutlineStrength,
      uShadowTint: u.uShadowTint,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uLightningFlash: u.uLightningFlash,
      uDebugMode: u.uDebugMode,
      uThickness: { value: baseThickness },
    },
    vertexShader: /* glsl */ `
      uniform float uOutlineStrength;
      uniform float uThickness;
      uniform float uDebugMode;
      varying vec3 vWorldPos;

      void main() {
        float outlineAmt = (uDebugMode > 0.5 && uDebugMode < 2.5) ? 0.0 : uOutlineStrength;
        vec3 extruded = position + normalize(normal) * (uThickness * outlineAmt);
        vec4 wp = modelMatrix * vec4(extruded, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOutlineStrength;
      uniform vec3 uShadowTint;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uLightningFlash;
      uniform float uDebugMode;
      varying vec3 vWorldPos;

      ${GLSL_NOISE_HELPERS}

      void main() {
        if (uOutlineStrength <= 0.02 || (uDebugMode > 0.5 && uDebugMode < 2.5)) discard;
        vec3 ink = mix(vec3(0.28, 0.22, 0.44), uShadowTint * 0.78, 0.58);
        ink = applyAerialFog(ink, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        gl_FragColor = vec4(ink, 1.0);
      }
    `,
  });
}

/**
 * Painterly Translucent Ghibli Water Shader:
 * - Rich cel-banded shallow turquoise -> deep cerulean water body (NOT chrome/plastic shiny!)
 * - Soft subtle Fresnel sky tint + delicate sparse anime sparkle flecks + painted ripple ribbons
 * - Dual-phase flowmap UV advection + crisp bank/obstacle/cascade whitewater foam + polygonOffset to prevent terrain clipping
 */
export function createWaterMaterial(
  u: SharedShaderUniforms,
  options: { flowing?: boolean } = {}
): THREE.ShaderMaterial {
  const isFlowing = Boolean(options.flowing);
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: !isFlowing,
    polygonOffset: isFlowing,
    polygonOffsetFactor: isFlowing ? -1 : 0,
    polygonOffsetUnits: isFlowing ? -1 : 0,
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyZenith: u.uSkyZenith,
      uSkyMid: u.uSkyMid,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uWaterShallow: u.uWaterShallow,
      uWaterDeep: u.uWaterDeep,
      uWindStrength: u.uWindStrength,
      uCelBands: u.uCelBands,
      uCloudShadowDepth: u.uCloudShadowDepth,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uDebugMode: u.uDebugMode,
      uIsFlowing: { value: isFlowing ? 1.0 : 0.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindStrength;
      uniform float uIsFlowing;
      attribute float aDepth;
      ${isFlowing ? 'attribute vec2 aFlowVel;\nattribute float aFlowFoam;' : ''}

      varying vec3 vWorldPos;
      varying float vDepth;
      varying float vWaveCrest;
      varying vec2 vFlowVel;
      varying float vFlowFoam;

      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        float swellSpeed = 1.4 + uWindStrength * 1.5;
        float w1 = sin(wp.x * 0.34 - uTime * swellSpeed + wp.z * 0.18);
        float w2 = cos(wp.z * 0.42 + uTime * (swellSpeed * 0.82) - wp.x * 0.16);
        float ampScale = uIsFlowing > 0.5 ? 0.022 : (0.07 + uWindStrength * 0.12);
        float amp = ampScale * smoothstep(0.0, 1.2, aDepth);
        wp.y += (w1 * 0.65 + w2 * 0.35) * amp;

        vWorldPos = wp.xyz;
        vDepth = aDepth;
        vWaveCrest = w1 * 0.5 + 0.5;
        ${
          isFlowing
            ? 'vFlowVel = aFlowVel;\nvFlowFoam = aFlowFoam;'
            : 'vFlowVel = vec2(0.0);\nvFlowFoam = 0.0;'
        }
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uWaterShallow;
      uniform vec3 uWaterDeep;
      uniform float uWindStrength;
      uniform float uCelBands;
      uniform float uCloudShadowDepth;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uDebugMode;
      uniform float uIsFlowing;

      varying vec3 vWorldPos;
      varying float vDepth;
      varying float vWaveCrest;
      varying vec2 vFlowVel;
      varying float vFlowFoam;

      ${GLSL_NOISE_HELPERS}

      // Soft painterly sky bounce (subtle matte-translucent feel, never chrome mirror!)
      vec3 sampleSoftSkyTint(vec3 R, vec3 L) {
        float h = clamp(R.y, 0.0, 1.0);
        vec3 sky = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.35, h));
        sky = mix(sky, uSkyZenith, smoothstep(0.24, 0.85, h));
        float sunSoft = pow(max(dot(R, L), 0.0), 36.0) * 0.16 + pow(max(dot(R, L), 0.0), 8.0) * 0.06;
        return sky + uSunColor * sunSoft;
      }

      void main() {
        float cutoff = uIsFlowing > 0.5 ? 0.008 : -0.15;
        if (vDepth < cutoff) discard;

        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float t = uTime * (0.60 + uWindStrength * 0.62);

        float speed = length(vFlowVel);
        float n1;
        float n2;
        float rippleFine;

        if (uIsFlowing > 0.5) {
          // Dual-phase flowmap UV advection so painted ripples visibly race downhill along (vx, vz)!
          float cycle = 1.35;
          float p0 = fract(uTime / cycle);
          float p1 = fract(uTime / cycle + 0.5);
          float blendPhase = abs(2.0 * p0 - 1.0);

          vec2 flowDir = vFlowVel * 0.88;
          vec2 uv0 = vWorldPos.xz * 0.58 - flowDir * p0 * cycle + vec2(t * 0.14, -t * 0.09);
          vec2 uv1 = vWorldPos.xz * 0.58 - flowDir * p1 * cycle + vec2(t * 0.14, -t * 0.09);

          n1 = mix(fbm2(uv0), fbm2(uv1), blendPhase);
          n2 = mix(fbm2(uv0 * 2.15 + vec2(4.2, -3.1)), fbm2(uv1 * 2.15 + vec2(4.2, -3.1)), blendPhase);
          rippleFine = mix(vnoise(uv0 * 4.8), vnoise(uv1 * 4.8), blendPhase);
        } else {
          n1 = fbm2(vWorldPos.xz * 0.24 + vec2(t * 0.22, -t * 0.16));
          n2 = fbm2(vWorldPos.xz * 0.56 - vec2(t * 0.28, t * 0.20));
          rippleFine = vnoise(vWorldPos.xz * 1.45 + vec2(t * 0.42, t * 0.26));
        }

        float depthScale = uIsFlowing > 0.5 ? 1.9 : 4.2;
        float depthNorm = clamp(vDepth / depthScale, 0.0, 1.0);
        float depthBand = mix(depthNorm, celQuantize(depthNorm + (n1 - 0.5) * 0.14, max(3.0, uCelBands)), 0.62);

        vec3 waterBody = mix(uWaterShallow, uWaterDeep, depthBand);

        // Shallow turquoise reef glow + hand-painted watercolor ripple bands!
        float shallowMask = 1.0 - smoothstep(0.12, 1.9, vDepth);
        float reefPatch = smoothstep(0.46, 0.66, n2);
        waterBody = mix(waterBody, mix(uWaterShallow, vec3(0.32, 0.82, 0.74), 0.5), reefPatch * shallowMask * 0.42);
        float paintedRibbon = smoothstep(0.56, 0.68, n1 * 0.55 + n2 * 0.45);
        waterBody = mix(waterBody, mix(waterBody, uWaterShallow * 1.12, 0.45), paintedRibbon * 0.34);

        // Gentle animated ripple normal (matte-translucent painterly surface)
        float normalStrength = uIsFlowing > 0.5 ? (0.24 + clamp(speed * 0.14, 0.0, 0.28)) : 0.20;
        vec3 waveNormal = normalize(vec3(
          (n1 - 0.5) * normalStrength + (rippleFine - 0.5) * 0.10,
          1.0,
          (n2 - 0.5) * normalStrength + (rippleFine - 0.5) * 0.10
        ));

        float cShadow = cloudShadowMask(vWorldPos.xz, uTime, uCloudShadowDepth);
        waterBody *= (0.80 + 0.20 * cShadow);

        // Soft, restrained Fresnel sky reflection (MAX 30% so water NEVER looks like shiny chrome/mirror!)
        vec3 reflDir = reflect(-V, waveNormal);
        vec3 skyRefl = sampleSoftSkyTint(reflDir, L);
        float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(waveNormal, V), 0.0), 4.2);
        vec3 seaCol = mix(waterBody, skyRefl, clamp(fresnel * 0.30, 0.03, 0.30));

        // Delicate sparse anime sun-glint flecks (subtle painterly sparkle, NOT huge bright glare!)
        vec3 H = normalize(L + V);
        float spec = pow(max(dot(waveNormal, H), 0.0), 72.0);
        float glintFleck = smoothstep(0.48, 0.72, spec) * smoothstep(0.52, 0.76, rippleFine);
        seaCol += uSunColor * (spec * 0.14 + glintFleck * 0.32) * cShadow;

        // Crisp stylized shoreline foam + flowing whitewater rapids / obstacle splash foam
        float wavePush = sin(vDepth * 5.2 - uTime * (2.2 + uWindStrength * 1.4) + n1 * 5.0);
        float shoreLineFoam = uIsFlowing > 0.5
          ? smoothstep(0.18, 0.045, vDepth + (n2 - 0.5) * 0.08) * smoothstep(0.010, 0.050, vDepth) * 0.52
          : smoothstep(0.62, 0.05, vDepth + (n2 - 0.5) * 0.34);
        float surfBand = uIsFlowing > 0.5
          ? 0.0
          : smoothstep(0.55, 0.85, wavePush) * smoothstep(2.1, 0.2, vDepth);
        float openWhitecap = smoothstep(0.76, 0.91, n2 * 0.65 + vWaveCrest * 0.45) * (0.14 + uWindStrength * 0.34);
        float rapidsFoam = clamp(vFlowFoam * (0.68 + 0.50 * n2) + smoothstep(0.85, 2.2, speed) * smoothstep(0.45, 0.78, rippleFine), 0.0, 1.0);
        float foam = clamp(max(max(shoreLineFoam, surfBand * 0.85), max(openWhitecap * 0.36, rapidsFoam * 0.92)), 0.0, 1.0);

        vec3 foamColor = mix(mix(uSkyHorizon, vec3(0.92, 0.97, 1.0), 0.55), vec3(0.97, 0.99, 1.0), 0.55 + 0.45 * cShadow);
        vec3 col = mix(seaCol, foamColor, foam);

        if (uLightningFlash > 0.001) {
          vec3 boltDir = normalize(uLightningPos - vWorldPos);
          vec3 Hbolt = normalize(boltDir + V);
          float lSpec = pow(max(dot(waveNormal, Hbolt), 0.0), 22.0);
          col += vec3(0.82, 0.94, 1.0) * uLightningFlash * (0.28 + lSpec * 0.95);
        }

        col = applyAerialFog(col, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        float distHorizon = length(vWorldPos.xz - cameraPosition.xz);
        float horizonFade = smoothstep(88.0, 178.0, distHorizon);
        col = mix(col, uFogColor, horizonFade);

        col = applyShaderBreakdown(col, clamp(dot(waveNormal, L) * 0.5 + 0.5, 0.0, 1.0), depthBand, cShadow, waveNormal, uDebugMode);

        // Crystal-clear shallow transparency lets submerged riverbed caustics & dark wet grass shine through!
        float alpha;
        if (uIsFlowing > 0.5) {
          float edgeFade = smoothstep(0.008, 0.088, vDepth);
          float bodyOp = mix(0.46, 0.84, smoothstep(0.05, 1.15, vDepth));
          alpha = edgeFade * clamp(bodyOp + fresnel * 0.14 + foam * 0.34, 0.0, 0.92);
        } else {
          float bodyOp = mix(0.56, 0.90, smoothstep(0.05, 1.8, vDepth));
          alpha = smoothstep(-0.08, 0.20, vDepth) * clamp(bodyOp + fresnel * 0.12 + foam * 0.28, 0.0, 0.94);
          alpha *= (1.0 - smoothstep(145.0, 195.0, distHorizon));
        }

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Volumetric Lighthouse Beacon Beam Shader:
 * - Smooth exponential axial fade from lantern lens outward (ZERO hard cone cutoff!)
 * - Soft view-angle Fresnel edge fade along cylinder/cone walls (ZERO hard geometric lines!)
 * - Faint drifting sea-mist shimmer & automatic glow boost at dusk/night/low-sun!
 */
export function createLighthouseBeamMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: u.uTime,
      uWindowGlow: u.uWindowGlow,
      uLowSunWarmth: u.uLowSunWarmth,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      varying float vAlong;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      void main() {
        // Cylinder/Cone built along +Z from 0 -> beamLen: uv.y runs 1 at apex -> 0 at far base
        vAlong = clamp(1.0 - uv.y, 0.0, 1.0);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindowGlow;
      uniform float uLowSunWarmth;
      uniform float uDebugMode;

      varying float vAlong;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      ${GLSL_NOISE_HELPERS}

      void main() {
        if (uDebugMode > 0.5) discard;
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        // Soft volumetric edge falloff: fades cleanly to 0 at silhouette edges!
        float edgeSoft = pow(abs(dot(N, V)), 1.65);
        // Smooth axial light decay: bright lens core -> seamless dissolve into air
        float axialFade = smoothstep(0.0, 0.07, vAlong) * pow(1.0 - vAlong, 2.15);
        float mistMotes = 0.86 + 0.14 * fbm2(vWorldPos.xz * 0.35 + vec2(uTime * 0.25, vWorldPos.y * 0.2));

        float intensity = 0.24 + uWindowGlow * 0.52 + uLowSunWarmth * 0.36;
        float alpha = edgeSoft * axialFade * mistMotes * intensity;
        if (alpha < 0.002) discard;

        vec3 coreCol = mix(vec3(1.0, 0.95, 0.76), vec3(1.0, 0.80, 0.46), vAlong);
        gl_FragColor = vec4(coreCol, alpha);
      }
    `,
  });
}

/**
 * Smooth camera-facing optical radial glow halo for lanterns & lighthouse core
 * (replaces flat crossed squares so glow fades smoothly to zero with zero edges!).
 */
export function createOpticalLanternGlowMaterial(
  u: SharedShaderUniforms,
  tintHex = '#ffdf92'
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: u.uTime,
      uWindowGlow: u.uWindowGlow,
      uLowSunWarmth: u.uLowSunWarmth,
      uDebugMode: u.uDebugMode,
      uColor: { value: new THREE.Color(tintHex) },
      uScale: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      uniform float uScale;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 centerWorld = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 wp = centerWorld + (camRight * position.x + camUp * position.y) * uScale;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWindowGlow;
      uniform float uLowSunWarmth;
      uniform float uDebugMode;
      uniform vec3 uColor;
      varying vec2 vUv;

      void main() {
        if (uDebugMode > 0.5) discard;
        vec2 p = vUv * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 >= 1.0) discard;

        float core = exp(-r2 * 7.5);
        float halo = exp(-r2 * 2.4) * (1.0 - r2);
        float flicker = 0.92 + 0.08 * sin(uTime * 5.2);
        float boost = 0.20 + uWindowGlow * 0.65 + uLowSunWarmth * 0.25;
        float alpha = (core * 0.65 + halo * 0.42) * boost * flicker;
        if (alpha < 0.004) discard;

        vec3 col = mix(uColor, vec3(1.0, 0.98, 0.90), core * 0.7);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Soft billowy volumetric camera-facing chimney smoke puff shader:
 * - Zero hard spheres or geometric edges!
 * - Multi-octave rotating wispy fBM alpha erosion + radial cloudlet falloff
 * - Smooth fade-in from chimney flue and soft dissolution skyward
 * - Lit dynamically by sun, horizon warmth, and sky ambient!
 */
export function createSmokePuffMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uCloudShadow: u.uCloudShadow,
      uLowSunWarmth: u.uLowSunWarmth,
      uLightningFlash: u.uLightningFlash,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      // Per-instance metadata: x = age01 (0..1), y = swirlAngle, z = scale, w = seed
      attribute vec4 aSmokeMeta;

      varying vec2 vUv;
      varying vec4 vMeta;
      varying vec3 vWorldPos;

      void main() {
        vUv = uv;
        vMeta = aSmokeMeta;

        vec3 centerWorld = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

        float ang = aSmokeMeta.y;
        float c = cos(ang);
        float s = sin(ang);
        vec2 rotPos = vec2(position.x * c - position.y * s, position.x * s + position.y * c) * aSmokeMeta.z;

        vec3 wp = centerWorld + camRight * rotPos.x + camUp * rotPos.y;
        vWorldPos = wp;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uCloudShadow;
      uniform float uLowSunWarmth;
      uniform float uLightningFlash;
      uniform float uDebugMode;

      varying vec2 vUv;
      varying vec4 vMeta;
      varying vec3 vWorldPos;

      ${GLSL_NOISE_HELPERS}

      void main() {
        if (uDebugMode > 0.5) discard;
        float age = clamp(vMeta.x, 0.0, 1.0);
        float seed = vMeta.w;

        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r >= 1.0) discard;

        // Soft wispy fBM cloudlet shape with gently drifting turbulence
        float n1 = fbm2(p * 2.1 + vec2(seed * 3.7, -uTime * 0.28 + age * 1.4));
        float n2 = vnoise(p * 4.4 - vec2(uTime * 0.22, seed * 5.1));
        float wisp = n1 * 0.72 + n2 * 0.28;

        // Organic radial fade + wispy edge erosion (zero circular/polygon silhouette!)
        float radial = smoothstep(0.98, 0.14, r + (0.46 - wisp) * 0.36);
        float lifeEnv = smoothstep(0.0, 0.12, age) * pow(1.0 - age, 1.35);
        float alpha = radial * (0.48 + 0.52 * smoothstep(0.22, 0.72, wisp)) * lifeEnv * 0.68;
        if (alpha < 0.008) discard;

        // Soft sunlit volumetric puff shading (cream sunlit crown, airy lavender-warm underside)
        float topGrad = clamp(p.y * 0.5 + 0.55 + (n1 - 0.5) * 0.35, 0.0, 1.0);
        vec3 smokeBase = mix(uCloudShadow, vec3(0.76, 0.78, 0.88), 0.54);
        smokeBase = mix(smokeBase, uSunColor, uLowSunWarmth * 0.42);
        vec3 smokeLit = mix(vec3(0.98, 0.98, 1.0), uSunColor, 0.22 + uLowSunWarmth * 0.35);
        vec3 col = mix(smokeBase, smokeLit, smoothstep(0.16, 0.82, topGrad));

        col = applyAerialFog(col, vWorldPos, cameraPosition, uFogColor, uFogDensity, uLightningFlash);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export function createCloudMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: u.uTime,
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uCloudLight: u.uCloudLight,
      uCloudShadow: u.uCloudShadow,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uCelBands: u.uCelBands,
      uLightningFlash: u.uLightningFlash,
      uLightningPos: u.uLightningPos,
      uSheetLightningFlash: u.uSheetLightningFlash,
      uSheetLightningPos: u.uSheetLightningPos,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      void main() {
        vec4 instPos = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec3 pos = position;
        pos.y += sin(uTime * 0.35 + instPos.x * 0.05 + instPos.z * 0.04) * 0.14;
        vec4 wp = modelMatrix * instanceMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        mat3 nMat = mat3(modelMatrix) * mat3(instanceMatrix);
        vWorldNormal = normalize(nMat * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uCloudLight;
      uniform vec3 uCloudShadow;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uCelBands;
      uniform float uLightningFlash;
      uniform vec3 uLightningPos;
      uniform float uSheetLightningFlash;
      uniform vec3 uSheetLightningPos;
      uniform float uDebugMode;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      ${GLSL_NOISE_HELPERS}

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float puffNoise = fbm2(vWorldPos.xy * 0.09 + vWorldPos.zy * 0.08 + vec2(uTime * 0.015, 0.0));
        float ndl = dot(N, L) * 0.55 + 0.45;
        float topBias = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        float rawLit = clamp(ndl * 0.65 + topBias * 0.42 + (puffNoise - 0.5) * 0.24, 0.0, 1.0);
        float cel = celQuantize(rawLit, max(3.0, uCelBands));

        vec3 midCloud = mix(uCloudShadow, uCloudLight, 0.58);
        vec3 col = mix(uCloudShadow, midCloud, smoothstep(0.15, 0.55, cel));
        col = mix(col, uCloudLight, smoothstep(0.58, 0.88, cel));

        float rim = pow(1.0 - max(dot(N, V), 0.0), 2.2);
        float sunForward = pow(max(dot(-V, L), 0.0), 3.0);
        col += uSunColor * rim * (0.14 + sunForward * 0.44);

        if (uSheetLightningFlash > 0.001) {
          float sDist = length(vWorldPos - uSheetLightningPos);
          float sProx = 1.0 / (1.0 + sDist * sDist * 0.0014);
          col = mix(col, vec3(0.84, 0.91, 1.0), clamp(uSheetLightningFlash * sProx * 1.15, 0.0, 0.88));
        }

        if (uLightningFlash > 0.001) {
          float dist = length(vWorldPos - uLightningPos);
          float proximity = 1.0 / (1.0 + dist * dist * 0.00038);
          vec3 innerGlow = vec3(0.84, 0.93, 1.0) * uLightningFlash * (0.35 + proximity * 1.5);
          col = mix(col, vec3(0.95, 0.98, 1.0), clamp(uLightningFlash * proximity * 0.88, 0.0, 0.94)) + innerGlow * 0.3;
        }

        float distCam = length(vWorldPos - cameraPosition);
        float haze = smoothstep(75.0, 210.0, distCam) * 0.52;
        col = mix(col, uFogColor, haze);
        col = applyShaderBreakdown(col, rawLit, cel, 1.0, N, uDebugMode);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Drifting painterly valley mist wisps hovering across the meadow hollow & cottages.
 */
export function createValleyMistMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: u.uTime,
      uFogColor: u.uFogColor,
      uSunColor: u.uSunColor,
      uWindStrength: u.uWindStrength,
      uMistOpacity: u.uMistOpacity,
      uLightningFlash: u.uLightningFlash,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uFogColor;
      uniform vec3 uSunColor;
      uniform float uWindStrength;
      uniform float uMistOpacity;
      uniform float uLightningFlash;
      uniform float uDebugMode;
      varying vec2 vUv;

      ${GLSL_NOISE_HELPERS}

      void main() {
        if (uDebugMode > 0.5) discard;
        vec2 centered = vUv * 2.0 - 1.0;
        float radial = 1.0 - smoothstep(0.25, 1.0, length(centered));
        float speed = 0.045 + uWindStrength * 0.06;
        float wisp = fbm2(vUv * vec2(3.2, 2.4) + vec2(uTime * speed, uTime * speed * 0.35));
        float alpha = radial * smoothstep(0.32, 0.78, wisp) * uMistOpacity * 0.52;
        if (alpha < 0.01) discard;

        vec3 col = mix(uFogColor, vec3(1.0, 0.99, 0.96), 0.55);
        col = mix(col, uSunColor, 0.16);
        col = mix(col, vec3(0.88, 0.95, 1.0), uLightningFlash * 0.65);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Soft volumetric diagonal sunbeam shafts slanting down across the hills & valley.
 */
export function createSunbeamMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: u.uTime,
      uSunColor: u.uSunColor,
      uSunbeamOpacity: u.uSunbeamOpacity,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunColor;
      uniform float uSunbeamOpacity;
      uniform float uDebugMode;
      varying vec2 vUv;

      ${GLSL_NOISE_HELPERS}

      void main() {
        if (uDebugMode > 0.5 || uSunbeamOpacity <= 0.01) discard;
        float horiz = sin(vUv.x * 3.14159265);
        horiz = pow(max(horiz, 0.0), 1.8);
        float vert = smoothstep(0.0, 0.32, vUv.y) * (1.0 - smoothstep(0.68, 1.0, vUv.y));
        float shimmer = 0.72 + 0.28 * sin(vUv.x * 14.0 + uTime * 0.45);
        float alpha = horiz * vert * shimmer * uSunbeamOpacity * 0.16;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(uSunColor, alpha);
      }
    `,
  });
}

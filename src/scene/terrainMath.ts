export const WATER_LEVEL = -3.2;
export const TERRAIN_SIZE = 190;

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const LANDMARKS = {
  clockhouse: { x: -12.5, z: -7.5, rotationY: 0.44 },
  heroOak: { x: 11.2, z: -12.8 },
  signpost: { x: -2.0, z: 5.2, rotationY: -0.35 },
  coveCenter: { x: 34.0, z: -8.0 },
} as const;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iz: number): number {
  const h = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return h - Math.floor(h);
}

export function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2D(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, z * freq);
    norm += amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return value / norm;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Signed distance to the winding meadow dirt trail (main trail + branch to clockhouse).
 * Returns 0..1 where 1 is the center of the dirt trail and 0 is pure grass.
 */
export function pathFactorAt(x: number, z: number): number {
  // Main trail curving from foreground (3.2, 28) -> (-1.2, 10) -> (-4.8, 0) -> (2.0, -10) -> (9.0, -15) -> valley
  let mainCenterX: number;
  if (z > -2) {
    mainCenterX =
      -3.8 +
      Math.sin((z + 4) * 0.11) * 3.6 +
      smoothstep(8, 28, z) * 4.5;
  } else {
    mainCenterX =
      -3.8 +
      Math.sin((-2 + 4) * 0.11) * 3.6 +
      smoothstep(-2, -17, z) * 11.2 +
      Math.sin((z + 2) * 0.16) * 2.2;
  }
  const mainFade = smoothstep(-28, -16, z) * smoothstep(38, 24, z);
  const distMain = Math.abs(x - mainCenterX);
  const widthMain = 1.65 + 0.35 * Math.sin(z * 0.25);
  const mainTrail = (1 - smoothstep(widthMain * 0.55, widthMain * 1.45, distMain)) * mainFade;

  // Branch trail from fork (-2.2, 2.5) to Clockhouse doorway (-10.4, -3.5)
  const ax = -2.0;
  const az = 3.2;
  const bx = -10.8;
  const bz = -3.8;
  const abx = bx - ax;
  const abz = bz - az;
  const abLenSq = abx * abx + abz * abz;
  const t = clamp(((x - ax) * abx + (z - az) * abz) / abLenSq, 0, 1);
  const projX = ax + abx * t;
  const projZ = az + abz * t;
  const distBranch = Math.hypot(x - projX, z - projZ);
  const branchTrail = 1 - smoothstep(0.95, 2.2, distBranch);

  // Small sandy apron in front of the clockhouse entrance
  const apronDist = Math.hypot(x - -10.7, z - -3.9);
  const apron = 1 - smoothstep(1.2, 3.0, apronDist);

  return clamp(Math.max(mainTrail, branchTrail, apron), 0, 1);
}

/**
 * Evaluates the cove basin mask (0 = mainland hills, 1 = deep turquoise coastal cove).
 */
export function coveMaskAt(x: number, z: number): number {
  // Curved cliffline on the eastern / northeastern side
  const coastlineX =
    17.5 +
    Math.sin(z * 0.085) * 4.2 +
    Math.cos(z * 0.19) * 1.6 +
    smoothstep(-25, -55, z) * 12.0 +
    smoothstep(8, 28, z) * 9.0;

  // Sharp cliff transition over ~5.5 meters
  return smoothstep(coastlineX - 1.5, coastlineX + 4.8, x);
}

/**
 * Continuous analytical + layered fBM heightmap for the entire stylized showcase world.
 */
export function groundHeightAt(x: number, z: number): number {
  // Base gentle pastoral rolling hills
  const nLarge = fbm2D(x * 0.022 + 4.3, z * 0.022 - 2.1, 3);
  const nMed = fbm2D(x * 0.065 - 7.4, z * 0.065 + 5.8, 3);

  let h = 2.6 + (nLarge - 0.5) * 7.2 + (nMed - 0.5) * 1.9;

  // Foreground gentle uphill slope toward viewer for lush depth
  h += smoothstep(10, 36, z) * 3.8;

  // Elevated Hero Oak ridge overlooking the cliff
  const oakDist = Math.hypot(x - LANDMARKS.heroOak.x, z - LANDMARKS.heroOak.z);
  h += (1 - smoothstep(3.5, 19.0, oakDist)) * 3.6;

  // Left knoll for the Clock-Tower Gatehouse (gentle meadow knoll, no steep rock scar)
  const houseDist = Math.hypot(x - LANDMARKS.clockhouse.x, z - LANDMARKS.clockhouse.z);
  const housePadBlend = 1 - smoothstep(4.8, 15.5, houseDist);
  const houseTargetY = 4.6;
  h = lerp(h, houseTargetY, housePadBlend * 0.85);

  // Far hillside framing ridge behind the valley (West / North-West)
  const westHill = smoothstep(-22, -55, x) * 14.0;
  const farValleyDip = smoothstep(-22, -40, z) * (1 - smoothstep(-40, -64, z)) * -3.2;
  const distantMountains = smoothstep(-52, -88, z) * (16.0 + nLarge * 16.0);
  h += westHill + farValleyDip + distantMountains;

  // Carve the dramatic eastern cliff dropping into the turquoise coastal cove
  const cove = coveMaskAt(x, z);
  if (cove > 0.001) {
    // Stepped anime cliff edge + shallow turquoise seabed sloping gently deeper offshore
    const seabed =
      WATER_LEVEL -
      0.55 -
      smoothstep(22, 58, x) * 3.6 +
      (nMed - 0.5) * 1.2;
    // Slight ridge lip right before cliff drop (classic Ghibli mesa feel)
    const lip = Math.sin(cove * Math.PI) * 0.45 * (1 - cove);
    h = lerp(h + lip, seabed, smoothstep(0.05, 0.92, cove));
  }

  // Smooth the winding dirt trail slightly so walking/camera lines feel natural
  const path = pathFactorAt(x, z);
  if (path > 0.01 && cove < 0.2) {
    h -= path * 0.14;
  }

  return h;
}

/**
 * Computes the unit surface normal of the heightmap using central differences.
 */
export function groundNormalAt(x: number, z: number, eps = 0.45): Vec3 {
  const hL = groundHeightAt(x - eps, z);
  const hR = groundHeightAt(x + eps, z);
  const hD = groundHeightAt(x, z - eps);
  const hU = groundHeightAt(x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * Returns 0..1 cliff rock factor based on local slope, focused on genuine steep faces
 * and the eastern coastal cliffline.
 */
export function cliffFactorAt(x: number, z: number): number {
  const normal = groundNormalAt(x, z, 0.6);
  const slope = 1 - normal.y;
  const coastEdge = coveMaskAt(x, z) * (1 - coveMaskAt(x, z)) * 4.0;
  const coastCliff = smoothstep(0.08, 0.26, slope) * smoothstep(0.05, 0.35, coastEdge);
  const inlandSteep = smoothstep(0.28, 0.48, slope);
  return clamp(Math.max(coastCliff, inlandSteep), 0, 1);
}

/**
 * Positive depth below water surface, or 0 if above water.
 */
export function waterDepthAt(x: number, z: number): number {
  return Math.max(0, WATER_LEVEL - groundHeightAt(x, z));
}

import { groundHeightAt, mulberry32, Vec3, WATER_LEVEL } from './terrainMath';

export interface LightningSegment {
  start: Vec3;
  end: Vec3;
  generation: number; // 0 = main trunk, 1 = primary fork, 2 = secondary fork
  thickness: number;
}

export interface LightningBoltData {
  origin: Vec3;
  target: Vec3;
  segments: LightningSegment[];
  seed: number;
  duration: number;
}

export const LIGHTNING_STRIKE_ZONES: ReadonlyArray<{ x: number; z: number; name: string }> = [
  { x: 11.2, z: -12.8, name: 'Hilltop Oak Ridge' },
  { x: -12.5, z: -7.5, name: 'Clockhouse Spire' },
  { x: 24.5, z: -16.0, name: 'Coastal Cliff Headland' },
  { x: 35.0, z: -26.0, name: 'Turquoise Cove' },
  { x: -2.0, z: -34.0, name: 'Distant Valley Ridge' },
  { x: 18.0, z: -28.0, name: 'Northern Promontory' },
];

function subdividePolyline(
  start: Vec3,
  end: Vec3,
  depth: number,
  jitterScale: number,
  rand: () => number
): Vec3[] {
  let pts: Vec3[] = [start, end];
  let scale = jitterScale;

  for (let d = 0; d < depth; d++) {
    const next: Vec3[] = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const mx = (a.x + b.x) * 0.5 + (rand() - 0.5) * 2 * scale;
      const my = (a.y + b.y) * 0.5 + (rand() - 0.5) * 0.65 * scale;
      const mz = (a.z + b.z) * 0.5 + (rand() - 0.5) * 2 * scale;
      next.push({ x: mx, y: my, z: mz }, b);
    }
    pts = next;
    scale *= 0.54;
  }

  return pts;
}

/**
 * Deterministically generates a branching 3D lightning bolt from a storm cloud
 * altitude down to a grounded landscape target (or sea surface).
 */
export function generateLightningBolt(
  seed: number,
  preferredTarget?: { x: number; z: number }
): LightningBoltData {
  const rand = mulberry32(seed);
  const zone =
    preferredTarget ??
    LIGHTNING_STRIKE_ZONES[Math.floor(rand() * LIGHTNING_STRIKE_ZONES.length)];

  const jitterX = preferredTarget ? 0 : (rand() - 0.5) * 5.0;
  const jitterZ = preferredTarget ? 0 : (rand() - 0.5) * 5.0;
  const tx = zone.x + jitterX;
  const tz = zone.z + jitterZ;
  const rawGround = groundHeightAt(tx, tz);
  const ty = Math.max(rawGround, WATER_LEVEL) + 0.15;

  const origin: Vec3 = {
    x: tx + (rand() - 0.5) * 14.0,
    y: 44.0 + rand() * 14.0,
    z: tz - 4.0 + (rand() - 0.5) * 10.0,
  };
  const target: Vec3 = { x: tx, y: ty, z: tz };

  const segments: LightningSegment[] = [];

  // Main trunk via 4 midpoint-displacement subdivisions (16 jagged segments)
  const trunkPts = subdividePolyline(origin, target, 4, 4.6, rand);
  for (let i = 0; i < trunkPts.length - 1; i++) {
    const progress = i / (trunkPts.length - 1);
    segments.push({
      start: trunkPts[i],
      end: trunkPts[i + 1],
      generation: 0,
      thickness: 0.42 * (1 - progress * 0.35),
    });
  }

  // Forked primary and secondary branches off intermediate trunk nodes
  for (let i = 2; i < trunkPts.length - 3; i++) {
    if (rand() > 0.46) continue;
    const branchStart = trunkPts[i];
    const remainingDrop = Math.max(4, branchStart.y - ty);
    const angle = rand() * Math.PI * 2;
    const spread = 4.5 + rand() * 8.5;
    const drop = remainingDrop * (0.35 + rand() * 0.48);

    const branchEnd: Vec3 = {
      x: branchStart.x + Math.cos(angle) * spread,
      y: Math.max(ty + 1.2, branchStart.y - drop),
      z: branchStart.z + Math.sin(angle) * spread,
    };

    const branchPts = subdividePolyline(branchStart, branchEnd, 3, 2.2, rand);
    for (let j = 0; j < branchPts.length - 1; j++) {
      const p = j / (branchPts.length - 1);
      segments.push({
        start: branchPts[j],
        end: branchPts[j + 1],
        generation: 1,
        thickness: 0.22 * (1 - p * 0.55),
      });
    }

    // Occasional tertiary twig
    if (rand() < 0.55 && branchPts.length > 4) {
      const subStart = branchPts[Math.floor(branchPts.length * 0.45)];
      const subAngle = angle + (rand() - 0.5) * 1.4;
      const subEnd: Vec3 = {
        x: subStart.x + Math.cos(subAngle) * (2.5 + rand() * 4.0),
        y: Math.max(ty + 1.0, subStart.y - (3.0 + rand() * 5.0)),
        z: subStart.z + Math.sin(subAngle) * (2.5 + rand() * 4.0),
      };
      const subPts = subdividePolyline(subStart, subEnd, 2, 1.1, rand);
      for (let k = 0; k < subPts.length - 1; k++) {
        segments.push({
          start: subPts[k],
          end: subPts[k + 1],
          generation: 2,
          thickness: 0.11,
        });
      }
    }
  }

  return {
    origin,
    target,
    segments,
    seed,
    duration: 0.72,
  };
}

/**
 * Evaluates a realistic multi-flicker return-stroke lightning intensity envelope (0..1)
 * over normalized strike age (0..1):
 *   - 0.00..0.08: rapid leader rise to blinding peak (1.0)
 *   - 0.08..0.24: sharp dip then first restrike surge (0.88)
 *   - 0.24..0.46: quick secondary flicker (0.62)
 *   - 0.46..1.00: smooth atmospheric ionized afterglow decay to 0
 */
export function evaluateLightningEnvelope(normalizedAge: number): {
  boltIntensity: number;
  flashIntensity: number;
} {
  if (normalizedAge <= 0 || normalizedAge >= 1) {
    return { boltIntensity: 0, flashIntensity: 0 };
  }

  let bolt = 0;
  if (normalizedAge < 0.06) {
    bolt = normalizedAge / 0.06;
  } else if (normalizedAge < 0.18) {
    const t = (normalizedAge - 0.06) / 0.12;
    bolt = 1.0 - t * 0.62;
  } else if (normalizedAge < 0.27) {
    const t = (normalizedAge - 0.18) / 0.09;
    bolt = 0.38 + Math.sin(t * Math.PI) * 0.56;
  } else if (normalizedAge < 0.42) {
    const t = (normalizedAge - 0.27) / 0.15;
    bolt = 0.22 + Math.sin(t * Math.PI) * 0.42;
  } else {
    const t = (normalizedAge - 0.42) / 0.58;
    bolt = 0.24 * Math.pow(1 - t, 2.2);
  }

  // Ambient sky/terrain flash lingers slightly softer than the core plasma bolt
  const flash = Math.min(1, bolt * 0.92 + Math.exp(-normalizedAge * 4.8) * 0.35);

  return {
    boltIntensity: Math.max(0, Math.min(1, bolt)),
    flashIntensity: Math.max(0, Math.min(1, flash)),
  };
}

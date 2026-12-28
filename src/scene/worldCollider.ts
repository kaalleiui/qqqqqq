import { clamp, LANDMARKS, WATER_LEVEL } from './terrainMath';
import { ProtectedFootprint, TerrainDeformer } from './terrainDeform';
import { PondWaterSystem } from './pondWaterSystem';

export interface BuildingCollider {
  id: string;
  x: number;
  z: number;
  rotationY: number;
  halfW: number;
  halfD: number;
  radius: number;
}

export interface BridgeCollider {
  id: string;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  startY: number;
  endY: number;
  archHeight: number;
  deckWidth: number;
}

export interface BridgeProjection {
  span: number;
  s: number;           // 0..1 along span from start -> end
  lateral: number;     // signed distance perpendicular to bridge centerline
  deckY: number;       // walkable top surface Y at s
  archBottomY: number; // underside clearance Y at s
  inSpan: boolean;
  withinWidth: boolean;
  inAbutment: boolean;
}

export interface WalkerCollisionResult {
  x: number;
  footY: number;
  z: number;
  onBridge: boolean;
  underBridge: boolean;
  blockedByWall: boolean;
  blockedByWater: boolean;
  blockedBySlope: boolean;
}

export interface PlacementValidation {
  valid: boolean;
  reason?: string;
}

export const WALKER_RADIUS = 0.52;
export const MAX_WADE_DEPTH = 0.65;
export const MAX_WALK_SLOPE = 1.15;
export const WALK_BOUNDS_LIMIT = {
  minX: -46,
  maxX: 38,
  minZ: -44,
  maxZ: 34,
} as const;

export const MIN_BRIDGE_SPAN = 5.0;
export const MAX_BRIDGE_SPAN = 22.0;

/**
 * Pure bridge span geometry & over/under arch elevation solver.
 */
export function projectPointOnBridge(
  bridge: BridgeCollider,
  x: number,
  z: number
): BridgeProjection {
  const dx = bridge.endX - bridge.startX;
  const dz = bridge.endZ - bridge.startZ;
  const span = Math.max(0.001, Math.hypot(dx, dz));
  const ux = dx / span;
  const uz = dz / span;
  // Perpendicular unit vector
  const px = -uz;
  const pz = ux;

  const rx = x - bridge.startX;
  const rz = z - bridge.startZ;
  const along = rx * ux + rz * uz;
  const lateral = rx * px + rz * pz;
  const s = along / span;
  const sc = clamp(s, 0, 1);

  // Smooth parabolic arch deck curve
  const baseLineY = bridge.startY + (bridge.endY - bridge.startY) * sc;
  const archProfile = Math.sin(sc * Math.PI); // 0 at ends, 1 at center
  const deckY = baseLineY + archProfile * bridge.archHeight;
  // Arch masonry thickness ~0.55m at crown, thicker near piers
  const archThickness = 0.52 + (1 - archProfile) * 0.45;
  const archBottomY = deckY - archThickness;

  const inSpan = s >= -0.06 && s <= 1.06;
  const withinWidth = Math.abs(lateral) <= bridge.deckWidth * 0.5 + 0.35;
  const inAbutment = (s >= -0.05 && s <= 0.16) || (s >= 0.84 && s <= 1.05);

  return {
    span,
    s,
    lateral,
    deckY,
    archBottomY,
    inSpan,
    withinWidth,
    inAbutment,
  };
}

/**
 * Resolves a circle (x, z, r) against an oriented box (cx, cz, rotationY, halfW, halfD).
 */
function resolveCircleVsObb(
  x: number,
  z: number,
  radius: number,
  obb: { x: number; z: number; rotationY: number; halfW: number; halfD: number }
): { x: number; z: number; hit: boolean } {
  const cos = Math.cos(-obb.rotationY);
  const sin = Math.sin(-obb.rotationY);
  const dx = x - obb.x;
  const dz = z - obb.z;

  // Transform point into OBB local frame
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;

  const clampedX = clamp(lx, -obb.halfW, obb.halfW);
  const clampedZ = clamp(lz, -obb.halfD, obb.halfD);

  let diffX = lx - clampedX;
  let diffZ = lz - clampedZ;
  const distSq = diffX * diffX + diffZ * diffZ;

  if (distSq >= radius * radius) {
    return { x, z, hit: false };
  }

  let newLx = lx;
  let newLz = lz;

  if (distSq > 1e-6) {
    const dist = Math.sqrt(distSq);
    const push = radius - dist;
    newLx += (diffX / dist) * push;
    newLz += (diffZ / dist) * push;
  } else {
    // Center is inside OBB — push out along shallowest axis
    const penX = obb.halfW - Math.abs(lx);
    const penZ = obb.halfD - Math.abs(lz);
    if (penX < penZ) {
      newLx = (lx >= 0 ? 1 : -1) * (obb.halfW + radius);
    } else {
      newLz = (lz >= 0 ? 1 : -1) * (obb.halfD + radius);
    }
  }

  // Transform back to world space
  const wCos = Math.cos(obb.rotationY);
  const wSin = Math.sin(obb.rotationY);
  return {
    x: obb.x + newLx * wCos - newLz * wSin,
    z: obb.z + newLx * wSin + newLz * wCos,
    hit: true,
  };
}

/**
 * Unified deterministic World Collision System shared by Walk Mode,
 * Ghost Building Placement, Bridge Over/Under Navigation, and Sculpt Footprint Protection.
 */
export class WorldCollider {
  private readonly clockhouseObb: BuildingCollider = {
    id: 'static-clockhouse',
    x: LANDMARKS.clockhouse.x,
    z: LANDMARKS.clockhouse.z,
    rotationY: LANDMARKS.clockhouse.rotationY,
    halfW: 3.45,
    halfD: 3.15,
    radius: 4.4,
  };

  private readonly buildings: BuildingCollider[] = [];
  private readonly bridges: BridgeCollider[] = [];

  public setStructures(buildings: BuildingCollider[], bridges: BridgeCollider[]): void {
    this.buildings.length = 0;
    this.buildings.push(...buildings);
    this.bridges.length = 0;
    this.bridges.push(...bridges);
  }

  public getProtectedFootprints(): ProtectedFootprint[] {
    const list: ProtectedFootprint[] = [
      { x: this.clockhouseObb.x, z: this.clockhouseObb.z, radius: this.clockhouseObb.radius },
    ];
    for (const b of this.buildings) {
      list.push({ x: b.x, z: b.z, radius: b.radius });
    }
    return list;
  }

  public validateBuildingPlacement(
    x: number,
    z: number,
    footprintRadius: number,
    deformer: TerrainDeformer,
    waterSystem: PondWaterSystem
  ): PlacementValidation {
    if (
      x < WALK_BOUNDS_LIMIT.minX + 3 ||
      x > WALK_BOUNDS_LIMIT.maxX - 3 ||
      z < WALK_BOUNDS_LIMIT.minZ + 3 ||
      z > WALK_BOUNDS_LIMIT.maxZ - 3
    ) {
      return { valid: false, reason: 'Outside buildable meadow area.' };
    }

    const groundY = deformer.heightAt(x, z);
    const waterY = waterSystem.effectiveWaterAt(x, z);
    if (groundY < waterY + 0.35) {
      return { valid: false, reason: 'Cannot build inside water.' };
    }

    if (deformer.slopeMagnitudeAt(x, z) > 0.72) {
      return { valid: false, reason: 'Slope is too steep—smooth or flatten first.' };
    }

    if (Math.hypot(x - this.clockhouseObb.x, z - this.clockhouseObb.z) < footprintRadius + this.clockhouseObb.radius) {
      return { valid: false, reason: 'Too close to the Clockhouse.' };
    }

    for (const b of this.buildings) {
      if (Math.hypot(x - b.x, z - b.z) < footprintRadius + b.radius + 0.4) {
        return { valid: false, reason: 'Overlaps an existing building.' };
      }
    }

    for (const br of this.bridges) {
      const proj = projectPointOnBridge(br, x, z);
      if (proj.inSpan && Math.abs(proj.lateral) < br.deckWidth * 0.5 + footprintRadius) {
        return { valid: false, reason: 'Overlaps a stone bridge.' };
      }
    }

    return { valid: true };
  }

  public validateBridgePlacement(
    startX: number,
    startZ: number,
    endX: number,
    endZ: number,
    deformer: TerrainDeformer
  ): PlacementValidation & { span: number } {
    const span = Math.hypot(endX - startX, endZ - startZ);
    if (span < MIN_BRIDGE_SPAN) {
      return { valid: false, span, reason: `Bridge span must be at least ${MIN_BRIDGE_SPAN}m.` };
    }
    if (span > MAX_BRIDGE_SPAN) {
      return { valid: false, span, reason: `Bridge span cannot exceed ${MAX_BRIDGE_SPAN}m.` };
    }

    const sy = deformer.heightAt(startX, startZ);
    const ey = deformer.heightAt(endX, endZ);
    if (sy < WATER_LEVEL - 0.6 || ey < WATER_LEVEL - 0.6) {
      return { valid: false, span, reason: 'Anchor both ends of the bridge on solid banks.' };
    }
    if (Math.abs(sy - ey) > 4.5) {
      return { valid: false, span, reason: 'Bank elevation difference is too steep for a bridge.' };
    }

    // Ensure bridge centerline doesn't spear straight through a house
    const midX = (startX + endX) * 0.5;
    const midZ = (startZ + endZ) * 0.5;
    const checkPoints: Array<[number, number]> = [
      [startX, startZ],
      [midX, midZ],
      [endX, endZ],
    ];
    for (const [px, pz] of checkPoints) {
      if (Math.hypot(px - this.clockhouseObb.x, pz - this.clockhouseObb.z) < this.clockhouseObb.radius + 0.8) {
        return { valid: false, span, reason: 'Bridge overlaps the Clockhouse.' };
      }
      for (const b of this.buildings) {
        if (Math.hypot(px - b.x, pz - b.z) < b.radius + 0.8) {
          return { valid: false, span, reason: 'Bridge overlaps an existing building.' };
        }
      }
    }

    return { valid: true, span };
  }

  /**
   * Resolves a first-person walker step against buildings, two-endpoint bridges (over & under!),
   * enclosed ponds, coastal water, and steep slopes.
   */
  public resolveWalkerMove(
    prevX: number,
    prevFootY: number,
    prevZ: number,
    candX: number,
    candZ: number,
    eyeHeight: number,
    deformer: TerrainDeformer,
    waterSystem: PondWaterSystem
  ): WalkerCollisionResult {
    let rx = clamp(candX, WALK_BOUNDS_LIMIT.minX, WALK_BOUNDS_LIMIT.maxX);
    let rz = clamp(candZ, WALK_BOUNDS_LIMIT.minZ, WALK_BOUNDS_LIMIT.maxZ);
    let blockedByWall = false;
    let blockedByWater = false;
    let blockedBySlope = false;
    let onBridge = false;
    let underBridge = false;
    let footY = deformer.heightAt(rx, rz);

    // 1. Check Two-Endpoint Bridges (Over-Deck Walkability AND Under-Arch Passage!)
    for (const br of this.bridges) {
      const proj = projectPointOnBridge(br, rx, rz);
      if (!proj.inSpan || !proj.withinWidth) continue;

      const deckMaxLateral = br.deckWidth * 0.5 - 0.34;
      const headY = prevFootY + eyeHeight;
      const enteringDeckHeight = prevFootY >= proj.deckY - 1.25 && Math.abs(proj.lateral) <= br.deckWidth * 0.5 + 0.15;

      if (enteringDeckHeight) {
        // Walking OVER the arched stone bridge deck!
        onBridge = true;
        if (Math.abs(proj.lateral) > deckMaxLateral && proj.s > 0.04 && proj.s < 0.96) {
          // Gently keep walker inside the stone parapets
          const clampedLat = clamp(proj.lateral, -deckMaxLateral, deckMaxLateral);
          const dx = br.endX - br.startX;
          const dz = br.endZ - br.startZ;
          const ux = dx / proj.span;
          const uz = dz / proj.span;
          const px = -uz;
          const pz = ux;
          rx = br.startX + ux * (proj.s * proj.span) + px * clampedLat;
          rz = br.startZ + uz * (proj.s * proj.span) + pz * clampedLat;
          blockedByWall = true;
        }
        footY = Math.max(deformer.heightAt(rx, rz), proj.deckY);
        break;
      } else if (proj.inAbutment) {
        // Solid stone abutment pier at bank ends blocks clipping from underneath
        rx = prevX;
        rz = prevZ;
        footY = prevFootY;
        blockedByWall = true;
        break;
      } else if (headY <= proj.archBottomY - 0.12) {
        // Enough headroom beneath the central arch — walker passes cleanly UNDER the bridge!
        underBridge = true;
      } else {
        // Head would strike low arch masonry — block cleanly
        rx = prevX;
        rz = prevZ;
        footY = prevFootY;
        blockedByWall = true;
        break;
      }
    }

    // 2. Slide smoothly along Clockhouse & every placed building OBB
    const clockHit = resolveCircleVsObb(rx, rz, WALKER_RADIUS, this.clockhouseObb);
    if (clockHit.hit) {
      rx = clockHit.x;
      rz = clockHit.z;
      blockedByWall = true;
    }

    for (const b of this.buildings) {
      const hit = resolveCircleVsObb(rx, rz, WALKER_RADIUS, b);
      if (hit.hit) {
        rx = hit.x;
        rz = hit.z;
        blockedByWall = true;
      }
    }

    // 3. Re-sample ground height after wall slides (unless elevated on a bridge deck)
    if (!onBridge) {
      footY = deformer.heightAt(rx, rz);

      // 4. Water depth collision (coastal cove + filled dug ponds!)
      const waterY = waterSystem.effectiveWaterAt(rx, rz);
      const depth = waterY - footY;
      if (depth > MAX_WADE_DEPTH) {
        // Try sliding along X or Z independently so player glides along shorelines smoothly
        const tryXGround = deformer.heightAt(rx, prevZ);
        const tryXDepth = waterSystem.effectiveWaterAt(rx, prevZ) - tryXGround;
        const tryZGround = deformer.heightAt(prevX, rz);
        const tryZDepth = waterSystem.effectiveWaterAt(prevX, rz) - tryZGround;

        if (tryXDepth <= MAX_WADE_DEPTH) {
          rz = prevZ;
          footY = tryXGround;
        } else if (tryZDepth <= MAX_WADE_DEPTH) {
          rx = prevX;
          footY = tryZGround;
        } else {
          rx = prevX;
          rz = prevZ;
          footY = prevFootY;
        }
        blockedByWater = true;
      }

      // 5. Steep vertical cliff / sheer crater wall slope guard
      const stepDist = Math.hypot(rx - prevX, rz - prevZ);
      if (stepDist > 0.01) {
        const rise = footY - prevFootY;
        if (rise > 0 && rise / stepDist > MAX_WALK_SLOPE && deformer.slopeMagnitudeAt(rx, rz) > MAX_WALK_SLOPE) {
          rx = prevX;
          rz = prevZ;
          footY = prevFootY;
          blockedBySlope = true;
        }
      }
    }

    return {
      x: rx,
      footY,
      z: rz,
      onBridge,
      underBridge,
      blockedByWall,
      blockedByWater,
      blockedBySlope,
    };
  }

  /**
   * Checks if a walker became trapped inside a newly placed building or deep filled pond
   * and nudges them cleanly onto the nearest valid dry cell (or safe trail spawn).
   */
  public rescueStuckWalker(
    x: number,
    footY: number,
    z: number,
    eyeHeight: number,
    deformer: TerrainDeformer,
    waterSystem: PondWaterSystem
  ): { x: number; footY: number; z: number; rescued: boolean } {
    const isSpotSafe = (tx: number, tz: number): { safe: boolean; y: number } => {
      // Standing on a bridge deck is always safe!
      for (const br of this.bridges) {
        const proj = projectPointOnBridge(br, tx, tz);
        if (proj.inSpan && Math.abs(proj.lateral) <= br.deckWidth * 0.5 - 0.3 && footY >= proj.deckY - 1.2) {
          return { safe: true, y: proj.deckY };
        }
      }

      if (resolveCircleVsObb(tx, tz, WALKER_RADIUS, this.clockhouseObb).hit) {
        return { safe: false, y: 0 };
      }
      for (const b of this.buildings) {
        if (resolveCircleVsObb(tx, tz, WALKER_RADIUS, b).hit) {
          return { safe: false, y: 0 };
        }
      }
      const gy = deformer.heightAt(tx, tz);
      const wy = waterSystem.effectiveWaterAt(tx, tz);
      if (wy - gy > MAX_WADE_DEPTH) {
        return { safe: false, y: gy };
      }
      return { safe: true, y: gy };
    };

    const current = isSpotSafe(x, z);
    if (current.safe) {
      return { x, footY: current.y, z, rescued: false };
    }

    // Expanding radial search for closest valid dry spot
    for (let rad = 1.5; rad <= 14.0; rad += 1.5) {
      for (let step = 0; step < 12; step++) {
        const ang = (step / 12) * Math.PI * 2;
        const tx = clamp(x + Math.cos(ang) * rad, WALK_BOUNDS_LIMIT.minX, WALK_BOUNDS_LIMIT.maxX);
        const tz = clamp(z + Math.sin(ang) * rad, WALK_BOUNDS_LIMIT.minZ, WALK_BOUNDS_LIMIT.maxZ);
        const check = isSpotSafe(tx, tz);
        if (check.safe) {
          return { x: tx, footY: check.y, z: tz, rescued: true };
        }
      }
    }

    // Fallback to open Meadow Trail spawn
    const safeX = -0.2;
    const safeZ = 14.5;
    const fallbackY = Math.max(WATER_LEVEL + 0.5, deformer.heightAt(safeX, safeZ));
    void eyeHeight;
    return { x: safeX, footY: fallbackY, z: safeZ, rescued: true };
  }
}

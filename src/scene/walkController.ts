import { clamp, groundHeightAt, LANDMARKS, WATER_LEVEL } from './terrainMath';
import type { WorldCollider } from './worldCollider';
import type { TerrainDeformer } from './terrainDeform';
import type { PondWaterSystem } from './pondWaterSystem';

export const WALK_EYE_HEIGHT = 1.85;
export const WALK_SPEED = 6.8;
export const WALK_SPRINT_MULTIPLIER = 1.55;
export const THIRD_PERSON_MIN_DIST = 3.2;
export const THIRD_PERSON_MAX_DIST = 12.0;
export const THIRD_PERSON_DEFAULT_DIST = 5.6;
export const WALK_BOUNDS = {
  minX: -36,
  maxX: 28,
  minZ: -38,
  maxZ: 30,
} as const;

export interface WalkInput {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  sprint?: boolean;
}

export interface WalkState {
  x: number;
  y: number;
  z: number;
  yaw: number;            // camera orbit yaw in radians, 0 looks toward -Z
  pitch: number;          // 3rd-person elevation pitch in radians (positive = above character)
  facingYaw: number;      // character body facing yaw in radians, 0 faces -Z
  cameraDistance: number; // 3rd-person follow distance in meters
  bobPhase: number;
  speed: number;
}

export interface ThirdPersonCameraPose {
  camX: number;
  camY: number;
  camZ: number;
  lookX: number;
  lookY: number;
  lookZ: number;
}

function lerpAngle(current: number, target: number, alpha: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * alpha;
}

/**
 * Spawns Flower Blouse Girl on the sunlit winding meadow trail facing the Clockhouse, Bakery & Hero Oak.
 */
export function createInitialWalkState(
  heightFn: (x: number, z: number) => number = groundHeightAt
): WalkState {
  const x = -0.2;
  const z = 14.5;
  const groundY = heightFn(x, z);
  return {
    x,
    y: groundY + WALK_EYE_HEIGHT,
    z,
    yaw: 0.08,
    pitch: 0.24,
    facingYaw: 0.08,
    cameraDistance: THIRD_PERSON_DEFAULT_DIST,
    bobPhase: 0,
    speed: 0,
  };
}

/**
 * Computes the 3rd-person POV camera position & target smoothly orbiting behind the character,
 * clamping camera elevation cleanly above hills so it never clips into terrain.
 */
export function computeThirdPersonCamera(
  state: WalkState,
  heightFn: (x: number, z: number) => number = groundHeightAt
): ThirdPersonCameraPose {
  const footY = state.y - WALK_EYE_HEIGHT;
  const lookX = state.x;
  const lookY = footY + 1.28;
  const lookZ = state.z;

  const dist = clamp(state.cameraDistance, THIRD_PERSON_MIN_DIST, THIRD_PERSON_MAX_DIST);
  const elev = clamp(state.pitch, -0.14, 0.92);
  const horiz = Math.cos(elev) * dist;
  const vert = Math.sin(elev) * dist;

  // Camera sits behind the look direction (-sin(yaw), -cos(yaw)), i.e. offset (+sin(yaw), +cos(yaw))
  const camX = lookX + Math.sin(state.yaw) * horiz;
  const camZ = lookZ + Math.cos(state.yaw) * horiz;
  const terrainAtCam = heightFn(camX, camZ);
  const camY = Math.max(lookY + vert, terrainAtCam + 0.68);

  return { camX, camY, camZ, lookX, lookY, lookZ };
}

/**
 * Checks whether a candidate (x, z) point stays on walkable dry land and outside solid buildings.
 */
export function resolveWalkCollision(
  x: number,
  z: number,
  heightFn: (x: number, z: number) => number = groundHeightAt
): { x: number; z: number } {
  let rx = clamp(x, WALK_BOUNDS.minX, WALK_BOUNDS.maxX);
  let rz = clamp(z, WALK_BOUNDS.minZ, WALK_BOUNDS.maxZ);

  // Keep explorer cleanly outside the Clockhouse solid footprint (approx radius 4.4m)
  const dx = rx - LANDMARKS.clockhouse.x;
  const dz = rz - LANDMARKS.clockhouse.z;
  const distHouse = Math.hypot(dx, dz);
  const minHouseDist = 4.4;
  if (distHouse < minHouseDist) {
    const nx = distHouse > 1e-4 ? dx / distHouse : 1;
    const nz = distHouse > 1e-4 ? dz / distHouse : 0;
    rx = LANDMARKS.clockhouse.x + nx * minHouseDist;
    rz = LANDMARKS.clockhouse.z + nz * minHouseDist;
  }

  // Keep explorer from wading deep off the coastal cliff or into deep dug ponds
  if (heightFn(rx, rz) < WATER_LEVEL + 0.35) {
    for (let step = 0; step < 48 && rx > WALK_BOUNDS.minX; step++) {
      rx -= 0.65;
      if (heightFn(rx, rz) >= WATER_LEVEL + 0.35) break;
    }
  }

  return { x: rx, z: rz };
}

export interface WalkColliderContext {
  collider: WorldCollider;
  deformer: TerrainDeformer;
  waterSystem: PondWaterSystem;
}

/**
 * Pure, frame-rate independent step function for camera-relative 3rd-person WASD exploration.
 */
export function stepWalkState(
  prev: WalkState,
  input: WalkInput,
  dt: number,
  heightFn: (x: number, z: number) => number = groundHeightAt,
  colliderCtx?: WalkColliderContext
): WalkState {
  const safeDt = Math.min(0.1, Math.max(0, dt));
  const moveForward = (input.forward ? 1 : 0) - (input.backward ? 1 : 0);
  const moveRight = (input.right ? 1 : 0) - (input.left ? 1 : 0);

  let vx = 0;
  let vz = 0;
  let nextFacingYaw = prev.facingYaw;
  const mag = Math.hypot(moveForward, moveRight);

  if (mag > 0) {
    const fNorm = moveForward / mag;
    const rNorm = moveRight / mag;
    const fwdX = -Math.sin(prev.yaw);
    const fwdZ = -Math.cos(prev.yaw);
    const rightX = Math.cos(prev.yaw);
    const rightZ = -Math.sin(prev.yaw);

    const maxSpeed = WALK_SPEED * (input.sprint ? WALK_SPRINT_MULTIPLIER : 1);
    vx = (fwdX * fNorm + rightX * rNorm) * maxSpeed;
    vz = (fwdZ * fNorm + rightZ * rNorm) * maxSpeed;

    // Smoothly turn Flower Blouse Girl's body to face her walking direction!
    const targetFacing = Math.atan2(-vx, -vz);
    nextFacingYaw = lerpAngle(prev.facingYaw, targetFacing, 1 - Math.exp(-13 * safeDt));
  }

  const candidateX = prev.x + vx * safeDt;
  const candidateZ = prev.z + vz * safeDt;

  let nextX: number;
  let nextZ: number;
  let targetFootY: number;

  if (colliderCtx) {
    const res = colliderCtx.collider.resolveWalkerMove(
      prev.x,
      prev.y - WALK_EYE_HEIGHT,
      prev.z,
      candidateX,
      candidateZ,
      WALK_EYE_HEIGHT,
      colliderCtx.deformer,
      colliderCtx.waterSystem
    );
    nextX = res.x;
    nextZ = res.z;
    targetFootY = res.footY;
  } else {
    const resolved = resolveWalkCollision(candidateX, candidateZ, heightFn);
    nextX = resolved.x;
    nextZ = resolved.z;
    targetFootY = heightFn(resolved.x, resolved.z);
  }

  const actualDist = Math.hypot(nextX - prev.x, nextZ - prev.z);
  const actualSpeed = safeDt > 1e-5 ? actualDist / safeDt : 0;

  const targetBobPhase =
    actualSpeed > 0.25 ? prev.bobPhase + safeDt * (7.6 + actualSpeed * 0.45) : prev.bobPhase;

  const targetY = targetFootY + WALK_EYE_HEIGHT;
  const smoothY = prev.y + (targetY - prev.y) * (1 - Math.exp(-14 * safeDt));

  return {
    x: nextX,
    y: smoothY,
    z: nextZ,
    yaw: prev.yaw,
    pitch: clamp(prev.pitch, -0.14, 0.92),
    facingYaw: nextFacingYaw,
    cameraDistance: clamp(prev.cameraDistance, THIRD_PERSON_MIN_DIST, THIRD_PERSON_MAX_DIST),
    bobPhase: targetBobPhase,
    speed: actualSpeed,
  };
}

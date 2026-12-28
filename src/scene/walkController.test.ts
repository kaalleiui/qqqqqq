import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeThirdPersonCamera,
  createInitialWalkState,
  resolveWalkCollision,
  stepWalkState,
  WALK_EYE_HEIGHT,
} from './walkController';
import { groundHeightAt, LANDMARKS, WATER_LEVEL } from './terrainMath';

test('walk mode spawns on dry open trail above ground level', () => {
  const state = createInitialWalkState();
  const ground = groundHeightAt(state.x, state.z);
  assert.ok(ground > WATER_LEVEL + 1.5, 'spawn must be on dry elevated meadow');
  assert.ok(Math.abs(state.y - (ground + WALK_EYE_HEIGHT)) < 1e-4);
});

test('WASD forward movement advances along yaw and follows terrain height smoothly', () => {
  let state = createInitialWalkState();
  const startZ = state.z;
  for (let i = 0; i < 30; i++) {
    state = stepWalkState(
      state,
      { forward: true, backward: false, left: false, right: false },
      0.033
    );
  }
  assert.ok(state.z < startZ - 3.0, 'moving forward with yaw near 0 should advance along -Z');
  const ground = groundHeightAt(state.x, state.z);
  assert.ok(state.y > ground + 1.2 && state.y < ground + 2.6, 'eye height stays grounded');
  assert.ok(state.speed > 4.0, 'speed reflects forward motion');
});

test('3rd-person character smoothly turns to face movement direction and camera stays above terrain', () => {
  let state = createInitialWalkState();
  for (let i = 0; i < 20; i++) {
    state = stepWalkState(
      state,
      { forward: false, backward: true, left: false, right: false },
      0.033
    );
  }
  // Moving backward with yaw ~0 faces +Z (approx +-PI radians)
  const angleFromBack = Math.abs(Math.atan2(Math.sin(state.facingYaw - Math.PI), Math.cos(state.facingYaw - Math.PI)));
  assert.ok(angleFromBack < 0.35, `character should turn to face walking direction, got angle diff ${angleFromBack}`);

  const cam = computeThirdPersonCamera(state);
  const camGround = groundHeightAt(cam.camX, cam.camZ);
  assert.ok(cam.camY >= camGround + 0.65, '3rd-person camera must never clip underground');
  const distToChar = Math.hypot(cam.camX - state.x, cam.camZ - state.z);
  assert.ok(distToChar > 3.0 && distToChar < 12.5, '3rd-person camera orbits behind character at follow distance');
});

test('walk collision keeps explorer outside clockhouse walls and out of deep cove water', () => {
  const insideHouse = resolveWalkCollision(LANDMARKS.clockhouse.x + 0.5, LANDMARKS.clockhouse.z + 0.5);
  const distFromHouse = Math.hypot(
    insideHouse.x - LANDMARKS.clockhouse.x,
    insideHouse.z - LANDMARKS.clockhouse.z
  );
  assert.ok(distFromHouse >= 4.35, 'explorer must be pushed outside clockhouse solid footprint');

  const inDeepSea = resolveWalkCollision(36, -8);
  assert.ok(
    groundHeightAt(inDeepSea.x, inDeepSea.z) >= WATER_LEVEL + 0.2,
    'explorer cannot walk into deep cove water'
  );
});

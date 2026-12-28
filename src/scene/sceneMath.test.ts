import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WATER_LEVEL,
  LANDMARKS,
  groundHeightAt,
  groundNormalAt,
  pathFactorAt,
  coveMaskAt,
  waterDepthAt,
} from './terrainMath';
import {
  LIGHTING_PRESETS,
  CAMERA_PRESETS,
  sunDirectionFromAngles,
  hexToRgb,
  lerpRgb,
} from './lightingPresets';
import {
  generateLightningBolt,
  evaluateLightningEnvelope,
} from './lightningGenerator';

test('terrain heightmap is finite, continuous, and places landmarks above water', () => {
  const houseH = groundHeightAt(LANDMARKS.clockhouse.x, LANDMARKS.clockhouse.z);
  const oakH = groundHeightAt(LANDMARKS.heroOak.x, LANDMARKS.heroOak.z);
  const coveH = groundHeightAt(LANDMARKS.coveCenter.x, LANDMARKS.coveCenter.z);

  assert.ok(Number.isFinite(houseH), 'clockhouse elevation must be finite');
  assert.ok(houseH > WATER_LEVEL + 4, 'clockhouse must sit high above water');
  assert.ok(oakH > WATER_LEVEL + 5, 'hero oak must sit on elevated ridge');
  assert.ok(coveH < WATER_LEVEL, 'coastal cove seabed must lie below water level');
  assert.ok(waterDepthAt(LANDMARKS.coveCenter.x, LANDMARKS.coveCenter.z) > 0.5);
  assert.equal(waterDepthAt(LANDMARKS.clockhouse.x, LANDMARKS.clockhouse.z), 0);
});

test('terrain normals are normalized upward vectors and path factor stays in [0,1]', () => {
  const n = groundNormalAt(0, 0);
  const len = Math.hypot(n.x, n.y, n.z);
  assert.ok(Math.abs(len - 1) < 1e-5, 'normal vector must have unit length');
  assert.ok(n.y > 0, 'normal vector must point upward');

  for (let x = -30; x <= 40; x += 7) {
    for (let z = -30; z <= 30; z += 7) {
      const p = pathFactorAt(x, z);
      const c = coveMaskAt(x, z);
      assert.ok(p >= 0 && p <= 1, 'path factor must be clamped to [0,1]');
      assert.ok(c >= 0 && c <= 1, 'cove mask must be clamped to [0,1]');
    }
  }
});

test('lighting presets and sun direction math produce valid normalized vectors and colors', () => {
  assert.equal(Object.keys(LIGHTING_PRESETS).length, 4);
  assert.ok(CAMERA_PRESETS.length >= 5);

  for (const preset of Object.values(LIGHTING_PRESETS)) {
    const dir = sunDirectionFromAngles(preset.sunElevationDeg, preset.sunAzimuthDeg);
    const len = Math.hypot(dir.x, dir.y, dir.z);
    assert.ok(Math.abs(len - 1) < 1e-5, `sun direction for ${preset.id} must be unit length`);
    assert.ok(dir.y > 0, `sun direction for ${preset.id} should be above horizon`);
  }

  const c1 = hexToRgb('#000000');
  const c2 = hexToRgb('#ffffff');
  const mid = lerpRgb(c1, c2, 0.5);
  assert.ok(Math.abs(mid.r - 0.5) < 1e-5);
  assert.ok(Math.abs(mid.g - 0.5) < 1e-5);
  assert.ok(Math.abs(mid.b - 0.5) < 1e-5);
});

test('lightning generator creates connected main trunk from cloud to ground with branches', () => {
  const boltA = generateLightningBolt(1337, { x: 10, z: -12 });
  const boltB = generateLightningBolt(1337, { x: 10, z: -12 });

  assert.deepEqual(boltA, boltB, 'same seed must generate deterministic bolt');
  assert.ok(boltA.origin.y > 40, 'bolt should originate high in storm clouds');
  assert.ok(boltA.target.y >= WATER_LEVEL, 'bolt target should land on terrain or sea');

  const mainSegs = boltA.segments.filter((s) => s.generation === 0);
  assert.equal(mainSegs.length, 16, 'main trunk should have 16 subdivided segments');
  assert.deepEqual(mainSegs[0].start, boltA.origin);
  assert.deepEqual(mainSegs[mainSegs.length - 1].end, boltA.target);

  for (let i = 0; i < mainSegs.length - 1; i++) {
    assert.deepEqual(mainSegs[i].end, mainSegs[i + 1].start, 'main trunk segments must connect');
  }
});

test('lightning flicker envelope peaks sharply and decays cleanly to zero', () => {
  const start = evaluateLightningEnvelope(0);
  const peak = evaluateLightningEnvelope(0.06);
  const restrike = evaluateLightningEnvelope(0.22);
  const tail = evaluateLightningEnvelope(0.9);
  const end = evaluateLightningEnvelope(1.0);

  assert.equal(start.boltIntensity, 0);
  assert.ok(peak.boltIntensity > 0.9, 'peak should reach near maximum intensity');
  assert.ok(restrike.boltIntensity > 0.5, 'restrike pulse should be visible');
  assert.ok(tail.boltIntensity < 0.08, 'tail should decay smoothly');
  assert.equal(end.boltIntensity, 0);
  assert.equal(end.flashIntensity, 0);
});

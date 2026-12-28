import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainDeformer } from './terrainDeform';
import { generateHouseSpec } from './houseGenerator';
import { groundHeightAt, WATER_LEVEL } from './terrainMath';
import { createInitialWalkState, stepWalkState } from './walkController';

test('TerrainDeformer lowers elevation and raises digMask inside brush radius', () => {
  const deformer = new TerrainDeformer(128);
  const cx = 2.0;
  const cz = 8.0;
  const beforeY = deformer.heightAt(cx, cz);

  assert.equal(deformer.version, 0);
  const res = deformer.applyBrush(cx, cz, 4.0, 1.5);
  assert.equal(res.changed, true);
  assert.equal(deformer.version, 1);

  const afterY = deformer.heightAt(cx, cz);
  assert.ok(afterY < beforeY - 1.1, `Expected crater center to drop >1.1m (got ${beforeY - afterY})`);
  assert.ok(deformer.sampleDigMask(cx, cz) > 0.7, 'Expected exposed soil digMask at crater center');

  // Distant untouched point remains unchanged
  assert.equal(deformer.sampleDelta(-30, -30), 0);
  assert.equal(deformer.sampleDigMask(-30, -30), 0);
});

test('TerrainDeformer reaches water table on deep dig, raises on negative depth, and resets cleanly', () => {
  const deformer = new TerrainDeformer(64);
  const cx = 12.0;
  const cz = 6.0;

  let hitWater = false;
  for (let i = 0; i < 6; i++) {
    const res = deformer.applyBrush(cx, cz, 4.5, 2.2, 12.0);
    if (res.hitWaterTable) hitWater = true;
  }
  assert.equal(hitWater, true, 'Deep digging near meadow edge should hit groundwater table');
  assert.ok(deformer.heightAt(cx, cz) <= WATER_LEVEL + 0.1);

  const lowestY = deformer.heightAt(cx, cz);
  deformer.applyBrush(cx, cz, 4.5, -2.0, 12.0);
  assert.ok(deformer.heightAt(cx, cz) > lowestY + 1.2, 'Negative depth should raise terrain');

  deformer.reset();
  assert.equal(deformer.sampleDelta(cx, cz), 0);
  assert.equal(deformer.sampleDigMask(cx, cz), 0);
  assert.equal(deformer.heightAt(cx, cz), groundHeightAt(cx, cz));
});

test('generateHouseSpec is deterministic, produces archetype features, and varies across seeds', () => {
  const tavernA = generateHouseSpec(2025, 'tavern');
  const tavernB = generateHouseSpec(2025, 'tavern');
  assert.deepEqual(tavernA, tavernB);
  assert.equal(tavernA.archetype, 'tavern');
  assert.equal(tavernA.hasBarrelRack, true);
  assert.equal(tavernA.hasBarrelEmblem, true);
  assert.ok(tavernA.barrelCount >= 4);

  const windmill = generateHouseSpec(3031, 'windmill');
  assert.equal(windmill.archetype, 'windmill');
  assert.equal(windmill.hasGrainShed, true);
  assert.equal(windmill.hasHoistCrane, true);
  assert.ok(windmill.sailSpeed > 0.3);

  const specs = Array.from({ length: 12 }, (_, i) => generateHouseSpec(100 + i * 97));
  const uniqueArchetypes = new Set(specs.map((s) => s.archetype));
  assert.ok(uniqueArchetypes.size >= 2, 'Randomized seeds should generate multiple house archetypes');
  for (const s of specs) {
    assert.ok(s.width >= 3.5 && s.width <= 7.0);
    assert.ok(s.wallHeight >= 2.2 && s.wallHeight <= 10.5);
    assert.ok(s.scale >= 0.8 && s.scale <= 1.2);
  }
});

test('Walk controller follows live TerrainDeformer height changes', () => {
  const deformer = new TerrainDeformer(64);
  const start = createInitialWalkState((x, z) => deformer.heightAt(x, z));
  deformer.applyBrush(start.x, start.z, 5.0, 1.8);

  let state = start;
  for (let i = 0; i < 30; i++) {
    state = stepWalkState(
      state,
      { forward: false, backward: false, left: false, right: false },
      0.05,
      (x, z) => deformer.heightAt(x, z)
    );
  }
  assert.ok(
    state.y < start.y - 1.2,
    `Walk eye height should descend into dug crater (before=${start.y}, after=${state.y})`
  );
});

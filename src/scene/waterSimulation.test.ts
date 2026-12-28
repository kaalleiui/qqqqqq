import test from 'node:test';
import assert from 'node:assert/strict';
import { TerrainDeformer } from './terrainDeform';
import { WaterFlowSimulation } from './waterSimulation';
import { DRY_WATER_LEVEL } from './villageStorage';

test('water poured on a hill flows downhill along terrain gradient', () => {
  const deformer = new TerrainDeformer(128, 190, 256);
  // Carve a clear downhill channel from (-10, 6) toward (-2, 6)
  for (let x = -12; x <= 0; x += 2) {
    const depthBias = (x + 12) * 0.14;
    deformer.applySculptStroke('dig', x, 6, 3.2, 0.8 + depthBias);
  }

  const sim = new WaterFlowSimulation();
  const poured = sim.pourWater(-10, 6, 2.6, 1.4, deformer);
  assert.equal(poured, true);
  assert.equal(sim.hasActiveWater, true);

  const startSample = sim.sampleAt(-10, 6);
  assert.ok(startSample.depth > 0.5, 'Water should be present at pour site');

  // Step simulation forward ~2.0 seconds
  for (let i = 0; i < 60; i++) {
    sim.step(1 / 30, deformer);
  }

  // Water must have moved downhill into the deeper lower end of the carved channel
  const downhillSample = sim.sampleAt(-2, 6);
  assert.ok(
    downhillSample.depth > 0.05,
    `Expected water to flow downhill to (-2, 6), got depth=${downhillSample.depth}`
  );
});

test('continuous water spring feeds a flowing stream and remains numerically stable', () => {
  const deformer = new TerrainDeformer(128, 190, 256);
  const sim = new WaterFlowSimulation();

  const res = sim.addSpring(-8, 10, deformer, 1.8);
  assert.equal(res.ok, true);
  assert.equal(sim.springs.length, 1);

  const volStart = sim.getTotalVolume();
  for (let i = 0; i < 180; i++) {
    sim.step(1 / 30, deformer);
  }
  const volEnd = sim.getTotalVolume();
  assert.ok(volEnd > volStart, 'Active spring should continuously add flowing water volume');

  // Check strict numerical stability (zero NaNs or negative depths)
  let maxSpeed = 0;
  for (let i = 0; i < sim.depth.length; i++) {
    assert.ok(Number.isFinite(sim.depth[i]) && sim.depth[i] >= 0, 'Depth must stay finite & >= 0');
    assert.ok(Number.isFinite(sim.velX[i]) && Number.isFinite(sim.velZ[i]), 'Velocity must be finite');
    maxSpeed = Math.max(maxSpeed, Math.hypot(sim.velX[i], sim.velZ[i]));
  }
  assert.ok(maxSpeed > 0.08, `Expected non-zero flow speed from spring, got ${maxSpeed}`);
});

test('draining clears nearby springs and simulated water cleanly', () => {
  const deformer = new TerrainDeformer(128, 190, 256);
  const sim = new WaterFlowSimulation();

  sim.addSpring(0, 12, deformer, 1.5);
  assert.equal(sim.springs.length, 1);

  const drained = sim.drainAt(0, 12, 4.5);
  assert.equal(drained, true);
  assert.equal(sim.springs.length, 0);
  assert.equal(sim.waterSurfaceAt(0, 12), DRY_WATER_LEVEL);
});

test('cloneState and restoreState round-trip water depth and springs', () => {
  const deformer = new TerrainDeformer(128, 190, 256);
  const sim = new WaterFlowSimulation();

  sim.addSpring(-4, 14, deformer, 1.6);
  for (let i = 0; i < 15; i++) sim.step(1 / 30, deformer);

  const snap = sim.cloneState();
  const volBefore = sim.getTotalVolume();

  sim.clear();
  assert.equal(sim.getTotalVolume(), 0);
  assert.equal(sim.springs.length, 0);

  sim.restoreState(snap, deformer);
  assert.equal(sim.springs.length, 1);
  assert.ok(Math.abs(sim.getTotalVolume() - volBefore) < 0.001);
});

test('water placed at top of natural hillside flows visibly downhill >= 8 meters within 2.5 seconds', () => {
  const deformer = new TerrainDeformer(128, 190, 256);
  const sim = new WaterFlowSimulation();

  // Place a spring on the upper eastern meadow slope sloping down toward the coastal cove
  const res = sim.addSpring(8, 2, deformer, 2.6);
  assert.equal(res.ok, true);
  const startH = deformer.heightAt(8, 2);

  for (let i = 0; i < 75; i++) {
    sim.step(1 / 30, deformer);
  }

  // Find the farthest active water cell that is lower in elevation than the spring source
  let maxDownhillDist = 0;
  let lowestWetH = startH;
  for (let iz = 0; iz < sim.gridSize; iz++) {
    const wz = sim.cellCenterZ(iz);
    for (let ix = 0; ix < sim.gridSize; ix++) {
      const idx = iz * sim.gridSize + ix;
      if (sim.depth[idx] > 0.015) {
        const wx = sim.cellCenterX(ix);
        const h = sim.terrainH[idx];
        if (h < startH - 0.5) {
          maxDownhillDist = Math.max(maxDownhillDist, Math.hypot(wx - 8, wz - 2));
          lowestWetH = Math.min(lowestWetH, h);
        }
      }
    }
  }

  assert.ok(
    maxDownhillDist >= 8.0,
    `Expected water to flow >= 8m downhill from hillside spring, got ${maxDownhillDist.toFixed(2)}m`
  );
  assert.ok(
    lowestWetH < startH - 1.0,
    `Expected water to drop > 1m vertically downhill, startH=${startH.toFixed(2)}, lowestWetH=${lowestWetH.toFixed(2)}`
  );
});

test('flowing stream collides with solid building OBB and routes around it without entering interior', () => {
  const deformer = new TerrainDeformer(128, 190, 256);
  const sim = new WaterFlowSimulation();

  // Place a solid building directly downhill at (11, 2) from a spring at (5, 2)
  sim.syncObstacles(
    [{ x: 11, z: 2, rotationY: 0, halfW: 2.8, halfD: 2.8 }],
    [{ x: 7, z: 5, radius: 1.5 }]
  );

  // Attempting to place a spring inside the building must be rejected
  const blockedSpring = sim.addSpring(11, 2, deformer, 2.4);
  assert.equal(blockedSpring.ok, false);

  // Place spring uphill at (5, 2) and run 3 seconds of flow
  const springRes = sim.addSpring(5, 2, deformer, 2.6);
  assert.equal(springRes.ok, true);

  for (let i = 0; i < 90; i++) {
    sim.step(1 / 30, deformer);
  }

  // Interior of the building OBB must remain 100% dry
  const insideBuilding = sim.sampleAt(11, 2);
  assert.equal(insideBuilding.depth, 0, `Expected building interior to stay dry, got ${insideBuilding.depth}`);

  // Water must have diverted around the sides (z < -1 or z > 5) near x=11..15
  let divertedWater = 0;
  for (let z = -6; z <= 10; z += 1.5) {
    if (z >= -1 && z <= 5) continue;
    divertedWater = Math.max(divertedWater, sim.sampleAt(11, z).depth, sim.sampleAt(13, z).depth);
  }
  assert.ok(
    divertedWater > 0.02,
    `Expected stream to split and flow around the building obstacle, max side depth=${divertedWater}`
  );
});


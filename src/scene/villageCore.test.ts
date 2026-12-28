import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TerrainDeformer, PAINT_TEX_SIZE } from './terrainDeform';
import { UndoStack } from './undoStack';
import {
  compressTerrainState,
  decompressTerrainState,
  DRY_WATER_LEVEL,
  encodeNumberRle,
  decodeNumberRle,
  MAX_IMPORT_BYTES,
  saveVillageSlot,
  validateImportedSnapshot,
  VILLAGE_SCHEMA_VERSION,
  VillageSnapshotV1,
} from './villageStorage';
import { PondWaterSystem, MAX_BASIN_CELLS } from './pondWaterSystem';
import {
  BridgeCollider,
  projectPointOnBridge,
  WorldCollider,
} from './worldCollider';
import { generateHouseSpec } from './houseGenerator';

describe('Dual-Resolution TerrainDeformer & Protected Footprints', () => {
  it('sculpts dig/raise/smooth/grass/path with dirty rects and protects building footprints', () => {
    const deformer = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    const hBefore = deformer.heightAt(0, 0);

    // Protect (0, 0) with radius 4m, dig right on top -> center should remain locked!
    const lockedRes = deformer.applySculptStroke('dig', 0, 0, 3.5, 1.0, [
      { x: 0, z: 0, radius: 4.0 },
    ]);
    assert.equal(lockedRes.changed, false);
    assert.ok(Math.abs(deformer.heightAt(0, 0) - hBefore) < 1e-4);

    // Unprotected dig at (-6, 6) lowers terrain and raises digMask
    const digRes = deformer.applySculptStroke('dig', -6, 6, 4.5, 1.2);
    assert.equal(digRes.changed, true);
    assert.ok(digRes.dirtyRect !== null);
    assert.ok(deformer.sampleDelta(-6, 6) < -0.5);
    assert.ok(deformer.sampleDigMask(-6, 6) > 0.3);

    // Paint grass over dug soil -> grassMask increases and digMask decreases
    const grassRes = deformer.applySculptStroke('grass', -6, 6, 4.5, 1.0);
    assert.equal(grassRes.paintChanged, true);
    assert.ok(deformer.sampleGrassMask(-6, 6) > 0.4);
    assert.ok(deformer.sampleDigMask(-6, 6) < 0.25);

    // Paint footpath to trail & flatten pad
    const padRect = deformer.flattenPad(-10, 10, 2.5, 5.0);
    assert.ok(padRect !== null);
    const pathPainted = deformer.paintFootpathToTrail(-10, 10, 1, 0);
    assert.equal(pathPainted, true);
    assert.ok(deformer.samplePathMask(-9.4, 10) > 0.2);
  });
});

describe('Bounded UndoStack', () => {
  it('supports push, undo, redo, and enforces max history cap', () => {
    const stack = new UndoStack<number>(3);
    assert.equal(stack.canUndo, false);
    assert.equal(stack.canRedo, false);

    stack.push(1);
    stack.push(2);
    stack.push(3);
    stack.push(4); // evicts 1
    assert.equal(stack.undoDepth, 3);

    const u1 = stack.undo(5);
    assert.equal(u1, 4);
    assert.equal(stack.canRedo, true);

    const u2 = stack.undo(4);
    assert.equal(u2, 3);
    const u3 = stack.undo(3);
    assert.equal(u3, 2);
    // 1 was evicted due to cap=3
    assert.equal(stack.undo(2), null);

    const r1 = stack.redo(2);
    assert.equal(r1, 3);
    // Pushing a new edit clears redo branch
    stack.push(99);
    assert.equal(stack.canRedo, false);
  });
});

describe('VillageStorage RLE Compression, grassMask Round-Trip & Strict Validation', () => {
  it('round-trips deltas, digMask, pathMask, and grassMask faithfully via RLE', () => {
    const rle = encodeNumberRle([0, 0, 0, 5, 5, -2, 0]);
    const decoded = decodeNumberRle(rle, 7);
    assert.deepEqual(decoded, [0, 0, 0, 5, 5, -2, 0]);

    const d1 = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    d1.applySculptStroke('dig', -4, 4, 4.0, 1.0);
    d1.applySculptStroke('path', 2, 8, 3.0, 1.0);
    d1.applySculptStroke('grass', -12, -8, 4.0, 1.0);

    const compressed = compressTerrainState(d1);
    assert.ok(compressed.grassMaskRle.length > 0);
    assert.ok(compressed.deltasRle.length < d1.deltas.length);

    const restored = decompressTerrainState(compressed, 128, PAINT_TEX_SIZE);
    assert.ok(restored !== null);

    const d2 = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    d2.restoreState(restored!);

    assert.ok(Math.abs(d2.sampleDelta(-4, 4) - d1.sampleDelta(-4, 4)) < 0.02);
    assert.ok(Math.abs(d2.samplePathMask(2, 8) - d1.samplePathMask(2, 8)) < 0.02);
    assert.ok(Math.abs(d2.sampleGrassMask(-12, -8) - d1.sampleGrassMask(-12, -8)) < 0.02);
  });

  it('rejects malformed JSON, oversized imports, wrong schemaVersion, and DRY_WATER_LEVEL basins without throwing', () => {
    assert.equal(validateImportedSnapshot('{bad json').ok, false);
    assert.equal(validateImportedSnapshot('x'.repeat(MAX_IMPORT_BYTES + 10)).ok, false);

    const d = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    const validSnap: VillageSnapshotV1 = {
      schemaVersion: VILLAGE_SCHEMA_VERSION,
      id: 'slot-1',
      name: 'Test Village',
      savedAt: new Date().toISOString(),
      mood: 'golden',
      villageSeed: 1234,
      structures: [
        {
          kind: 'bridge',
          id: 'br-1',
          seed: 7,
          startX: -5,
          startZ: 4,
          endX: 5,
          endZ: 4,
          archHeight: 2.2,
          deckWidth: 2.8,
        },
      ],
      terrain: compressTerrainState(d),
      waterBasins: [{ id: 'p1', seedX: 0, seedZ: 0, surfaceY: 0.0 }], // 0.0m is a REAL elevation, NOT dry!
    };

    const okRes = validateImportedSnapshot(JSON.stringify(validSnap));
    assert.equal(okRes.ok, true);
    assert.equal(okRes.snapshot?.waterBasins[0].surfaceY, 0.0);

    // Wrong schemaVersion rejected
    const badSchema = { ...validSnap, schemaVersion: 99 };
    assert.equal(validateImportedSnapshot(JSON.stringify(badSchema)).ok, false);

    // Dry sentinel -9999 rejected as a saved water basin elevation
    const badBasin = {
      ...validSnap,
      waterBasins: [{ id: 'p-dry', seedX: 0, seedZ: 0, surfaceY: DRY_WATER_LEVEL }],
    };
    assert.equal(validateImportedSnapshot(JSON.stringify(badBasin)).ok, false);
  });

  it('handles QuotaExceededError gracefully when browser storage is full', () => {
    const d = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    const snap: VillageSnapshotV1 = {
      schemaVersion: VILLAGE_SCHEMA_VERSION,
      id: 'quota-test',
      name: 'Full Storage Test',
      savedAt: new Date().toISOString(),
      mood: 'noon',
      villageSeed: 42,
      structures: [],
      terrain: compressTerrainState(d),
      waterBasins: [],
    };

    const fullStorage = {
      length: 0,
      clear() {},
      key() {
        return null;
      },
      removeItem() {},
      getItem() {
        return null;
      },
      setItem() {
        throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
      },
    } as unknown as Storage;

    const res = saveVillageSlot(snap, fullStorage);
    assert.equal(res.ok, false);
    assert.equal(res.quotaExceeded, true);
    assert.ok(res.error && res.error.includes('full'));
  });
});

describe('PondWaterSystem Watershed Rim-Spill & Breach Draining', () => {
  it('rejects open hillside, fills enclosed crater below rim, and drains cleanly when rim is breached', () => {
    const deformer = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    const ponds = new PondWaterSystem(128, 190);

    // Clicking undisturbed open ground must reject cleanly
    const openRes = ponds.fillBasinAt(deformer, 0, 14);
    assert.equal(openRes.ok, false);
    assert.equal(ponds.basins.length, 0);

    // Dig a clear enclosed basin on the flat meadow near (-4, 8)
    for (let k = 0; k < 4; k++) {
      deformer.applyBrush(-4, 8, 5.2, 1.35);
    }

    const fillRes = ponds.fillBasinAt(deformer, -4, 8);
    assert.equal(fillRes.ok, true);
    assert.equal(ponds.basins.length, 1);
    assert.ok(fillRes.basin!.cells.length <= MAX_BASIN_CELLS);
    const filledSurfaceY = fillRes.basin!.surfaceY;
    assert.ok(filledSurfaceY > deformer.heightAt(-4, 8) + 0.15);

    // Carve a deep breach channel downhill toward the eastern cove to break the rim
    for (let x = -4; x <= 26; x += 2.2) {
      for (let k = 0; k < 5; k++) {
        deformer.applyBrush(x, 8, 3.8, 1.5);
      }
    }

    const changed = ponds.recalculateAllBasins(deformer);
    assert.equal(changed, true);
    // Breached pond either drained completely or lowered significantly below its original surface
    if (ponds.basins.length > 0) {
      assert.ok(ponds.basins[0].surfaceY < filledSurfaceY - 0.1);
    }
  });
});

describe('WorldCollider Over/Under Stone Bridge, Buildings & Deep Pond Collision', () => {
  it('slides around buildings, blocks deep ponds, and supports walking OVER and UNDER an arched stone bridge', () => {
    const deformer = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    const ponds = new PondWaterSystem(128, 190);
    const collider = new WorldCollider();

    // Dig a deep enclosed pond around (0, 6) and fill it
    for (let k = 0; k < 4; k++) {
      deformer.applyBrush(0, 6, 4.8, 1.45);
    }
    const fillRes = ponds.fillBasinAt(deformer, 0, 6);
    assert.equal(fillRes.ok, true);

    // Place a building collider at (-14, 10) and a high arched Stone Bridge spanning (-6, 6) -> (6, 6) across the pond!
    const startY = deformer.heightAt(-6, 6);
    const endY = deformer.heightAt(6, 6);
    const bridge: BridgeCollider = {
      id: 'test-bridge',
      startX: -6,
      startZ: 6,
      endX: 6,
      endZ: 6,
      startY,
      endY,
      archHeight: 3.4,
      deckWidth: 2.8,
    };
    collider.setStructures(
      [{ id: 'b1', x: -14, z: 10, rotationY: 0, halfW: 2.2, halfD: 2.2, radius: 3.2 }],
      [bridge]
    );

    // 1. Building OBB pushes walker outside footprint
    const wallRes = collider.resolveWalkerMove(
      -10.5,
      deformer.heightAt(-10.5, 10),
      10,
      -13.2,
      10,
      1.72,
      deformer,
      ponds
    );
    assert.equal(wallRes.blockedByWall, true);
    assert.ok(wallRes.x > -12.0);

    // 2. Walking ONTO the bridge from Bank A lets walker cross safely OVER the deep pond!
    const midProj = projectPointOnBridge(bridge, 0, 6);
    const overRes = collider.resolveWalkerMove(
      -1.0,
      midProj.deckY - 0.1,
      6,
      0,
      6,
      1.72,
      deformer,
      ponds
    );
    assert.equal(overRes.onBridge, true);
    assert.equal(overRes.blockedByWater, false);
    assert.ok(overRes.footY >= midProj.deckY - 0.05);

    // 3. Walking UNDER the tall central arch on a dry sunken path succeeds without hitting the deck!
    const dryPonds = new PondWaterSystem(128, 190);
    const lowFloorY = midProj.archBottomY - 2.4;
    const underRes = collider.resolveWalkerMove(
      0,
      lowFloorY,
      4.5,
      0,
      6.0,
      1.72,
      deformer,
      dryPonds
    );
    assert.equal(underRes.underBridge, true);
    assert.equal(underRes.onBridge, false);

    // 4. Walker trapped inside building gets rescued cleanly
    const rescued = collider.rescueStuckWalker(-14, deformer.heightAt(-14, 10), 10, 1.72, deformer, ponds);
    assert.equal(rescued.rescued, true);
    assert.ok(Math.hypot(rescued.x - -14, rescued.z - 10) >= 2.2);
  });
});

describe('Bakery & Lighthouse Deterministic House Archetypes', () => {
  it('generates deterministic specs for bakery and lighthouse archetypes', () => {
    const b1 = generateHouseSpec(555, 'bakery');
    const b2 = generateHouseSpec(555, 'bakery');
    assert.equal(b1.archetype, 'bakery');
    assert.deepEqual(b1, b2);

    const l1 = generateHouseSpec(777, 'lighthouse');
    const l2 = generateHouseSpec(777, 'lighthouse');
    assert.equal(l1.archetype, 'lighthouse');
    assert.deepEqual(l1, l2);
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFlowerBlouseGirlSlices,
  SPRITE_CHARACTER_HEIGHT,
  SPRITE_SLICE_COUNT,
} from './spriteStackCharacter';

test('Flower Blouse Girl sprite stack generates all 7 articulated parts spanning 36 layers', () => {
  const parts = buildFlowerBlouseGirlSlices();
  assert.equal(parts.length, 7);

  const ids = new Set(parts.map((p) => p.id));
  for (const required of ['leftLeg', 'rightLeg', 'torso', 'leftArm', 'rightArm', 'head', 'hairTail'] as const) {
    assert.ok(ids.has(required), `missing articulated part ${required}`);
  }

  let minY = Infinity;
  let maxY = -Infinity;
  let totalVoxels = 0;
  const distinctColors = new Set<string>();

  for (const part of parts) {
    assert.ok(part.voxels.length > 15, `part ${part.id} should contain substantial pixel slices`);
    for (const v of part.voxels) {
      minY = Math.min(minY, v.y);
      maxY = Math.max(maxY, v.y);
      totalVoxels += 1;
      distinctColors.add(v.color);
    }
  }

  assert.equal(minY, 0, 'shoes should start cleanly at slice 0');
  assert.equal(maxY, SPRITE_SLICE_COUNT - 1, 'hair crown should reach top slice');
  assert.ok(totalVoxels >= 900, `expected rich voxel count (>=900), got ${totalVoxels}`);
  assert.ok(distinctColors.size >= 14, 'palette should capture shoes, socks, skirt, floral blouse, bows, face, and wavy hair');
  assert.ok(SPRITE_CHARACTER_HEIGHT > 1.4 && SPRITE_CHARACTER_HEIGHT < 1.85);
});

import { TerrainDeformer } from './terrainDeform';
import { clamp, WATER_LEVEL } from './terrainMath';
import { DRY_WATER_LEVEL, MAX_SAVED_BASINS, SavedWaterBasin } from './villageStorage';

export const MAX_BASIN_CELLS = 1200;
export const MIN_BASIN_DEPTH = 0.25;
export const RIM_FREEBOARD = 0.14;

export interface WaterBasinRuntime {
  id: string;
  seedX: number;
  seedZ: number;
  surfaceY: number;
  cells: number[]; // grid indices into (segments+1)^2
}

export interface FillWaterResult {
  ok: boolean;
  reason?: 'open_ground' | 'too_shallow' | 'too_large' | 'below_sea' | 'max_basins';
  message: string;
  basin?: WaterBasinRuntime;
}

interface HeapNode {
  idx: number;
  h: number;
}

class MinHeightHeap {
  private readonly items: HeapNode[] = [];

  public get length(): number {
    return this.items.length;
  }

  public push(node: HeapNode): void {
    this.items.push(node);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[p].h <= this.items[i].h) break;
      const tmp = this.items[p];
      this.items[p] = this.items[i];
      this.items[i] = tmp;
      i = p;
    }
  }

  public pop(): HeapNode | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && this.items[l].h < this.items[smallest].h) smallest = l;
        if (r < n && this.items[r].h < this.items[smallest].h) smallest = r;
        if (smallest === i) break;
        const tmp = this.items[i];
        this.items[i] = this.items[smallest];
        this.items[smallest] = tmp;
        i = smallest;
      }
    }
    return top;
  }
}

/**
 * Pure deterministic Enclosed Pond & Level Canal Water System.
 * Uses a watershed min-heap rim-spill solver on the sculpted heightfield:
 * - Only fills enclosed depressions below their lowest rim saddle (never fakes downhill rivers)
 * - Uses DRY_WATER_LEVEL (-9999) for dry cells (never 0, which can be a valid real elevation)
 * - Caps basin area at MAX_BASIN_CELLS and rejects open hillsides cleanly
 * - Re-evaluates basins at stroke end so digging a breach drains the pond naturally
 */
export class PondWaterSystem {
  public readonly segments: number;
  public readonly size: number;
  public readonly halfSize: number;
  public readonly step: number;
  public readonly waterElevation: Float32Array;
  public readonly basins: WaterBasinRuntime[] = [];
  private idCounter = 0;
  private flowWaterSampler: ((x: number, z: number) => number) | null = null;

  constructor(segments = 128, size = 190) {
    this.segments = segments;
    this.size = size;
    this.halfSize = size * 0.5;
    this.step = size / segments;
    this.waterElevation = new Float32Array((segments + 1) * (segments + 1));
    this.waterElevation.fill(DRY_WATER_LEVEL);
  }

  private gridHeight(deformer: TerrainDeformer, ix: number, iz: number): number {
    const wx = -this.halfSize + ix * this.step;
    const wz = -this.halfSize + iz * this.step;
    return deformer.heightAt(wx, wz);
  }

  /**
   * Computes the enclosed basin around (seedX, seedZ) via rising-level watershed expansion.
   */
  private solveBasin(
    deformer: TerrainDeformer,
    seedX: number,
    seedZ: number
  ): { ok: true; surfaceY: number; cells: number[] } | { ok: false; reason: FillWaterResult['reason']; message: string } {
    const stride = this.segments + 1;
    let seedIx = clamp(Math.round((seedX + this.halfSize) / this.step), 1, this.segments - 1);
    let seedIz = clamp(Math.round((seedZ + this.halfSize) / this.step), 1, this.segments - 1);
    let seedH = this.gridHeight(deformer, seedIx, seedIz);

    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];

    // Step down into the local pit floor so clicking on a crater wall still finds the basin bottom
    for (let step = 0; step < 8; step++) {
      let bestIx = seedIx;
      let bestIz = seedIz;
      let bestH = seedH;
      for (let d = 0; d < 4; d++) {
        const nx = seedIx + dirs[d][0];
        const nz = seedIz + dirs[d][1];
        if (nx <= 0 || nx >= this.segments || nz <= 0 || nz >= this.segments) continue;
        const nh = this.gridHeight(deformer, nx, nz);
        if (nh < bestH - 0.01) {
          bestH = nh;
          bestIx = nx;
          bestIz = nz;
        }
      }
      if (bestIx === seedIx && bestIz === seedIz) break;
      seedIx = bestIx;
      seedIz = bestIz;
      seedH = bestH;
    }

    const total = stride * stride;
    const visited = new Uint8Array(total);
    const heap = new MinHeightHeap();
    const startIdx = seedIz * stride + seedIx;
    visited[startIdx] = 1;
    heap.push({ idx: startIdx, h: seedH });

    const popped: HeapNode[] = [];
    let maxPoppedH = seedH;
    let spillFound = false;
    let rimY = seedH;

    while (heap.length > 0) {
      const cur = heap.pop()!;
      const ix = cur.idx % stride;
      const iz = (cur.idx - ix) / stride;

      // Hit world edge before finding an enclosing rim -> open outlet
      if (ix <= 0 || ix >= this.segments || iz <= 0 || iz >= this.segments) {
        rimY = maxPoppedH;
        spillFound = true;
        break;
      }

      // First cell lower than our highest crossed saddle -> water has crested the rim and spilled!
      if (cur.h < maxPoppedH - 0.03) {
        rimY = maxPoppedH;
        spillFound = true;
        break;
      }

      if (cur.h > maxPoppedH) {
        maxPoppedH = cur.h;
      }

      popped.push(cur);

      if (popped.length > MAX_BASIN_CELLS) {
        return {
          ok: false,
          reason: 'too_large',
          message: 'Basin is too large or open—dig a narrower enclosed rim first.',
        };
      }

      for (let d = 0; d < 4; d++) {
        const nx = ix + dirs[d][0];
        const nz = iz + dirs[d][1];
        if (nx < 0 || nx > this.segments || nz < 0 || nz > this.segments) continue;
        const nIdx = nz * stride + nx;
        if (visited[nIdx]) continue;
        visited[nIdx] = 1;
        heap.push({ idx: nIdx, h: this.gridHeight(deformer, nx, nz) });
      }
    }

    if (!spillFound) {
      rimY = maxPoppedH;
    }

    if (rimY <= WATER_LEVEL + 0.15) {
      return {
        ok: false,
        reason: 'below_sea',
        message: 'That basin connects to coastal sea level.',
      };
    }

    const depth = rimY - seedH;
    if (depth < MIN_BASIN_DEPTH) {
      return {
        ok: false,
        reason: popped.length <= 3 ? 'open_ground' : 'too_shallow',
        message: 'Dig an enclosed pit deeper than 0.25m to hold pond water.',
      };
    }

    const surfaceY = rimY - RIM_FREEBOARD;
    const basinCells: number[] = [];
    for (let i = 0; i < popped.length; i++) {
      if (popped[i].h < surfaceY - 0.01) {
        basinCells.push(popped[i].idx);
      }
    }

    if (basinCells.length < 2) {
      return {
        ok: false,
        reason: 'too_shallow',
        message: 'Dig a slightly wider pit so water can pool inside.',
      };
    }

    return { ok: true, surfaceY, cells: basinCells };
  }

  private rebuildElevationGrid(): void {
    this.waterElevation.fill(DRY_WATER_LEVEL);
    for (let b = 0; b < this.basins.length; b++) {
      const basin = this.basins[b];
      for (let i = 0; i < basin.cells.length; i++) {
        const idx = basin.cells[i];
        const prev = this.waterElevation[idx];
        if (prev <= DRY_WATER_LEVEL + 1 || basin.surfaceY > prev) {
          this.waterElevation[idx] = basin.surfaceY;
        }
      }
    }
  }

  public fillBasinAt(deformer: TerrainDeformer, x: number, z: number): FillWaterResult {
    if (this.basins.length >= MAX_SAVED_BASINS) {
      return {
        ok: false,
        reason: 'max_basins',
        message: `Maximum of ${MAX_SAVED_BASINS} filled ponds reached. Drain one first.`,
      };
    }

    const solved = this.solveBasin(deformer, x, z);
    if (!solved.ok) {
      return { ok: false, reason: solved.reason, message: solved.message };
    }

    // Remove any existing overlapping basin whose cells intersect this filled basin
    const cellSet = new Set(solved.cells);
    for (let i = this.basins.length - 1; i >= 0; i--) {
      if (this.basins[i].cells.some((c) => cellSet.has(c))) {
        this.basins.splice(i, 1);
      }
    }

    this.idCounter += 1;
    const basin: WaterBasinRuntime = {
      id: `pond-${this.idCounter}`,
      seedX: x,
      seedZ: z,
      surfaceY: solved.surfaceY,
      cells: solved.cells,
    };
    this.basins.push(basin);
    this.rebuildElevationGrid();

    return {
      ok: true,
      message: `Filled enclosed pond (${basin.cells.length} cells).`,
      basin,
    };
  }

  public drainAt(x: number, z: number, radius = 4.2): boolean {
    const stride = this.segments + 1;
    const rSq = radius * radius;
    let removed = false;

    for (let i = this.basins.length - 1; i >= 0; i--) {
      const b = this.basins[i];
      let hit = Math.hypot(b.seedX - x, b.seedZ - z) <= radius;
      if (!hit) {
        for (let k = 0; k < b.cells.length; k++) {
          const idx = b.cells[k];
          const ix = idx % stride;
          const iz = (idx - ix) / stride;
          const wx = -this.halfSize + ix * this.step;
          const wz = -this.halfSize + iz * this.step;
          const dx = wx - x;
          const dz = wz - z;
          if (dx * dx + dz * dz <= rSq) {
            hit = true;
            break;
          }
        }
      }
      if (hit) {
        this.basins.splice(i, 1);
        removed = true;
      }
    }

    if (removed) {
      this.rebuildElevationGrid();
    }
    return removed;
  }

  /**
   * Re-runs rim containment checks for every active pond at sculpt stroke end.
   * If a rim was dug lower or breached, ponds drain down to the new rim or empty cleanly.
   */
  public recalculateAllBasins(deformer: TerrainDeformer): boolean {
    if (this.basins.length === 0) return false;
    const nextBasins: WaterBasinRuntime[] = [];
    let changed = false;

    for (const b of this.basins) {
      const solved = this.solveBasin(deformer, b.seedX, b.seedZ);
      if (!solved.ok) {
        changed = true;
        continue;
      }
      // Pond surface cannot spontaneously rise higher than what the user filled
      const clampedSurface = Math.min(b.surfaceY, solved.surfaceY);
      const validCells = solved.cells.filter((idx) => {
        const stride = this.segments + 1;
        const ix = idx % stride;
        const iz = (idx - ix) / stride;
        return this.gridHeight(deformer, ix, iz) < clampedSurface - 0.01;
      });

      if (validCells.length < 2) {
        changed = true;
        continue;
      }

      if (Math.abs(clampedSurface - b.surfaceY) > 0.01 || validCells.length !== b.cells.length) {
        changed = true;
      }

      nextBasins.push({
        ...b,
        surfaceY: clampedSurface,
        cells: validCells,
      });
    }

    this.basins.length = 0;
    this.basins.push(...nextBasins);
    this.rebuildElevationGrid();
    return changed;
  }

  public samplePondSurfaceAt(x: number, z: number): number {
    const ix = clamp(Math.round((x + this.halfSize) / this.step), 0, this.segments);
    const iz = clamp(Math.round((z + this.halfSize) / this.step), 0, this.segments);
    return this.waterElevation[iz * (this.segments + 1) + ix];
  }

  public setFlowWaterSampler(sampler: ((x: number, z: number) => number) | null): void {
    this.flowWaterSampler = sampler;
  }

  /**
   * Returns the effective water surface elevation at (x, z), combining coastal sea,
   * enclosed filled ponds, and live simulated flowing streams.
   */
  public effectiveWaterAt(x: number, z: number): number {
    let best = WATER_LEVEL;
    const pondY = this.samplePondSurfaceAt(x, z);
    if (pondY > DRY_WATER_LEVEL + 1 && pondY > best) {
      best = pondY;
    }
    if (this.flowWaterSampler) {
      const flowY = this.flowWaterSampler(x, z);
      if (flowY > DRY_WATER_LEVEL + 1 && flowY > best) {
        best = flowY;
      }
    }
    return best;
  }

  public isPondCell(ix: number, iz: number): boolean {
    return this.waterElevation[iz * (this.segments + 1) + ix] > DRY_WATER_LEVEL + 1;
  }

  public exportBasins(): SavedWaterBasin[] {
    return this.basins.map((b) => ({
      id: b.id,
      seedX: b.seedX,
      seedZ: b.seedZ,
      surfaceY: b.surfaceY,
    }));
  }

  public restoreBasins(deformer: TerrainDeformer, saved: SavedWaterBasin[]): void {
    this.basins.length = 0;
    for (const s of saved) {
      const solved = this.solveBasin(deformer, s.seedX, s.seedZ);
      if (!solved.ok) continue;
      const surfaceY = Math.min(s.surfaceY, solved.surfaceY);
      const stride = this.segments + 1;
      const cells = solved.cells.filter((idx) => {
        const ix = idx % stride;
        const iz = (idx - ix) / stride;
        return this.gridHeight(deformer, ix, iz) < surfaceY - 0.01;
      });
      if (cells.length >= 2) {
        this.basins.push({
          id: s.id,
          seedX: s.seedX,
          seedZ: s.seedZ,
          surfaceY,
          cells,
        });
      }
    }
    this.rebuildElevationGrid();
  }

  public clear(): void {
    this.basins.length = 0;
    this.waterElevation.fill(DRY_WATER_LEVEL);
  }
}

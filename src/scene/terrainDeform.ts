import {
  clamp,
  groundHeightAt,
  pathFactorAt,
  smoothstep,
  TERRAIN_SIZE,
  WATER_LEVEL,
} from './terrainMath';

export type SculptBrushMode =
  | 'dig'
  | 'raise'
  | 'smooth'
  | 'grass'
  | 'path'
  | 'waterPour'
  | 'waterSpring'
  | 'waterFill'
  | 'waterDrain';

export interface DirtyRect {
  minIx: number;
  maxIx: number;
  minIz: number;
  maxIz: number;
}

export interface ProtectedFootprint {
  x: number;
  z: number;
  radius: number;
}

export interface DigStrokeResult {
  changed: boolean;
  minDelta: number;
  maxDelta: number;
  hitWaterTable: boolean;
  dirtyRect: DirtyRect | null;
  paintChanged: boolean;
}

export interface TerrainStateClone {
  deltas: Float32Array;
  paintData: Uint8Array;
}

export const PAINT_TEX_SIZE = 256;

/**
 * Dual-resolution deterministic terrain sculptor decoupled from Three.js:
 * - 128x128 vertex heightfield (1.48m/cell) with dirty-rect partial sync for 60 FPS iGPU sculpting
 * - 256x256 RGBA surface paint grid (0.74m/texel: R=digMask, G=pathMask, B=grassMask)
 */
export class TerrainDeformer {
  public readonly segments: number;
  public readonly size: number;
  public readonly halfSize: number;
  public readonly step: number;
  public readonly paintSize: number;
  public readonly paintStep: number;

  public readonly deltas: Float32Array;
  public readonly digMask: Float32Array; // 129x129 mirror for backward-compatible tests & quick queries
  public readonly paintData: Uint8Array; // 256x256x4 RGBA: R=dig, G=path, B=grass, A=255
  private versionCounter = 0;

  constructor(segments = 128, size = TERRAIN_SIZE, paintSize = PAINT_TEX_SIZE) {
    this.segments = segments;
    this.size = size;
    this.halfSize = size * 0.5;
    this.step = size / segments;
    this.paintSize = paintSize;
    this.paintStep = size / paintSize;

    const count = (segments + 1) * (segments + 1);
    this.deltas = new Float32Array(count);
    this.digMask = new Float32Array(count);
    this.paintData = new Uint8Array(paintSize * paintSize * 4);
    this.fillDefaultAlpha();
  }

  private fillDefaultAlpha(): void {
    for (let i = 3; i < this.paintData.length; i += 4) {
      this.paintData[i] = 255;
    }
  }

  public get version(): number {
    return this.versionCounter;
  }

  public fullDirtyRect(): DirtyRect {
    return { minIx: 0, maxIx: this.segments, minIz: 0, maxIz: this.segments };
  }

  public indexOf(ix: number, iz: number): number {
    return iz * (this.segments + 1) + ix;
  }

  public paintIndexOf(px: number, pz: number): number {
    return (pz * this.paintSize + px) * 4;
  }

  private protectionAttenuation(
    wx: number,
    wz: number,
    protectedZones?: ProtectedFootprint[]
  ): number {
    if (!protectedZones || protectedZones.length === 0) return 1;
    let factor = 1;
    for (let i = 0; i < protectedZones.length; i++) {
      const z = protectedZones[i];
      const d = Math.hypot(wx - z.x, wz - z.z);
      if (d < z.radius) return 0;
      const skirt = z.radius + 1.8;
      if (d < skirt) {
        factor = Math.min(factor, smoothstep(z.radius, skirt, d));
      }
    }
    return factor;
  }

  /**
   * Paints into the 256x256 RGBA surface texture (R=dig, G=path, B=grass).
   */
  public paintSurfaceCircle(
    cx: number,
    cz: number,
    radius: number,
    channel: 'dig' | 'path' | 'grass',
    strength: number,
    protectedZones?: ProtectedFootprint[]
  ): boolean {
    const r = Math.max(0.6, Math.min(18, radius));
    const minPx = Math.max(0, Math.floor(((cx - r + this.halfSize) / this.size) * (this.paintSize - 1)));
    const maxPx = Math.min(
      this.paintSize - 1,
      Math.ceil(((cx + r + this.halfSize) / this.size) * (this.paintSize - 1))
    );
    const minPz = Math.max(0, Math.floor(((cz - r + this.halfSize) / this.size) * (this.paintSize - 1)));
    const maxPz = Math.min(
      this.paintSize - 1,
      Math.ceil(((cz + r + this.halfSize) / this.size) * (this.paintSize - 1))
    );

    let changed = false;
    for (let pz = minPz; pz <= maxPz; pz++) {
      const wz = -this.halfSize + (pz / (this.paintSize - 1)) * this.size;
      for (let px = minPx; px <= maxPx; px++) {
        const wx = -this.halfSize + (px / (this.paintSize - 1)) * this.size;
        const dist = Math.hypot(wx - cx, wz - cz);
        if (dist >= r) continue;

        const prot = this.protectionAttenuation(wx, wz, protectedZones);
        if (prot <= 1e-4) continue;

        const falloff = (1 - smoothstep(r * 0.22, r, dist)) * prot;
        const amt = Math.round(falloff * Math.abs(strength) * 255);
        if (amt <= 0) continue;

        const base = this.paintIndexOf(px, pz);
        const prevR = this.paintData[base];
        const prevG = this.paintData[base + 1];
        const prevB = this.paintData[base + 2];

        if (channel === 'dig') {
          if (strength >= 0) {
            this.paintData[base] = Math.min(255, prevR + amt);
            this.paintData[base + 2] = Math.max(0, prevB - Math.round(amt * 0.8));
          } else {
            this.paintData[base] = Math.max(0, prevR - Math.round(amt * 0.45));
          }
        } else if (channel === 'path') {
          this.paintData[base + 1] = Math.min(255, prevG + amt);
          this.paintData[base] = Math.max(0, prevR - Math.round(amt * 0.6));
          this.paintData[base + 2] = Math.max(0, prevB - Math.round(amt * 0.9));
        } else if (channel === 'grass') {
          this.paintData[base + 2] = Math.min(255, prevB + amt);
          this.paintData[base] = Math.max(0, prevR - amt);
          this.paintData[base + 1] = Math.max(0, prevG - amt);
        }

        if (
          this.paintData[base] !== prevR ||
          this.paintData[base + 1] !== prevG ||
          this.paintData[base + 2] !== prevB
        ) {
          changed = true;
        }
      }
    }
    return changed;
  }

  /**
   * Excavates (depth > 0) or raises (depth < 0) a smooth rounded crater around (cx, cz).
   */
  public applyBrush(
    cx: number,
    cz: number,
    radius = 3.6,
    depth = 1.25,
    maxExcavation = 7.5,
    protectedZones?: ProtectedFootprint[]
  ): DigStrokeResult {
    const r = Math.max(0.8, Math.min(16, radius));
    const minIx = Math.max(0, Math.floor((cx - r + this.halfSize) / this.step));
    const maxIx = Math.min(this.segments, Math.ceil((cx + r + this.halfSize) / this.step));
    const minIz = Math.max(0, Math.floor((cz - r + this.halfSize) / this.step));
    const maxIz = Math.min(this.segments, Math.ceil((cz + r + this.halfSize) / this.step));

    let changed = false;
    let minDelta = Infinity;
    let maxDelta = -Infinity;
    let hitWaterTable = false;

    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = -this.halfSize + iz * this.step;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = -this.halfSize + ix * this.step;
        const dist = Math.hypot(wx - cx, wz - cz);
        if (dist >= r) continue;

        const prot = this.protectionAttenuation(wx, wz, protectedZones);
        if (prot <= 1e-4) continue;

        const falloff = 1 - smoothstep(r * 0.18, r, dist);
        const shaped = Math.pow(falloff, 1.15) * prot;
        const idx = this.indexOf(ix, iz);

        const nextDelta = clamp(this.deltas[idx] - depth * shaped, -maxExcavation, 6.0);
        if (Math.abs(nextDelta - this.deltas[idx]) > 1e-4) {
          this.deltas[idx] = nextDelta;
          changed = true;
        }

        if (depth > 0) {
          this.digMask[idx] = clamp(this.digMask[idx] + shaped * 0.92, 0, 1);
        } else {
          this.digMask[idx] = clamp(this.digMask[idx] - shaped * 0.35, 0, 1);
        }

        if (nextDelta < minDelta) minDelta = nextDelta;
        if (nextDelta > maxDelta) maxDelta = nextDelta;

        const effectiveY = groundHeightAt(wx, wz) + nextDelta;
        if (effectiveY <= WATER_LEVEL + 0.05) {
          hitWaterTable = true;
        }
      }
    }

    const paintChanged = this.paintSurfaceCircle(
      cx,
      cz,
      r * 0.96,
      'dig',
      depth > 0 ? Math.min(0.95, Math.abs(depth) * 0.65) : -Math.min(0.5, Math.abs(depth) * 0.35),
      protectedZones
    );

    if (changed || paintChanged) {
      this.versionCounter += 1;
    }

    return {
      changed: changed || paintChanged,
      minDelta: Number.isFinite(minDelta) ? minDelta : 0,
      maxDelta: Number.isFinite(maxDelta) ? maxDelta : 0,
      hitWaterTable,
      dirtyRect: changed ? { minIx, maxIx, minIz, maxIz } : null,
      paintChanged,
    };
  }

  /**
   * Smooths terrain elevation inside radius toward local neighbor average.
   */
  public applySmoothBrush(
    cx: number,
    cz: number,
    radius = 4.0,
    strength = 0.45,
    protectedZones?: ProtectedFootprint[]
  ): DigStrokeResult {
    const r = Math.max(1.0, Math.min(16, radius));
    const minIx = Math.max(1, Math.floor((cx - r + this.halfSize) / this.step));
    const maxIx = Math.min(this.segments - 1, Math.ceil((cx + r + this.halfSize) / this.step));
    const minIz = Math.max(1, Math.floor((cz - r + this.halfSize) / this.step));
    const maxIz = Math.min(this.segments - 1, Math.ceil((cz + r + this.halfSize) / this.step));

    const w = maxIx - minIx + 1;
    const h = maxIz - minIz + 1;
    if (w <= 0 || h <= 0) {
      return { changed: false, minDelta: 0, maxDelta: 0, hitWaterTable: false, dirtyRect: null, paintChanged: false };
    }

    const nextVals = new Float32Array(w * h);
    let changed = false;

    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = -this.halfSize + iz * this.step;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = -this.halfSize + ix * this.step;
        const idx = this.indexOf(ix, iz);
        const curH = groundHeightAt(wx, wz) + this.deltas[idx];
        const dist = Math.hypot(wx - cx, wz - cz);
        const prot = this.protectionAttenuation(wx, wz, protectedZones);

        if (dist >= r || prot <= 1e-4) {
          nextVals[(iz - minIz) * w + (ix - minIx)] = this.deltas[idx];
          continue;
        }

        const avgH =
          (curH +
            (groundHeightAt(wx - this.step, wz) + this.deltas[this.indexOf(ix - 1, iz)]) +
            (groundHeightAt(wx + this.step, wz) + this.deltas[this.indexOf(ix + 1, iz)]) +
            (groundHeightAt(wx, wz - this.step) + this.deltas[this.indexOf(ix, iz - 1)]) +
            (groundHeightAt(wx, wz + this.step) + this.deltas[this.indexOf(ix, iz + 1)])) *
          0.2;

        const falloff = (1 - smoothstep(0, r, dist)) * clamp(strength, 0.05, 0.85) * prot;
        const targetDelta = avgH - groundHeightAt(wx, wz);
        const blended = this.deltas[idx] + (targetDelta - this.deltas[idx]) * falloff;
        if (Math.abs(blended - this.deltas[idx]) > 1e-4) changed = true;
        nextVals[(iz - minIz) * w + (ix - minIx)] = clamp(blended, -8.0, 6.0);
      }
    }

    if (changed) {
      for (let iz = minIz; iz <= maxIz; iz++) {
        for (let ix = minIx; ix <= maxIx; ix++) {
          this.deltas[this.indexOf(ix, iz)] = nextVals[(iz - minIz) * w + (ix - minIx)];
        }
      }
      this.versionCounter += 1;
    }

    return {
      changed,
      minDelta: 0,
      maxDelta: 0,
      hitWaterTable: false,
      dirtyRect: changed ? { minIx, maxIx, minIz, maxIz } : null,
      paintChanged: false,
    };
  }

  /**
   * Unified sculpt dispatcher for Dig / Raise / Smooth / Grass / Path strokes.
   */
  public applySculptStroke(
    mode: Exclude<SculptBrushMode, 'waterFill' | 'waterDrain'>,
    cx: number,
    cz: number,
    radius: number,
    strength = 1.0,
    protectedZones?: ProtectedFootprint[]
  ): DigStrokeResult {
    if (mode === 'dig') {
      return this.applyBrush(cx, cz, radius, 1.15 * strength, 7.5, protectedZones);
    }
    if (mode === 'raise') {
      return this.applyBrush(cx, cz, radius, -1.05 * strength, 7.5, protectedZones);
    }
    if (mode === 'smooth') {
      return this.applySmoothBrush(cx, cz, radius, 0.42 * strength, protectedZones);
    }
    if (mode === 'grass') {
      const paintChanged = this.paintSurfaceCircle(cx, cz, radius, 'grass', 0.85 * strength);
      // Also clear 129x129 digMask mirror so grass tufts regrow!
      const minIx = Math.max(0, Math.floor((cx - radius + this.halfSize) / this.step));
      const maxIx = Math.min(this.segments, Math.ceil((cx + radius + this.halfSize) / this.step));
      const minIz = Math.max(0, Math.floor((cz - radius + this.halfSize) / this.step));
      const maxIz = Math.min(this.segments, Math.ceil((cz + radius + this.halfSize) / this.step));
      for (let iz = minIz; iz <= maxIz; iz++) {
        const wz = -this.halfSize + iz * this.step;
        for (let ix = minIx; ix <= maxIx; ix++) {
          const wx = -this.halfSize + ix * this.step;
          const d = Math.hypot(wx - cx, wz - cz);
          if (d < radius) {
            const idx = this.indexOf(ix, iz);
            this.digMask[idx] = Math.max(0, this.digMask[idx] - (1 - smoothstep(0, radius, d)) * 0.9);
          }
        }
      }
      if (paintChanged) this.versionCounter += 1;
      return {
        changed: paintChanged,
        minDelta: 0,
        maxDelta: 0,
        hitWaterTable: false,
        dirtyRect: paintChanged ? { minIx, maxIx, minIz, maxIz } : null,
        paintChanged,
      };
    }

    // mode === 'path'
    const paintChanged = this.paintSurfaceCircle(cx, cz, radius * 0.85, 'path', 0.85 * strength);
    if (paintChanged) this.versionCounter += 1;
    return {
      changed: paintChanged,
      minDelta: 0,
      maxDelta: 0,
      hitWaterTable: false,
      dirtyRect: null,
      paintChanged,
    };
  }

  /**
   * Smoothly flattens a terrace foundation pad beneath a newly placed building.
   */
  public flattenPad(cx: number, cz: number, innerRadius: number, outerRadius: number): DirtyRect | null {
    const targetY = this.heightAt(cx, cz);
    const r = Math.max(innerRadius + 1.0, outerRadius);
    const minIx = Math.max(0, Math.floor((cx - r + this.halfSize) / this.step));
    const maxIx = Math.min(this.segments, Math.ceil((cx + r + this.halfSize) / this.step));
    const minIz = Math.max(0, Math.floor((cz - r + this.halfSize) / this.step));
    const maxIz = Math.min(this.segments, Math.ceil((cz + r + this.halfSize) / this.step));

    let changed = false;
    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = -this.halfSize + iz * this.step;
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = -this.halfSize + ix * this.step;
        const dist = Math.hypot(wx - cx, wz - cz);
        if (dist >= r) continue;

        const w = dist <= innerRadius ? 1.0 : 1 - smoothstep(innerRadius, r, dist);
        const idx = this.indexOf(ix, iz);
        const curY = groundHeightAt(wx, wz) + this.deltas[idx];
        const nextY = curY + (targetY - curY) * w * 0.92;
        const nextDelta = clamp(nextY - groundHeightAt(wx, wz), -7.5, 6.0);
        if (Math.abs(nextDelta - this.deltas[idx]) > 1e-4) {
          this.deltas[idx] = nextDelta;
          changed = true;
        }
      }
    }

    if (changed) {
      this.versionCounter += 1;
      return { minIx, maxIx, minIz, maxIz };
    }
    return null;
  }

  /**
   * Paints an organic dirt footpath connecting a placed house doorstep to the nearest meadow trail.
   */
  public paintFootpathToTrail(doorX: number, doorZ: number, fwdX: number, fwdZ: number): boolean {
    const startX = doorX + fwdX * 0.6;
    const startZ = doorZ + fwdZ * 0.6;

    // Sample candidate points along the main meadow trail to find closest dry junction
    let bestX = startX + fwdX * 6.5;
    let bestZ = startZ + fwdZ * 6.5;
    let bestDistSq = Infinity;

    for (let z = -26; z <= 28; z += 1.5) {
      for (let x = -18; x <= 18; x += 1.5) {
        if (pathFactorAt(x, z) > 0.55 || this.samplePathMask(x, z) > 0.55) {
          const dSq = (x - startX) * (x - startX) + (z - startZ) * (z - startZ);
          if (dSq < bestDistSq && dSq > 2.0) {
            bestDistSq = dSq;
            bestX = x;
            bestZ = z;
          }
        }
      }
    }

    const totalDist = Math.sqrt(bestDistSq);
    if (!Number.isFinite(totalDist) || totalDist > 28) {
      // Just paint a neat doorstep courtyard apron
      const painted = this.paintSurfaceCircle(startX, startZ, 1.8, 'path', 0.9);
      if (painted) this.versionCounter += 1;
      return painted;
    }

    const steps = Math.max(6, Math.ceil(totalDist / 0.85));
    const midCtrlX = (startX + bestX) * 0.5 + fwdX * Math.min(3.5, totalDist * 0.25);
    const midCtrlZ = (startZ + bestZ) * 0.5 + fwdZ * Math.min(3.5, totalDist * 0.25);

    let changed = false;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      const px = omt * omt * startX + 2 * omt * t * midCtrlX + t * t * bestX;
      const pz = omt * omt * startZ + 2 * omt * t * midCtrlZ + t * t * bestZ;
      if (this.paintSurfaceCircle(px, pz, 1.45, 'path', 0.92)) {
        changed = true;
      }
    }
    if (changed) this.versionCounter += 1;
    return changed;
  }

  public sampleDelta(x: number, z: number): number {
    const gx = clamp((x + this.halfSize) / this.step, 0, this.segments);
    const gz = clamp((z + this.halfSize) / this.step, 0, this.segments);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const x1 = Math.min(this.segments, x0 + 1);
    const z1 = Math.min(this.segments, z0 + 1);
    const tx = gx - x0;
    const tz = gz - z0;

    const a = this.deltas[this.indexOf(x0, z0)];
    const b = this.deltas[this.indexOf(x1, z0)];
    const c = this.deltas[this.indexOf(x0, z1)];
    const d = this.deltas[this.indexOf(x1, z1)];

    return a * (1 - tx) * (1 - tz) + b * tx * (1 - tz) + c * (1 - tx) * tz + d * tx * tz;
  }

  private samplePaintChannel(x: number, z: number, channelOffset: 0 | 1 | 2): number {
    const gx = clamp(((x + this.halfSize) / this.size) * (this.paintSize - 1), 0, this.paintSize - 1);
    const gz = clamp(((z + this.halfSize) / this.size) * (this.paintSize - 1), 0, this.paintSize - 1);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const x1 = Math.min(this.paintSize - 1, x0 + 1);
    const z1 = Math.min(this.paintSize - 1, z0 + 1);
    const tx = gx - x0;
    const tz = gz - z0;

    const a = this.paintData[this.paintIndexOf(x0, z0) + channelOffset] / 255;
    const b = this.paintData[this.paintIndexOf(x1, z0) + channelOffset] / 255;
    const c = this.paintData[this.paintIndexOf(x0, z1) + channelOffset] / 255;
    const d = this.paintData[this.paintIndexOf(x1, z1) + channelOffset] / 255;

    return a * (1 - tx) * (1 - tz) + b * tx * (1 - tz) + c * (1 - tx) * tz + d * tx * tz;
  }

  public sampleDigMask(x: number, z: number): number {
    return this.samplePaintChannel(x, z, 0);
  }

  public samplePathMask(x: number, z: number): number {
    return this.samplePaintChannel(x, z, 1);
  }

  public sampleGrassMask(x: number, z: number): number {
    return this.samplePaintChannel(x, z, 2);
  }

  public heightAt(x: number, z: number): number {
    return groundHeightAt(x, z) + this.sampleDelta(x, z);
  }

  public slopeMagnitudeAt(x: number, z: number): number {
    const e = 0.8;
    const hx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const hz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return Math.hypot(hx, hz);
  }

  public cloneState(): TerrainStateClone {
    return {
      deltas: new Float32Array(this.deltas),
      paintData: new Uint8Array(this.paintData),
    };
  }

  public restoreState(snap: TerrainStateClone): void {
    this.deltas.set(snap.deltas);
    this.paintData.set(snap.paintData);
    // Re-sync 129x129 digMask mirror
    for (let iz = 0; iz <= this.segments; iz++) {
      const wz = -this.halfSize + iz * this.step;
      for (let ix = 0; ix <= this.segments; ix++) {
        const wx = -this.halfSize + ix * this.step;
        this.digMask[this.indexOf(ix, iz)] = this.sampleDigMask(wx, wz);
      }
    }
    this.versionCounter += 1;
  }

  public reset(): void {
    this.deltas.fill(0);
    this.digMask.fill(0);
    this.paintData.fill(0);
    this.fillDefaultAlpha();
    this.versionCounter += 1;
  }
}

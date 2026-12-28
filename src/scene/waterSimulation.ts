import { TerrainDeformer } from './terrainDeform';
import { clamp, WATER_LEVEL } from './terrainMath';
import { DRY_WATER_LEVEL } from './villageStorage';

export const WATER_SIM_GRID = 64;
export const WATER_SIM_WORLD_SIZE = 128; // covers [-64, +64] playable valley & cove shore
export const MAX_WATER_SPRINGS = 12;

export interface WaterSpring {
  id: string;
  x: number;
  z: number;
  rate: number; // m/s vertical injection rate at source cell
}

export interface WaterSimStateClone {
  depth: Float32Array;
  springs: WaterSpring[];
}

export interface WaterSample {
  depth: number;
  surfaceY: number;
  vx: number;
  vz: number;
  speed: number;
  foam: number;
}

export interface WaterObstacleBox {
  x: number;
  z: number;
  rotationY: number;
  halfW: number;
  halfD: number;
}

export interface WaterObstacleCircle {
  x: number;
  z: number;
  radius: number;
}

/**
 * Pure deterministic 2D Shallow-Water Virtual-Pipe Flow Simulation decoupled from Three.js.
 * - Water flows downhill along sculpted terrain gradients
 * - Gathers naturally in dug pits/canals, spills over lowest rims, and drains into the coastal cove
 * - Computes live 2D flow velocity vectors (vx, vz) and turbulent rapids foam for shaders
 * - Strictly volume-conserving & CFL-clamped (never produces NaN or negative depths)
 */
export class WaterFlowSimulation {
  public readonly gridSize: number;
  public readonly worldSize: number;
  public readonly halfSize: number;
  public readonly cellSize: number;
  public readonly cellArea: number;

  public readonly depth: Float32Array;
  public readonly velX: Float32Array;
  public readonly velZ: Float32Array;
  public readonly foam: Float32Array;
  public readonly terrainH: Float32Array;
  public readonly obstacleMask: Uint8Array;

  private readonly fluxL: Float32Array;
  private readonly fluxR: Float32Array;
  private readonly fluxT: Float32Array;
  private readonly fluxB: Float32Array;

  public readonly springs: WaterSpring[] = [];
  private springCounter = 0;
  private lastTerrainVersion = -1;
  private activeWaterCells = 0;

  constructor(gridSize = WATER_SIM_GRID, worldSize = WATER_SIM_WORLD_SIZE) {
    this.gridSize = gridSize;
    this.worldSize = worldSize;
    this.halfSize = worldSize * 0.5;
    this.cellSize = worldSize / gridSize;
    this.cellArea = this.cellSize * this.cellSize;

    const count = gridSize * gridSize;
    this.depth = new Float32Array(count);
    this.velX = new Float32Array(count);
    this.velZ = new Float32Array(count);
    this.foam = new Float32Array(count);
    this.terrainH = new Float32Array(count);
    this.obstacleMask = new Uint8Array(count);

    this.fluxL = new Float32Array(count);
    this.fluxR = new Float32Array(count);
    this.fluxT = new Float32Array(count);
    this.fluxB = new Float32Array(count);
  }

  public get hasActiveWater(): boolean {
    return this.activeWaterCells > 0 || this.springs.length > 0;
  }

  public cellCenterX(ix: number): number {
    return -this.halfSize + (ix + 0.5) * this.cellSize;
  }

  public cellCenterZ(iz: number): number {
    return -this.halfSize + (iz + 0.5) * this.cellSize;
  }

  public worldToCell(wx: number, wz: number): { ix: number; iz: number } | null {
    const ix = Math.floor((wx + this.halfSize) / this.cellSize);
    const iz = Math.floor((wz + this.halfSize) / this.cellSize);
    if (ix < 0 || ix >= this.gridSize || iz < 0 || iz >= this.gridSize) {
      return null;
    }
    return { ix, iz };
  }

  public syncTerrainHeights(deformer: TerrainDeformer, force = false): void {
    if (!force && deformer.version === this.lastTerrainVersion) return;
    this.lastTerrainVersion = deformer.version;
    const n = this.gridSize;
    for (let iz = 0; iz < n; iz++) {
      const wz = this.cellCenterZ(iz);
      for (let ix = 0; ix < n; ix++) {
        const wx = this.cellCenterX(ix);
        this.terrainH[iz * n + ix] = deformer.heightAt(wx, wz);
      }
    }
  }

  /**
   * Rasterizes solid building OBBs, boulders, and large trunks into the flow obstacle grid
   * so streams physically collide, foam up, and route around walls and rocks without clipping.
   */
  public syncObstacles(
    boxes: WaterObstacleBox[],
    circles: WaterObstacleCircle[] = []
  ): void {
    const n = this.gridSize;
    this.obstacleMask.fill(0);
    const pad = this.cellSize * 0.25;

    for (let iz = 0; iz < n; iz++) {
      const wz = this.cellCenterZ(iz);
      const row = iz * n;
      for (let ix = 0; ix < n; ix++) {
        const wx = this.cellCenterX(ix);
        let blocked = false;

        for (let b = 0; b < boxes.length; b++) {
          const box = boxes[b];
          const dx = wx - box.x;
          const dz = wz - box.z;
          const cos = Math.cos(-box.rotationY);
          const sin = Math.sin(-box.rotationY);
          const lx = dx * cos - dz * sin;
          const lz = dx * sin + dz * cos;
          if (Math.abs(lx) <= box.halfW + pad && Math.abs(lz) <= box.halfD + pad) {
            blocked = true;
            break;
          }
        }

        if (!blocked) {
          for (let c = 0; c < circles.length; c++) {
            const cir = circles[c];
            const dx = wx - cir.x;
            const dz = wz - cir.z;
            const r = cir.radius + pad * 0.5;
            if (dx * dx + dz * dz <= r * r) {
              blocked = true;
              break;
            }
          }
        }

        if (blocked) {
          const idx = row + ix;
          this.obstacleMask[idx] = 1;
          // Displace any existing water out of newly placed building walls
          const existing = this.depth[idx];
          if (existing > 0.001) {
            this.depth[idx] = 0;
            this.fluxL[idx] = 0;
            this.fluxR[idx] = 0;
            this.fluxT[idx] = 0;
            this.fluxB[idx] = 0;
            this.velX[idx] = 0;
            this.velZ[idx] = 0;
            this.foam[idx] = 0;
            const dirs = [
              [1, 0],
              [-1, 0],
              [0, 1],
              [0, -1],
            ];
            for (const [ox, oz] of dirs) {
              const nx = ix + ox;
              const nz = iz + oz;
              if (nx > 0 && nx < n - 1 && nz > 0 && nz < n - 1) {
                const nIdx = nz * n + nx;
                if (this.obstacleMask[nIdx] === 0) {
                  this.depth[nIdx] = Math.min(4.5, this.depth[nIdx] + existing * 0.25);
                }
              }
            }
          }
        }
      }
    }
    this.recountActiveCells();
  }

  /**
   * Pours water smoothly in a radial brush onto the terrain.
   */
  public pourWater(
    x: number,
    z: number,
    radius: number,
    amount: number,
    deformer: TerrainDeformer
  ): boolean {
    this.syncTerrainHeights(deformer);
    const n = this.gridSize;
    const minIx = clamp(Math.floor((x - radius + this.halfSize) / this.cellSize), 1, n - 2);
    const maxIx = clamp(Math.ceil((x + radius + this.halfSize) / this.cellSize), 1, n - 2);
    const minIz = clamp(Math.floor((z - radius + this.halfSize) / this.cellSize), 1, n - 2);
    const maxIz = clamp(Math.ceil((z + radius + this.halfSize) / this.cellSize), 1, n - 2);

    let added = false;
    const rSq = Math.max(0.5, radius * radius);

    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = this.cellCenterZ(iz);
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = this.cellCenterX(ix);
        const dx = wx - x;
        const dz = wz - z;
        const dSq = dx * dx + dz * dz;
        if (dSq > rSq) continue;

        const idx = iz * n + ix;
        // Skip pouring directly onto solid obstacles or deep ocean
        if (this.obstacleMask[idx] === 1) continue;
        if (this.terrainH[idx] < WATER_LEVEL - 0.5) continue;

        const w = 1 - Math.sqrt(dSq) / Math.max(0.5, radius);
        const smooth = w * w * (3 - 2 * w);
        const nextDepth = Math.min(4.5, this.depth[idx] + amount * smooth);
        if (nextDepth > this.depth[idx]) {
          this.depth[idx] = nextDepth;
          added = true;
        }
      }
    }

    if (added) {
      this.recountActiveCells();
    }
    return added;
  }

  /**
   * Places a continuous natural mountain spring that feeds a flowing stream downhill.
   */
  public addSpring(
    x: number,
    z: number,
    deformer: TerrainDeformer,
    rate = 2.4
  ): { ok: boolean; spring?: WaterSpring; message: string } {
    this.syncTerrainHeights(deformer);
    const cell = this.worldToCell(x, z);
    if (!cell || cell.ix <= 1 || cell.ix >= this.gridSize - 2 || cell.iz <= 1 || cell.iz >= this.gridSize - 2) {
      return { ok: false, message: 'Place water springs inside the central valley.' };
    }

    const cellIdx = cell.iz * this.gridSize + cell.ix;
    if (this.obstacleMask[cellIdx] === 1) {
      return { ok: false, message: 'Cannot place a water spring inside a building or boulder.' };
    }

    const h = this.terrainH[cellIdx];
    if (h < WATER_LEVEL + 0.2) {
      return { ok: false, message: 'Place water springs on land above sea level.' };
    }

    if (this.springs.length >= MAX_WATER_SPRINGS) {
      return {
        ok: false,
        message: `Maximum of ${MAX_WATER_SPRINGS} springs reached. Drain one first.`,
      };
    }

    // Avoid stacking two springs right on top of each other
    for (const s of this.springs) {
      if (Math.hypot(s.x - x, s.z - z) < 2.2) {
        return { ok: false, message: 'A water spring is already bubbling right here.' };
      }
    }

    this.springCounter += 1;
    const spring: WaterSpring = {
      id: `spring-${this.springCounter}`,
      x,
      z,
      rate,
    };
    this.springs.push(spring);
    // Give an immediate generous starter splash so the spring surges downhill right away
    this.pourWater(x, z, 2.8, 0.85, deformer);

    return {
      ok: true,
      spring,
      message: 'Placed bubbling water spring—carve channels to guide its stream!',
    };
  }

  /**
   * Seeds live simulated water from a newly filled or breached enclosed pond.
   */
  public hydrateArea(
    x: number,
    z: number,
    surfaceY: number,
    radius: number,
    deformer: TerrainDeformer
  ): void {
    this.syncTerrainHeights(deformer);
    const n = this.gridSize;
    const minIx = clamp(Math.floor((x - radius + this.halfSize) / this.cellSize), 1, n - 2);
    const maxIx = clamp(Math.ceil((x + radius + this.halfSize) / this.cellSize), 1, n - 2);
    const minIz = clamp(Math.floor((z - radius + this.halfSize) / this.cellSize), 1, n - 2);
    const maxIz = clamp(Math.ceil((z + radius + this.halfSize) / this.cellSize), 1, n - 2);

    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const idx = iz * n + ix;
        const d = surfaceY - this.terrainH[idx];
        if (d > 0.04) {
          this.depth[idx] = Math.max(this.depth[idx], Math.min(4.2, d));
        }
      }
    }
    this.recountActiveCells();
  }

  /**
   * Drains simulated water and removes any nearby springs within radius.
   */
  public drainAt(x: number, z: number, radius: number): boolean {
    const n = this.gridSize;
    let changed = false;

    for (let i = this.springs.length - 1; i >= 0; i--) {
      if (Math.hypot(this.springs[i].x - x, this.springs[i].z - z) <= radius + 1.4) {
        this.springs.splice(i, 1);
        changed = true;
      }
    }

    const rSq = radius * radius;
    const minIx = clamp(Math.floor((x - radius + this.halfSize) / this.cellSize), 0, n - 1);
    const maxIx = clamp(Math.ceil((x + radius + this.halfSize) / this.cellSize), 0, n - 1);
    const minIz = clamp(Math.floor((z - radius + this.halfSize) / this.cellSize), 0, n - 1);
    const maxIz = clamp(Math.ceil((z + radius + this.halfSize) / this.cellSize), 0, n - 1);

    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = this.cellCenterZ(iz);
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = this.cellCenterX(ix);
        const dx = wx - x;
        const dz = wz - z;
        if (dx * dx + dz * dz > rSq) continue;
        const idx = iz * n + ix;
        if (this.depth[idx] > 0.001) {
          this.depth[idx] = 0;
          this.fluxL[idx] = 0;
          this.fluxR[idx] = 0;
          this.fluxT[idx] = 0;
          this.fluxB[idx] = 0;
          this.velX[idx] = 0;
          this.velZ[idx] = 0;
          this.foam[idx] = 0;
          changed = true;
        }
      }
    }

    if (changed) {
      this.recountActiveCells();
    }
    return changed;
  }

  /**
   * Advances the shallow-water virtual-pipe simulation by dt seconds.
   * Returns true if any water moved or exists (so mesh/textures should sync).
   */
  public step(dt: number, deformer: TerrainDeformer): boolean {
    if (!this.hasActiveWater) return false;

    this.syncTerrainHeights(deformer);

    const clampedDt = clamp(dt, 0.001, 0.05);
    const n = this.gridSize;
    const substeps = 3;
    const sdt = clampedDt / substeps;
    const gravity = 9.81;
    const pipeCrossArea = 5.6; // energetic mountain stream flow across 2m cells
    const fluxAccel = (sdt * pipeCrossArea * gravity) / this.cellSize;
    const fluxDamping = Math.exp(-sdt * 0.45);
    const invCellArea = 1 / this.cellArea;

    for (let sub = 0; sub < substeps; sub++) {
      // 1. Emit water from active mountain springs (generous head so water visibly rushes downhill!)
      for (let s = 0; s < this.springs.length; s++) {
        const sp = this.springs[s];
        const c = this.worldToCell(sp.x, sp.z);
        if (!c) continue;
        const idx = c.iz * n + c.ix;
        if (this.obstacleMask[idx] === 1) continue;
        if (this.depth[idx] < 1.55) {
          this.depth[idx] = Math.min(1.65, this.depth[idx] + sp.rate * sdt);
        }
        const neighOffsets = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ];
        for (let k = 0; k < 4; k++) {
          const nx = c.ix + neighOffsets[k][0];
          const nz = c.iz + neighOffsets[k][1];
          if (nx > 0 && nx < n - 1 && nz > 0 && nz < n - 1) {
            const nIdx = nz * n + nx;
            if (this.obstacleMask[nIdx] === 0 && this.depth[nIdx] < 0.95) {
              this.depth[nIdx] = Math.min(1.05, this.depth[nIdx] + sp.rate * 0.34 * sdt);
            }
          }
        }
      }

      // 2. Update virtual pipe outflow fluxes between adjacent open cells (blocking solid obstacles!)
      for (let iz = 0; iz < n; iz++) {
        const row = iz * n;
        for (let ix = 0; ix < n; ix++) {
          const idx = row + ix;
          const d = this.depth[idx];
          if (d <= 0.0002 || this.obstacleMask[idx] === 1) {
            this.fluxL[idx] = 0;
            this.fluxR[idx] = 0;
            this.fluxT[idx] = 0;
            this.fluxB[idx] = 0;
            if (this.obstacleMask[idx] === 1) this.depth[idx] = 0;
            continue;
          }

          const H = this.terrainH[idx] + d;

          let fL = 0;
          let fR = 0;
          let fT = 0;
          let fB = 0;

          if (ix > 0 && this.obstacleMask[idx - 1] === 0) {
            const dH = H - (this.terrainH[idx - 1] + this.depth[idx - 1]);
            fL = Math.max(0, this.fluxL[idx] * fluxDamping + fluxAccel * dH);
          }
          if (ix < n - 1 && this.obstacleMask[idx + 1] === 0) {
            const dH = H - (this.terrainH[idx + 1] + this.depth[idx + 1]);
            fR = Math.max(0, this.fluxR[idx] * fluxDamping + fluxAccel * dH);
          }
          if (iz > 0 && this.obstacleMask[idx - n] === 0) {
            const dH = H - (this.terrainH[idx - n] + this.depth[idx - n]);
            fT = Math.max(0, this.fluxT[idx] * fluxDamping + fluxAccel * dH);
          }
          if (iz < n - 1 && this.obstacleMask[idx + n] === 0) {
            const dH = H - (this.terrainH[idx + n] + this.depth[idx + n]);
            fB = Math.max(0, this.fluxB[idx] * fluxDamping + fluxAccel * dH);
          }

          const sumFlux = fL + fR + fT + fB;
          if (sumFlux > 1e-7) {
            // CFL volume conservation limiter: outflow can never exceed available water volume
            const maxOut = (d * this.cellArea) / sdt;
            const k = sumFlux > maxOut ? maxOut / sumFlux : 1.0;
            this.fluxL[idx] = fL * k;
            this.fluxR[idx] = fR * k;
            this.fluxT[idx] = fT * k;
            this.fluxB[idx] = fB * k;
          } else {
            this.fluxL[idx] = 0;
            this.fluxR[idx] = 0;
            this.fluxT[idx] = 0;
            this.fluxB[idx] = 0;
          }
        }
      }

      // 3. Apply net flux divergence to update depths, velocities, and foam
      let activeCount = 0;
      const seaDrainDecay = Math.exp(-sdt * 3.8);

      for (let iz = 0; iz < n; iz++) {
        const row = iz * n;
        const isEdgeZ = iz === 0 || iz === n - 1;
        for (let ix = 0; ix < n; ix++) {
          const idx = row + ix;
          const dBefore = this.depth[idx];

          const inL = ix > 0 ? this.fluxR[idx - 1] : 0;
          const inR = ix < n - 1 ? this.fluxL[idx + 1] : 0;
          const inT = iz > 0 ? this.fluxB[idx - n] : 0;
          const inB = iz < n - 1 ? this.fluxT[idx + n] : 0;

          const outSum =
            this.fluxL[idx] + this.fluxR[idx] + this.fluxT[idx] + this.fluxB[idx];
          const inSum = inL + inR + inT + inB;

          let dAfter = Math.max(0, dBefore + sdt * (inSum - outSum) * invCellArea);

          // Drain cleanly into the coastal ocean cove and at outer sim boundary
          if (this.terrainH[idx] < WATER_LEVEL - 0.25) {
            dAfter *= seaDrainDecay;
          }
          if (isEdgeZ || ix === 0 || ix === n - 1) {
            dAfter *= 0.55;
          }

          // Only clear microscopic numerical dust (< 2.5mm) so leading stream fronts NEVER evaporate mid-slope!
          if (dAfter < 0.0025) {
            dAfter = Math.max(0, dAfter - sdt * 0.004);
          }

          this.depth[idx] = dAfter;

          if (dAfter > 0.004) {
            activeCount += 1;
            const avgD = Math.max(0.14, 0.5 * (dBefore + dAfter));
            const netQx = 0.5 * (inL - this.fluxL[idx] + this.fluxR[idx] - inR);
            const netQz = 0.5 * (inT - this.fluxT[idx] + this.fluxB[idx] - inB);

            const vx = clamp(netQx / (this.cellSize * avgD), -5.5, 5.5);
            const vz = clamp(netQz / (this.cellSize * avgD), -5.5, 5.5);
            this.velX[idx] = this.velX[idx] * 0.62 + vx * 0.38;
            this.velZ[idx] = this.velZ[idx] * 0.62 + vz * 0.38;

            const speed = Math.hypot(this.velX[idx], this.velZ[idx]);
            // Compute local terrain drop & solid obstacle impact to trigger whitewater rapids foam
            const hHere = this.terrainH[idx];
            const hMaxDrop = Math.max(
              ix > 0 && this.obstacleMask[idx - 1] === 0 ? hHere - this.terrainH[idx - 1] : 0,
              ix < n - 1 && this.obstacleMask[idx + 1] === 0 ? hHere - this.terrainH[idx + 1] : 0,
              iz > 0 && this.obstacleMask[idx - n] === 0 ? hHere - this.terrainH[idx - n] : 0,
              iz < n - 1 && this.obstacleMask[idx + n] === 0 ? hHere - this.terrainH[idx + n] : 0
            );
            const hitsObstacle =
              (ix > 0 && this.obstacleMask[idx - 1] === 1) ||
              (ix < n - 1 && this.obstacleMask[idx + 1] === 1) ||
              (iz > 0 && this.obstacleMask[idx - n] === 1) ||
              (iz < n - 1 && this.obstacleMask[idx + n] === 1);
            const obstacleSplash = hitsObstacle && speed > 0.14 ? 0.52 : 0;
            const targetFoam = clamp(
              Math.max(0, (speed - 0.42) * 0.52) + Math.max(0, (hMaxDrop - 0.32) * 0.45) + obstacleSplash,
              0,
              1
            );
            this.foam[idx] = this.foam[idx] * 0.84 + targetFoam * 0.16;
          } else {
            this.velX[idx] *= 0.6;
            this.velZ[idx] *= 0.6;
            this.foam[idx] *= 0.7;
          }
        }
      }
      this.activeWaterCells = activeCount;
    }

    return true;
  }

  private recountActiveCells(): void {
    let count = 0;
    for (let i = 0; i < this.depth.length; i++) {
      if (this.depth[i] > 0.008) count += 1;
    }
    this.activeWaterCells = count;
  }

  /**
   * Bilinear sample of simulated flowing water depth, elevation, velocity, and foam at (x, z).
   */
  public sampleAt(x: number, z: number): WaterSample {
    const gx = (x + this.halfSize) / this.cellSize - 0.5;
    const gz = (z + this.halfSize) / this.cellSize - 0.5;
    if (gx < 0 || gz < 0 || gx >= this.gridSize - 1 || gz >= this.gridSize - 1) {
      return { depth: 0, surfaceY: DRY_WATER_LEVEL, vx: 0, vz: 0, speed: 0, foam: 0 };
    }

    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const x1 = x0 + 1;
    const z1 = z0 + 1;
    const fx = gx - x0;
    const fz = gz - z0;
    const n = this.gridSize;

    const i00 = z0 * n + x0;
    const i10 = z0 * n + x1;
    const i01 = z1 * n + x0;
    const i11 = z1 * n + x1;

    const bilerp = (arr: Float32Array) => {
      const a = arr[i00] + (arr[i10] - arr[i00]) * fx;
      const b = arr[i01] + (arr[i11] - arr[i01]) * fx;
      return a + (b - a) * fz;
    };

    const d = bilerp(this.depth);
    if (d <= 0.01) {
      return { depth: 0, surfaceY: DRY_WATER_LEVEL, vx: 0, vz: 0, speed: 0, foam: 0 };
    }
    const h = bilerp(this.terrainH);
    const vx = bilerp(this.velX);
    const vz = bilerp(this.velZ);
    const fm = bilerp(this.foam);
    return {
      depth: d,
      surfaceY: h + d,
      vx,
      vz,
      speed: Math.hypot(vx, vz),
      foam: fm,
    };
  }

  /**
   * Returns flowing water surface elevation at (x, z), or DRY_WATER_LEVEL if dry.
   */
  public waterSurfaceAt(x: number, z: number): number {
    const s = this.sampleAt(x, z);
    return s.depth > 0.025 ? s.surfaceY : DRY_WATER_LEVEL;
  }

  public getTotalVolume(): number {
    let sum = 0;
    for (let i = 0; i < this.depth.length; i++) {
      sum += this.depth[i] * this.cellArea;
    }
    return sum;
  }

  public exportSprings(): WaterSpring[] {
    return this.springs.map((s) => ({ ...s }));
  }

  public restoreSprings(springs: WaterSpring[], deformer: TerrainDeformer): void {
    this.springs.length = 0;
    for (const s of springs) {
      this.springs.push({ ...s });
      this.pourWater(s.x, s.z, 2.2, 0.45, deformer);
    }
  }

  public cloneState(): WaterSimStateClone {
    return {
      depth: new Float32Array(this.depth),
      springs: this.exportSprings(),
    };
  }

  public restoreState(snap: WaterSimStateClone, deformer: TerrainDeformer): void {
    this.depth.set(snap.depth);
    this.fluxL.fill(0);
    this.fluxR.fill(0);
    this.fluxT.fill(0);
    this.fluxB.fill(0);
    this.velX.fill(0);
    this.velZ.fill(0);
    this.foam.fill(0);
    this.springs.length = 0;
    for (const s of snap.springs) {
      this.springs.push({ ...s });
    }
    this.syncTerrainHeights(deformer, true);
    this.recountActiveCells();
  }

  public clear(): void {
    this.depth.fill(0);
    this.fluxL.fill(0);
    this.fluxR.fill(0);
    this.fluxT.fill(0);
    this.fluxB.fill(0);
    this.velX.fill(0);
    this.velZ.fill(0);
    this.foam.fill(0);
    this.springs.length = 0;
    this.activeWaterCells = 0;
  }
}

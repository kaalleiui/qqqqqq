import * as THREE from 'three';
import { createSmokePuffMaterial, SharedShaderUniforms } from './stylizedShaders';

interface SmokeEmitter {
  x: number;
  y: number;
  z: number;
  phase: number;
}

interface SmokePuff {
  emitterIdx: number;
  age: number;
  maxAge: number;
  offsetX: number;
  offsetZ: number;
  baseScale: number;
  rotSpeed: number;
  seed: number;
}

const MAX_PUFFS = 128;
const _dummy = new THREE.Object3D();

/**
 * Single pooled camera-facing volumetric billowy chimney smoke system shared
 * by every placed house in the village (1 draw call, zero hard sphere edges!).
 */
export class VillageSmokeSystem {
  public readonly mesh: THREE.InstancedMesh;
  private readonly metaAttr: THREE.InstancedBufferAttribute;
  private readonly metaArray: Float32Array;
  private readonly emitters: SmokeEmitter[] = [];
  private readonly puffs: SmokePuff[] = [];
  private spawnTimer = 0;

  constructor(u: SharedShaderUniforms) {
    const geom = new THREE.PlaneGeometry(1.9, 1.9);
    this.metaArray = new Float32Array(MAX_PUFFS * 4);
    this.metaAttr = new THREE.InstancedBufferAttribute(this.metaArray, 4);
    this.metaAttr.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute('aSmokeMeta', this.metaAttr);

    const mat = createSmokePuffMaterial(u);
    this.mesh = new THREE.InstancedMesh(geom, mat, MAX_PUFFS);
    this.mesh.name = 'VillageChimneySmokePool';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.count = 0;
  }

  public setEmitters(points: Array<{ x: number; y: number; z: number }>): void {
    this.emitters.length = 0;
    points.forEach((pt, idx) => {
      this.emitters.push({
        x: pt.x,
        y: pt.y,
        z: pt.z,
        phase: idx * 1.73,
      });
    });

    // Seed initial rising wispy smoke curls so chimneys look alive immediately
    this.puffs.length = 0;
    for (let e = 0; e < this.emitters.length; e++) {
      for (let k = 0; k < 5; k++) {
        if (this.puffs.length >= MAX_PUFFS) break;
        this.puffs.push({
          emitterIdx: e,
          age: (k / 5) * 4.2,
          maxAge: 4.1 + (e % 3) * 0.45,
          offsetX: Math.sin(e * 3 + k) * 0.14,
          offsetZ: Math.cos(e * 5 + k) * 0.14,
          baseScale: 0.78 + (k % 2) * 0.24,
          rotSpeed: (k % 2 === 0 ? 1 : -1) * (0.28 + (e % 3) * 0.08),
          seed: (e * 1.37 + k * 0.61) % 7.0,
        });
      }
    }
  }

  public update(elapsed: number, dt: number, windStrength: number): void {
    if (this.emitters.length === 0) {
      this.mesh.count = 0;
      return;
    }

    this.spawnTimer += dt;
    if (this.spawnTimer >= 0.28) {
      this.spawnTimer = 0;
      for (let e = 0; e < this.emitters.length; e++) {
        if (this.puffs.length >= MAX_PUFFS) break;
        this.puffs.push({
          emitterIdx: e,
          age: 0,
          maxAge: 4.0 + Math.random() * 1.3,
          offsetX: (Math.random() - 0.5) * 0.18,
          offsetZ: (Math.random() - 0.5) * 0.18,
          baseScale: 0.72 + Math.random() * 0.34,
          rotSpeed: (Math.random() > 0.5 ? 1 : -1) * (0.2 + Math.random() * 0.28),
          seed: Math.random() * 10.0,
        });
      }
    }

    let write = 0;
    const windDriftX = 0.72 + windStrength * 2.6;
    const windDriftZ = -0.26 - windStrength * 0.75;

    for (let i = 0; i < this.puffs.length; i++) {
      const p = this.puffs[i];
      p.age += dt;
      if (p.age >= p.maxAge || p.emitterIdx >= this.emitters.length) continue;

      const em = this.emitters[p.emitterIdx];
      const t = p.age / p.maxAge;
      const riseY = t * 5.2;
      const sway = Math.sin(elapsed * 1.5 + em.phase + t * 3.6) * 0.28 * t;

      const wx = em.x + p.offsetX + windDriftX * t * t * 1.35 + sway;
      const wy = em.y + riseY;
      const wz = em.z + p.offsetZ + windDriftZ * t * t * 1.15;

      // Smoke gently expands as it curls skyward and dissolves smoothly via shader alpha
      const scale = p.baseScale * (0.48 + t * 1.95);
      const rot = p.seed + p.age * p.rotSpeed;

      _dummy.position.set(wx, wy, wz);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.setScalar(1);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(write, _dummy.matrix);

      this.metaArray[write * 4 + 0] = t;
      this.metaArray[write * 4 + 1] = rot;
      this.metaArray[write * 4 + 2] = scale;
      this.metaArray[write * 4 + 3] = p.seed;

      this.puffs[write] = p;
      write += 1;
    }

    this.puffs.length = write;
    this.mesh.count = write;
    if (write > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.metaAttr.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

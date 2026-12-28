import * as THREE from 'three';
import {
  evaluateLightningEnvelope,
  generateLightningBolt,
  LightningBoltData,
} from './lightningGenerator';
import { WATER_LEVEL } from './terrainMath';
import { LightingMood } from './lightingPresets';

const _up = new THREE.Vector3(0, 1, 0);
const _start = new THREE.Vector3();
const _end = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();

export interface LightningUpdateResult {
  active: boolean;
  flashIntensity: number;
  boltIntensity: number;
  strikePosition: THREE.Vector3;
  sheetFlashIntensity: number;
  sheetPosition: THREE.Vector3;
}

const SHEET_CLOUD_POCKETS: ReadonlyArray<[number, number, number]> = [
  [-12, 34, -82],
  [8, 44, -85],
  [24, 28, -80],
  [-36, 26, -68],
  [44, 30, -64],
  [-2, 52, -86],
];

export class LightningEffectSystem {
  public readonly group = new THREE.Group();
  public readonly pointLight: THREE.PointLight;

  private readonly unitCylGeom: THREE.CylinderGeometry;
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly glowMat: THREE.MeshBasicMaterial;
  private readonly outerBloomMat: THREE.MeshBasicMaterial;
  private readonly impactRingMat: THREE.MeshBasicMaterial;
  private readonly impactRing: THREE.Mesh;
  private readonly waterRippleMat: THREE.MeshBasicMaterial;
  private readonly waterRipple: THREE.Mesh;
  private readonly cloudFlareMat: THREE.MeshBasicMaterial;
  private readonly cloudFlare: THREE.Mesh;

  private coreInst: THREE.InstancedMesh;
  private glowInst: THREE.InstancedMesh;
  private bloomInst: THREE.InstancedMesh;

  private activeBolt: LightningBoltData | null = null;
  private age = 0;
  private waterStrikeAge = -1;
  private seedCounter = 104729;
  private readonly strikePos = new THREE.Vector3(10, 16, -15);
  private readonly maxSegments = 128;

  // Distant intra-cloud sheet-lightning state
  private sheetTimer = 2.4;
  private sheetAge = -1;
  private readonly sheetDuration = 0.55;
  private readonly sheetPos = new THREE.Vector3(8, 40, -84);

  constructor() {
    this.group.name = 'DynamicLightningSystem';

    this.unitCylGeom = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);

    this.coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffffff'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });

    this.glowMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#70bdff'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });

    // Wide soft violet-cyan plasma bloom envelope around the bolt
    this.outerBloomMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#4b7cff'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });

    this.coreInst = new THREE.InstancedMesh(this.unitCylGeom, this.coreMat, this.maxSegments);
    this.coreInst.frustumCulled = false;
    this.coreInst.visible = false;

    this.glowInst = new THREE.InstancedMesh(this.unitCylGeom, this.glowMat, this.maxSegments);
    this.glowInst.frustumCulled = false;
    this.glowInst.visible = false;

    this.bloomInst = new THREE.InstancedMesh(this.unitCylGeom, this.outerBloomMat, this.maxSegments);
    this.bloomInst.frustumCulled = false;
    this.bloomInst.visible = false;

    // Ground impact corona ring burst
    const ringGeom = new THREE.RingGeometry(0.4, 3.8, 24);
    ringGeom.rotateX(-Math.PI / 2);
    this.impactRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#d2eeff'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    });
    this.impactRing = new THREE.Mesh(ringGeom, this.impactRingMat);
    this.impactRing.visible = false;

    // Expanding shockwave ring when lightning strikes the coastal sea
    const rippleGeom = new THREE.RingGeometry(1.1, 2.3, 32);
    rippleGeom.rotateX(-Math.PI / 2);
    this.waterRippleMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#b6f4ff'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.waterRipple = new THREE.Mesh(rippleGeom, this.waterRippleMat);
    this.waterRipple.visible = false;

    // Electric discharge burst inside the cloud origin
    this.cloudFlareMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#d0ecff'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    this.cloudFlare = new THREE.Mesh(new THREE.SphereGeometry(6.2, 14, 10), this.cloudFlareMat);
    this.cloudFlare.visible = false;

    this.pointLight = new THREE.PointLight(0x9bd4ff, 0, 150, 1.35);

    this.group.add(
      this.coreInst,
      this.glowInst,
      this.bloomInst,
      this.impactRing,
      this.waterRipple,
      this.cloudFlare,
      this.pointLight
    );
  }

  public trigger(preferredTarget?: { x: number; z: number }): LightningBoltData {
    this.seedCounter = (this.seedCounter * 1664525 + 1013904223) >>> 0;
    const bolt = generateLightningBolt(this.seedCounter, preferredTarget);
    this.activeBolt = bolt;
    this.age = 0.001;

    this.strikePos.set(
      (bolt.origin.x + bolt.target.x) * 0.5,
      Math.max(12, (bolt.origin.y + bolt.target.y) * 0.48),
      (bolt.origin.z + bolt.target.z) * 0.5
    );
    this.pointLight.position.copy(this.strikePos);

    const segCount = Math.min(bolt.segments.length, this.maxSegments);
    this.coreInst.count = segCount;
    this.glowInst.count = segCount;
    this.bloomInst.count = segCount;

    for (let i = 0; i < segCount; i++) {
      const seg = bolt.segments[i];
      _start.set(seg.start.x, seg.start.y, seg.start.z);
      _end.set(seg.end.x, seg.end.y, seg.end.z);
      _dir.subVectors(_end, _start);
      const len = Math.max(0.05, _dir.length());
      _mid.addVectors(_start, _end).multiplyScalar(0.5);
      _dir.divideScalar(len);
      _quat.setFromUnitVectors(_up, _dir);

      // Blazing white plasma core
      _scale.set(seg.thickness * 0.52, len * 1.04, seg.thickness * 0.52);
      _mat.compose(_mid, _quat, _scale);
      this.coreInst.setMatrixAt(i, _mat);

      // Electric cyan inner aura
      _scale.set(seg.thickness * 2.1, len * 1.06, seg.thickness * 2.1);
      _mat.compose(_mid, _quat, _scale);
      this.glowInst.setMatrixAt(i, _mat);

      // Wide soft bloom halo
      _scale.set(seg.thickness * 5.2, len * 1.08, seg.thickness * 5.2);
      _mat.compose(_mid, _quat, _scale);
      this.bloomInst.setMatrixAt(i, _mat);
    }

    this.coreInst.instanceMatrix.needsUpdate = true;
    this.glowInst.instanceMatrix.needsUpdate = true;
    this.bloomInst.instanceMatrix.needsUpdate = true;
    this.coreInst.visible = true;
    this.glowInst.visible = true;
    this.bloomInst.visible = true;

    this.impactRing.position.set(bolt.target.x, bolt.target.y + 0.35, bolt.target.z);
    this.impactRing.scale.setScalar(0.4);
    this.impactRing.visible = true;

    // Trigger expanding water shockwave if strike lands on coastal cove sea
    if (bolt.target.y <= WATER_LEVEL + 0.35) {
      this.waterRipple.position.set(bolt.target.x, WATER_LEVEL + 0.14, bolt.target.z);
      this.waterRipple.scale.setScalar(0.6);
      this.waterRipple.visible = true;
      this.waterStrikeAge = 0;
    }

    this.cloudFlare.position.set(bolt.origin.x, bolt.origin.y, bolt.origin.z);
    this.cloudFlare.scale.setScalar(1.0);
    this.cloudFlare.visible = true;

    return bolt;
  }

  public update(dt: number, mood: LightingMood): LightningUpdateResult {
    // 1. Update distant intra-cloud sheet-lightning ambience (active in Storm & Twilight)
    let sheetFlash = 0;
    if (mood === 'storm' || mood === 'twilight') {
      this.sheetTimer -= dt;
      if (this.sheetTimer <= 0 && this.sheetAge < 0) {
        const pocket =
          SHEET_CLOUD_POCKETS[Math.floor(Math.random() * SHEET_CLOUD_POCKETS.length)];
        this.sheetPos.set(pocket[0], pocket[1], pocket[2]);
        this.sheetAge = 0;
        this.sheetTimer = (mood === 'storm' ? 2.4 : 4.8) * (0.65 + Math.random() * 0.75);
      }
    }

    if (this.sheetAge >= 0) {
      this.sheetAge += dt;
      const t = this.sheetAge / this.sheetDuration;
      if (t >= 1) {
        this.sheetAge = -1;
      } else {
        // Soft double-flicker inside distant cloud bank
        sheetFlash =
          (Math.sin(t * Math.PI) * 0.75 + Math.max(0, Math.sin(t * Math.PI * 3.0)) * 0.45) *
          (1 - t * 0.5);
      }
    }

    // 2. Update expanding coastal water shockwave ring
    if (this.waterStrikeAge >= 0) {
      this.waterStrikeAge += dt;
      const wt = this.waterStrikeAge / 1.45;
      if (wt >= 1) {
        this.waterStrikeAge = -1;
        this.waterRipple.visible = false;
      } else {
        this.waterRipple.scale.setScalar(0.8 + wt * 7.5);
        this.waterRippleMat.opacity = (1 - wt) * (1 - wt) * 0.72;
      }
    }

    // 3. Update active primary branching lightning bolt
    if (!this.activeBolt) {
      return {
        active: false,
        flashIntensity: 0,
        boltIntensity: 0,
        strikePosition: this.strikePos,
        sheetFlashIntensity: sheetFlash,
        sheetPosition: this.sheetPos,
      };
    }

    this.age += dt;
    const normAge = this.age / this.activeBolt.duration;

    if (normAge >= 1) {
      this.activeBolt = null;
      this.age = 0;
      this.coreInst.visible = false;
      this.glowInst.visible = false;
      this.bloomInst.visible = false;
      this.impactRing.visible = false;
      this.cloudFlare.visible = false;
      this.pointLight.intensity = 0;
      return {
        active: false,
        flashIntensity: 0,
        boltIntensity: 0,
        strikePosition: this.strikePos,
        sheetFlashIntensity: sheetFlash,
        sheetPosition: this.sheetPos,
      };
    }

    const { boltIntensity, flashIntensity } = evaluateLightningEnvelope(normAge);

    this.coreMat.opacity = Math.min(1, boltIntensity * 1.25);
    this.glowMat.opacity = boltIntensity * 0.68;
    this.outerBloomMat.opacity = boltIntensity * 0.24;
    this.impactRingMat.opacity = boltIntensity * 0.82;
    this.impactRing.scale.setScalar(0.5 + normAge * 4.6);
    this.cloudFlareMat.opacity = flashIntensity * 0.62;
    this.cloudFlare.scale.setScalar(1.0 + flashIntensity * 1.6);
    this.pointLight.intensity = flashIntensity * 52.0;

    return {
      active: true,
      flashIntensity,
      boltIntensity,
      strikePosition: this.strikePos,
      sheetFlashIntensity: sheetFlash,
      sheetPosition: this.sheetPos,
    };
  }

  public dispose(): void {
    this.unitCylGeom.dispose();
    this.coreMat.dispose();
    this.glowMat.dispose();
    this.outerBloomMat.dispose();
    this.impactRing.geometry.dispose();
    this.impactRingMat.dispose();
    this.waterRipple.geometry.dispose();
    this.waterRippleMat.dispose();
    this.cloudFlare.geometry.dispose();
    this.cloudFlareMat.dispose();
  }
}

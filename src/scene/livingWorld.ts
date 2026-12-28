import * as THREE from 'three';
import { groundHeightAt, mulberry32 } from './terrainMath';
import {
  createSmokePuffMaterial,
  createSunbeamMaterial,
  createValleyMistMaterial,
  SharedShaderUniforms,
} from './stylizedShaders';

interface BirdOrbit {
  centerX: number;
  centerZ: number;
  radius: number;
  altitude: number;
  speed: number;
  phase: number;
  flapSpeed: number;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  root: THREE.Group;
}

interface SmokePuff {
  originX: number;
  originY: number;
  originZ: number;
  phase: number;
  speed: number;
}

interface PetalParticle {
  x: number;
  y: number;
  z: number;
  phase: number;
  speed: number;
  scale: number;
}

const _dummy = new THREE.Object3D();

/**
 * Builds the living atmospheric layers of Kaze no Oka:
 * - Drifting valley mist wisps (Image 9)
 * - Volumetric diagonal sunbeam shafts (Images 3 & 9)
 * - Soaring flapping meadow birds gliding over the cove & valley
 * - Drifting sunlit blossom petals swirling over the wildflowers
 * - Rising curling chimney smoke above the distant valley cottages
 */
export function buildLivingWorld(u: SharedShaderUniforms): {
  group: THREE.Group;
  updateLivingWorld: (elapsed: number, dt: number, wind: number) => void;
} {
  const group = new THREE.Group();
  group.name = 'LivingWorldAtmosphere';
  const rand = mulberry32(55123);

  // --- 1. DRIFTING VALLEY MIST WISPS (Image 9) ---
  const mistMat = createValleyMistMaterial(u);
  const mistConfigs: Array<{ x: number; y: number; z: number; w: number; d: number; rotY: number }> = [
    { x: -6.0, y: 1.8, z: -34.0, w: 38, d: 24, rotY: 0.25 },
    { x: 6.0, y: 2.3, z: -42.0, w: 42, d: 26, rotY: -0.35 },
    { x: -16.0, y: 3.1, z: -24.0, w: 28, d: 18, rotY: 0.6 },
    { x: 16.0, y: -1.1, z: -18.0, w: 30, d: 22, rotY: -0.2 },
    { x: -14.0, y: 4.5, z: 10.0, w: 24, d: 16, rotY: 0.45 },
  ];

  const mistGeom = new THREE.PlaneGeometry(1, 1);
  mistGeom.rotateX(-Math.PI / 2);
  for (const m of mistConfigs) {
    const mesh = new THREE.Mesh(mistGeom, mistMat);
    mesh.position.set(m.x, m.y, m.z);
    mesh.scale.set(m.w, 1, m.d);
    mesh.rotation.y = m.rotY;
    mesh.renderOrder = 3;
    group.add(mesh);
  }

  // --- 2. VOLUMETRIC DIAGONAL SUNBEAM SHAFTS ---
  const sunbeamGroup = new THREE.Group();
  sunbeamGroup.name = 'VolumetricSunbeams';
  const sunbeamMat = createSunbeamMaterial(u);
  const beamGeom = new THREE.PlaneGeometry(10, 44);
  const beamPositions: Array<[number, number, number, number]> = [
    [-8, 17, -18, 1.15],
    [4, 19, -24, 1.35],
    [14, 16, -8, 1.0],
    [-18, 18, -6, 1.1],
    [0, 18, 4, 0.95],
  ];

  for (const [bx, by, bz, sc] of beamPositions) {
    const beam = new THREE.Mesh(beamGeom, sunbeamMat);
    beam.position.set(bx, by, bz);
    beam.scale.set(sc, 1, 1);
    beam.rotation.z = -0.44;
    beam.rotation.y = 0.25;
    beam.renderOrder = 4;
    sunbeamGroup.add(beam);
  }
  group.add(sunbeamGroup);

  // --- 3. SOARING FLAPPING MEADOW BIRDS ---
  const birdMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#273549'),
    side: THREE.DoubleSide,
  });
  const wingGeom = new THREE.BufferGeometry();
  wingGeom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(
      [
        0, 0, 0.14,
        0.58, 0.04, -0.04,
        0, 0, -0.18,
      ],
      3
    )
  );
  wingGeom.computeVertexNormals();

  const birds: BirdOrbit[] = [];
  const birdSeeds: Array<[number, number, number, number, number]> = [
    [14, -14, 16, 18.5, 0.24],
    [16, -12, 18, 19.8, 0.22],
    [12, -16, 14, 17.5, 0.26],
    [-6, -24, 20, 21.0, 0.19],
    [-4, -22, 22, 22.4, 0.21],
    [24, -4, 15, 16.0, 0.25],
    [22, -6, 17, 17.2, 0.23],
  ];

  for (const [cx, cz, rad, alt, spd] of birdSeeds) {
    const bRoot = new THREE.Group();
    const leftWing = new THREE.Mesh(wingGeom, birdMat);
    leftWing.scale.x = -1;
    const rightWing = new THREE.Mesh(wingGeom, birdMat);
    bRoot.add(leftWing, rightWing);
    const s = 0.72 + rand() * 0.42;
    bRoot.scale.setScalar(s);
    group.add(bRoot);

    birds.push({
      centerX: cx,
      centerZ: cz,
      radius: rad,
      altitude: alt,
      speed: spd,
      phase: rand() * Math.PI * 2,
      flapSpeed: 5.2 + rand() * 2.2,
      leftWing,
      rightWing,
      root: bRoot,
    });
  }

  // --- 4. DRIFTING SUNLIT BLOSSOM PETALS & POLLEN ---
  const petalCount = 85;
  const petalGeom = new THREE.PlaneGeometry(0.16, 0.1);
  const petalMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.88,
  });
  const petalInst = new THREE.InstancedMesh(petalGeom, petalMat, petalCount);
  petalInst.frustumCulled = false;

  const petalPalette = [
    new THREE.Color('#ffaac8'), // Pink blossom petal
    new THREE.Color('#fff5dc'), // Warm cream petal
    new THREE.Color('#ffe48a'), // Golden pollen mote
    new THREE.Color('#b6dfff'), // Sky blue wildflower petal
  ];
  const petals: PetalParticle[] = [];
  for (let i = 0; i < petalCount; i++) {
    const px = (rand() - 0.5) * 44 - 2;
    const pz = (rand() - 0.5) * 38 + 2;
    const py = groundHeightAt(px, pz) + 0.6 + rand() * 4.8;
    petals.push({
      x: px,
      y: py,
      z: pz,
      phase: rand() * Math.PI * 2,
      speed: 0.7 + rand() * 0.9,
      scale: 0.75 + rand() * 0.75,
    });
    petalInst.setColorAt(i, petalPalette[i % petalPalette.length]);
  }
  if (petalInst.instanceColor) petalInst.instanceColor.needsUpdate = true;
  group.add(petalInst);

  // --- 5. RISING VALLEY COTTAGE CHIMNEY SMOKE ---
  const chimneyOrigins: Array<[number, number]> = [
    [-11.15, -42.4],
    [-2.7, -47.35],
    [7.25, -45.85],
  ];
  const smokePuffs: SmokePuff[] = [];
  for (const [cx, cz] of chimneyOrigins) {
    const cy = groundHeightAt(cx, cz) + 3.55;
    for (let k = 0; k < 5; k++) {
      smokePuffs.push({
        originX: cx,
        originY: cy,
        originZ: cz,
        phase: k / 5 + rand() * 0.12,
        speed: 0.14 + rand() * 0.04,
      });
    }
  }
  const smokeGeom = new THREE.PlaneGeometry(1.7, 1.7);
  const smokeMetaArr = new Float32Array(smokePuffs.length * 4);
  const smokeMetaAttr = new THREE.InstancedBufferAttribute(smokeMetaArr, 4);
  smokeMetaAttr.setUsage(THREE.DynamicDrawUsage);
  smokeGeom.setAttribute('aSmokeMeta', smokeMetaAttr);
  const smokeMat = createSmokePuffMaterial(u);
  const smokeInst = new THREE.InstancedMesh(smokeGeom, smokeMat, smokePuffs.length);
  smokeInst.frustumCulled = false;
  smokeInst.renderOrder = 5;
  group.add(smokeInst);

  const updateLivingWorld = (elapsed: number, dt: number, wind: number) => {
    // 1. Align sunbeams subtly to sun tilt
    const sunDir = u.uSunDir.value;
    const sunTilt = Math.atan2(sunDir.x, Math.max(0.25, sunDir.y));
    for (const child of sunbeamGroup.children) {
      child.rotation.z = -sunTilt * 0.65;
    }

    // 2. Glide & flap birds in calm circular thermal arcs
    for (const b of birds) {
      const ang = b.phase + elapsed * b.speed;
      const nx = b.centerX + Math.cos(ang) * b.radius;
      const nz = b.centerZ + Math.sin(ang) * b.radius;
      const ny = b.altitude + Math.sin(elapsed * 0.9 + b.phase) * 1.1;
      b.root.position.set(nx, ny, nz);
      // Orient tangent to flight circle
      b.root.rotation.y = -ang;
      // Alternating glide & flap cycle
      const glideGate = Math.max(0, Math.sin(elapsed * 0.65 + b.phase));
      const flap = Math.sin(elapsed * b.flapSpeed + b.phase) * (0.25 + glideGate * 0.52);
      b.leftWing.rotation.z = -flap;
      b.rightWing.rotation.z = flap;
    }

    // 3. Swirl drifting meadow blossom petals
    const driftSpeed = 0.8 + wind * 2.8;
    for (let i = 0; i < petals.length; i++) {
      const p = petals[i];
      p.x += driftSpeed * p.speed * dt;
      p.z += Math.sin(elapsed * 0.8 + p.phase) * 0.45 * dt;
      p.y += Math.cos(elapsed * 1.3 + p.phase) * 0.35 * dt;
      if (p.x > 22) {
        p.x = -24;
        p.y = groundHeightAt(p.x, p.z) + 0.8 + (i % 7) * 0.65;
      }
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(
        elapsed * 1.4 + p.phase,
        elapsed * 1.1 + p.phase,
        elapsed * 1.8 + p.phase
      );
      _dummy.scale.setScalar(p.scale);
      _dummy.updateMatrix();
      petalInst.setMatrixAt(i, _dummy.matrix);
    }
    petalInst.instanceMatrix.needsUpdate = true;

    // 4. Curl valley cottage chimney smoke steadily skyward as soft volumetric wisps
    for (let i = 0; i < smokePuffs.length; i++) {
      const s = smokePuffs[i];
      const life = (s.phase + elapsed * s.speed) % 1;
      const rise = life * 7.2;
      const driftX = life * (1.8 + wind * 3.8) + Math.sin(elapsed * 1.1 + i) * 0.25;
      const driftZ = life * 0.65;
      const sc = 0.62 + life * 2.15;
      _dummy.position.set(s.originX + driftX, s.originY + rise, s.originZ + driftZ);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.setScalar(1);
      _dummy.updateMatrix();
      smokeInst.setMatrixAt(i, _dummy.matrix);
      smokeMetaArr[i * 4 + 0] = life;
      smokeMetaArr[i * 4 + 1] = elapsed * 0.25 + i * 1.1;
      smokeMetaArr[i * 4 + 2] = sc;
      smokeMetaArr[i * 4 + 3] = (i * 1.73) % 9.0;
    }
    smokeInst.instanceMatrix.needsUpdate = true;
    smokeMetaAttr.needsUpdate = true;
  };

  return { group, updateLivingWorld };
}

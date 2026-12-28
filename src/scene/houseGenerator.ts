import * as THREE from 'three';
import { mulberry32 } from './terrainMath';
import {
  createInkOutlineMaterial,
  createLighthouseBeamMaterial,
  createOpticalLanternGlowMaterial,
  createStylizedObjectMaterial,
  SharedShaderUniforms,
} from './stylizedShaders';

export type HouseArchetype = 'tavern' | 'windmill' | 'cottage' | 'bakery' | 'lighthouse';

export interface HousePalette {
  plasterBase: string;
  plasterHighlight: string;
  plasterShadow: string;
  timberBase: string;
  timberShadow: string;
  stoneBase: string;
  stoneShadow: string;
  roofA: string;
  roofB: string;
  roofC: string;
  roofShadow: string;
  mossColor: string;
}

export interface RandomizedHouseSpec {
  seed: number;
  archetype: HouseArchetype;
  width: number;
  depth: number;
  wallHeight: number;
  roofHeight: number;
  chimneySide: -1 | 1;
  towerSide: -1 | 1;
  sailSpinDir: -1 | 1;
  sailSpeed: number;
  palette: HousePalette;
  hasBarrelRack: boolean;
  hasBarrelEmblem: boolean;
  hasGrainShed: boolean;
  hasLadderAndSteps: boolean;
  hasHoistCrane: boolean;
  hasFirewood: boolean;
  hasLanterns: boolean;
  hasBanner: boolean;
  barrelCount: number;
  scale: number;
}

export interface BuiltStylizedHouse {
  group: THREE.Group;
  spec: RandomizedHouseSpec;
  chimneyTopLocal: THREE.Vector3 | null;
  footprintRadius: number;
  halfW: number;
  halfD: number;
  doorLocalOffset: THREE.Vector3;
  update: (elapsed: number, dt: number, windStrength: number) => void;
}

const HOUSE_PALETTES: HousePalette[] = [
  // Reference Tavern & Windmill Palette (warm cream plaster, oak timber, plum/rose mossy shingles)
  {
    plasterBase: '#ece2cf',
    plasterHighlight: '#f9f2e4',
    plasterShadow: '#7d6b94',
    timberBase: '#8c5630',
    timberShadow: '#462c4a',
    stoneBase: '#999da6',
    stoneShadow: '#4e4873',
    roofA: '#944d63',
    roofB: '#a86068',
    roofC: '#7b4860',
    roofShadow: '#46305c',
    mossColor: '#7eb649',
  },
  // Warm Honey-Ochre Cottage & Terracotta Shingles
  {
    plasterBase: '#f0dfc4',
    plasterHighlight: '#fbf0dc',
    plasterShadow: '#84698f',
    timberBase: '#7c4828',
    timberShadow: '#422847',
    stoneBase: '#9497a3',
    stoneShadow: '#4b4570',
    roofA: '#b25e50',
    roofB: '#974d59',
    roofC: '#c27a58',
    roofShadow: '#4b3158',
    mossColor: '#87bf4d',
  },
  // Blush Stone & Berry-Slate Shingles
  {
    plasterBase: '#ead8cc',
    plasterHighlight: '#f8ece3',
    plasterShadow: '#7b648f',
    timberBase: '#6f4630',
    timberShadow: '#3c2745',
    stoneBase: '#8f96a6',
    stoneShadow: '#46436e',
    roofA: '#7d506e',
    roofB: '#935c73',
    roofC: '#674a6b',
    roofShadow: '#3d2d59',
    mossColor: '#72b053',
  },
];

/**
 * Pure deterministic procedural house blueprint generator inspired by the stylized
 * Tavern/Barrel-house and Windmill Cottage 3D turnarounds.
 */
export function generateHouseSpec(
  seed: number,
  forcedArchetype?: HouseArchetype
): RandomizedHouseSpec {
  const rand = mulberry32(seed);
  const archetypes: HouseArchetype[] = ['tavern', 'windmill', 'cottage', 'bakery', 'lighthouse'];
  const archetype = forcedArchetype ?? archetypes[Math.floor(rand() * archetypes.length)];
  const palette = HOUSE_PALETTES[Math.floor(rand() * HOUSE_PALETTES.length)];

  const isWindmill = archetype === 'windmill';
  const isTavern = archetype === 'tavern';
  const isBakery = archetype === 'bakery';
  const isLighthouse = archetype === 'lighthouse';

  const width = isLighthouse
    ? 3.7 + rand() * 0.45
    : isTavern
      ? 4.6 + rand() * 0.9
      : isBakery
        ? 4.7 + rand() * 0.75
        : isWindmill
          ? 4.4 + rand() * 0.8
          : 3.9 + rand() * 0.9;
  const depth = isLighthouse ? width : 4.2 + rand() * 1.1;
  const wallHeight = isLighthouse ? 7.6 + rand() * 1.4 : 2.6 + rand() * 0.55;
  const roofHeight = isLighthouse ? 2.1 + rand() * 0.35 : 2.1 + rand() * 0.55;
  const chimneySide: -1 | 1 = rand() < 0.5 ? 1 : -1;
  const towerSide: -1 | 1 = chimneySide === 1 ? -1 : 1;

  return {
    seed,
    archetype,
    width,
    depth,
    wallHeight,
    roofHeight,
    chimneySide,
    towerSide,
    sailSpinDir: rand() < 0.5 ? 1 : -1,
    sailSpeed: isLighthouse ? 0.42 + rand() * 0.2 : 0.55 + rand() * 0.45,
    palette,
    hasBarrelRack: isTavern || (!isLighthouse && !isBakery && rand() < 0.44),
    hasBarrelEmblem: isTavern || (!isLighthouse && !isBakery && rand() < 0.28),
    hasGrainShed: isWindmill || (!isTavern && !isLighthouse && !isBakery && rand() < 0.45),
    hasLadderAndSteps: isWindmill,
    hasHoistCrane: isWindmill && rand() < 0.85,
    hasFirewood: !isLighthouse && (isBakery || rand() < 0.78),
    hasLanterns: isLighthouse || isWindmill || isBakery || rand() < 0.76,
    hasBanner: isTavern || isBakery || rand() < 0.58,
    barrelCount: isTavern ? 5 : 2 + Math.floor(rand() * 3),
    scale: 0.9 + rand() * 0.2,
  };
}

function createBarrelMesh(
  woodMat: THREE.Material,
  ironMat: THREE.Material,
  radius = 0.38,
  height = 0.88
): THREE.Group {
  const barrel = new THREE.Group();
  // Bulged lathe silhouette for authentic chunky oak barrel
  const profile = [
    new THREE.Vector2(0.01, 0),
    new THREE.Vector2(radius * 0.84, 0),
    new THREE.Vector2(radius, height * 0.28),
    new THREE.Vector2(radius * 1.04, height * 0.5),
    new THREE.Vector2(radius, height * 0.72),
    new THREE.Vector2(radius * 0.84, height),
    new THREE.Vector2(0.01, height),
  ];
  const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 12), woodMat);
  barrel.add(body);

  // Two dark forged iron hoops
  const hoopGeom = new THREE.CylinderGeometry(radius * 1.03, radius * 1.03, height * 0.085, 12, 1, true);
  for (const hy of [height * 0.25, height * 0.75]) {
    const hoop = new THREE.Mesh(hoopGeom, ironMat);
    hoop.position.y = hy;
    barrel.add(hoop);
  }
  return barrel;
}

function createFlourSackMesh(sackMat: THREE.Material, tieMat: THREE.Material): THREE.Group {
  const sack = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.32, 9, 7), sackMat);
  body.scale.set(1.05, 1.25, 0.88);
  body.position.y = 0.34;
  sack.add(body);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, 0.12, 8), tieMat);
  neck.position.y = 0.72;
  sack.add(neck);

  const top = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.16, 7), sackMat);
  top.rotation.x = Math.PI;
  top.position.y = 0.82;
  sack.add(top);

  return sack;
}

/**
 * Builds a complete multi-part stylized storybook house (Tavern, Windmill, or Cottage)
 * grounded at bottom-center (y = 0) with violet-tinted cel shading, individual roof shingles,
 * timber bracing, and animated windmill sails.
 */
export function buildStylizedHouse(
  spec: RandomizedHouseSpec,
  u: SharedShaderUniforms
): BuiltStylizedHouse {
  const rand = mulberry32(spec.seed ^ 0x5f3759df);
  const group = new THREE.Group();
  group.name = `StylizedHouse_${spec.archetype}_${spec.seed}`;

  const pal = spec.palette;
  const plasterMat = createStylizedObjectMaterial(u, {
    baseColor: pal.plasterBase,
    highlightColor: pal.plasterHighlight,
    shadowColor: pal.plasterShadow,
    chipColor: '#d9ccb6',
    chipAmount: 0.45,
    roughness: 0.9,
    surfaceType: 'plaster',
  });
  const timberMat = createStylizedObjectMaterial(u, {
    baseColor: pal.timberBase,
    highlightColor: '#b57b4a',
    shadowColor: pal.timberShadow,
    roughness: 0.72,
    surfaceType: 'timber',
  });
  const darkTimberMat = createStylizedObjectMaterial(u, {
    baseColor: '#693d24',
    highlightColor: '#8d5938',
    shadowColor: '#3a2442',
    roughness: 0.68,
    surfaceType: 'timber',
  });
  const stoneMat = createStylizedObjectMaterial(u, {
    baseColor: pal.stoneBase,
    highlightColor: '#c2c5d1',
    shadowColor: pal.stoneShadow,
    mossTop: true,
    roughness: 0.92,
    surfaceType: 'stone',
  });
  const ironMat = createStylizedObjectMaterial(u, {
    baseColor: '#565a6e',
    highlightColor: '#8288a1',
    shadowColor: '#2d2948',
    roughness: 0.28,
    surfaceType: 'metal',
  });
  const canvasMat = createStylizedObjectMaterial(u, {
    baseColor: '#f2e6ce',
    highlightColor: '#fff9eb',
    shadowColor: '#8e7fa6',
    doubleSide: true,
  });
  const sackMat = createStylizedObjectMaterial(u, {
    baseColor: '#d6be96',
    highlightColor: '#ead8b8',
    shadowColor: '#796787',
  });
  const warmGlowMat = createStylizedObjectMaterial(u, {
    baseColor: '#ffd485',
    highlightColor: '#fff4c9',
    shadowColor: '#8f595a',
    emissiveWarm: true,
  });
  const roofMats = [
    createStylizedObjectMaterial(u, {
      baseColor: pal.roofA,
      highlightColor: '#c87e88',
      shadowColor: pal.roofShadow,
      mossTop: true,
      surfaceType: 'shingle',
    }),
    createStylizedObjectMaterial(u, {
      baseColor: pal.roofB,
      highlightColor: '#d48d88',
      shadowColor: pal.roofShadow,
      surfaceType: 'shingle',
    }),
    createStylizedObjectMaterial(u, {
      baseColor: pal.roofC,
      highlightColor: '#b0788d',
      shadowColor: pal.roofShadow,
      mossTop: true,
      surfaceType: 'shingle',
    }),
  ];
  const outlineMat = createInkOutlineMaterial(u, 0.042);

  const W = spec.width;
  const D = spec.depth;
  const H = spec.wallHeight;
  const RH = spec.roofHeight;
  const baseH = 0.62;

  // --- 1. DEEP CHUNKY STONE FOUNDATION PLINTH (Extends -1.8m downward so sloped corners NEVER float!) ---
  const foundation = new THREE.Mesh(new THREE.BoxGeometry(W + 0.34, baseH + 1.8, D + 0.34), stoneMat);
  foundation.position.y = (baseH - 1.8) * 0.5;
  foundation.castShadow = true;
  foundation.receiveShadow = true;
  group.add(foundation);

  // Decorative chunky protruding foundation stones along perimeter
  const stoneBlockGeom = new THREE.BoxGeometry(0.68, 0.42, 0.24);
  for (let side = 0; side < 4; side++) {
    const isZ = side < 2;
    const span = isZ ? W : D;
    const count = Math.max(4, Math.floor(span / 0.72));
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count - 0.5;
      const b = new THREE.Mesh(stoneBlockGeom, stoneMat);
      const jitter = (rand() - 0.5) * 0.08;
      if (isZ) {
        const sgn = side === 0 ? 1 : -1;
        b.position.set(t * (W + 0.1), 0.24 + jitter, sgn * (D * 0.5 + 0.15));
      } else {
        const sgn = side === 2 ? 1 : -1;
        b.rotation.y = Math.PI * 0.5;
        b.position.set(sgn * (W * 0.5 + 0.15), 0.24 + jitter, t * (D + 0.1));
      }
      b.scale.set(0.85 + rand() * 0.32, 0.82 + rand() * 0.34, 1);
      group.add(b);
    }
  }

  // --- 2. MAIN PLASTER WALL BODY + GABLE TRIANGLES ---
  const wallBody = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), plasterMat);
  wallBody.position.y = baseH + H * 0.5;
  wallBody.castShadow = true;
  wallBody.receiveShadow = true;
  group.add(wallBody);

  const wallOutline = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), outlineMat);
  wallOutline.position.copy(wallBody.position);
  group.add(wallOutline);

  // Gable triangular prism extruded along Z
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-W * 0.5, 0);
  gableShape.lineTo(W * 0.5, 0);
  gableShape.lineTo(0, RH);
  gableShape.closePath();
  const gableGeom = new THREE.ExtrudeGeometry(gableShape, { depth: D, bevelEnabled: false });
  gableGeom.translate(0, 0, -D * 0.5);
  const gableMesh = new THREE.Mesh(gableGeom, plasterMat);
  gableMesh.position.y = baseH + H;
  gableMesh.castShadow = true;
  group.add(gableMesh);

  // --- 3. HEAVY TIMBER FRAMING (Corner posts, horizontal tie beams, gable cross braces) ---
  const postW = 0.28;
  const cornerPostGeom = new THREE.BoxGeometry(postW, H + 0.15, postW);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const post = new THREE.Mesh(cornerPostGeom, timberMat);
      post.position.set(sx * (W * 0.5 + 0.02), baseH + H * 0.5, sz * (D * 0.5 + 0.02));
      post.castShadow = true;
      group.add(post);
    }
  }

  // Horizontal eaves tie beams front & back
  const tieBeamGeom = new THREE.BoxGeometry(W + 0.34, 0.24, 0.24);
  for (const sz of [-1, 1]) {
    const tie = new THREE.Mesh(tieBeamGeom, timberMat);
    tie.position.set(0, baseH + H - 0.04, sz * (D * 0.5 + 0.05));
    group.add(tie);
  }

  // Diagonal gable framing beams on front & back walls (Matches Images 1 & 2 Back View!)
  const braceLen = Math.hypot(W * 0.42, RH * 0.78);
  const braceGeom = new THREE.BoxGeometry(0.18, braceLen, 0.16);
  for (const sz of [-1, 1]) {
    // Center king post on back gable
    if (sz === -1) {
      const king = new THREE.Mesh(new THREE.BoxGeometry(0.22, RH * 0.88, 0.18), timberMat);
      king.position.set(0, baseH + H + RH * 0.44, sz * (D * 0.5 + 0.04));
      group.add(king);
      for (const sx of [-1, 1]) {
        const diag = new THREE.Mesh(new THREE.BoxGeometry(0.16, RH * 0.55, 0.15), timberMat);
        diag.position.set(sx * W * 0.16, baseH + H + RH * 0.28, sz * (D * 0.5 + 0.04));
        diag.rotation.z = sx * -0.58;
        group.add(diag);
      }
    }
    // Corner knee braces under eaves
    for (const sx of [-1, 1]) {
      const knee = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.72, 0.15), timberMat);
      knee.position.set(sx * (W * 0.5 - 0.26), baseH + H - 0.36, sz * (D * 0.5 + 0.05));
      knee.rotation.z = sx * 0.72;
      group.add(knee);
    }
  }
  void braceGeom;

  // --- 4. CHUNKY MOSSY MULTI-SHINGLE PITCHED ROOF (Images 1 & 2!) ---
  const overhangX = 0.58;
  const overhangZ = 0.52;
  const slopeRun = W * 0.5 + overhangX;
  const slopeRise = RH + 0.28;
  const slopeLen = Math.hypot(slopeRun, slopeRise);
  const slopeAngle = Math.atan2(slopeRise, slopeRun);

  // Solid dark roof deck backing
  for (const sx of [-1, 1]) {
    const deck = new THREE.Mesh(
      new THREE.BoxGeometry(slopeLen, 0.22, D + overhangZ * 2),
      darkTimberMat
    );
    deck.position.set(
      sx * (slopeRun * 0.5 - 0.06),
      baseH + H + RH - slopeRise * 0.5 + 0.06,
      0
    );
    deck.rotation.z = -sx * slopeAngle;
    deck.castShadow = true;
    group.add(deck);

    // Individual overlapping chunky stylized shingle courses (5 rows x 6 cols per side)
    const rows = 5;
    const cols = 6;
    const tileW = (slopeLen / rows) * 1.12;
    const tileD = ((D + overhangZ * 2) / cols) * 1.04;
    const tileGeom = new THREE.BoxGeometry(tileW, 0.16, tileD);
    for (let r = 0; r < rows; r++) {
      const rt = (r + 0.5) / rows;
      const along = rt * slopeLen;
      const offsetZ = (r % 2) * (tileD * 0.35);
      for (let c = 0; c < cols; c++) {
        const ct = (c + 0.5) / cols - 0.5;
        const localZ = ct * (D + overhangZ * 1.85) + (c === cols - 1 ? 0 : offsetZ * 0.28);
        const mat = roofMats[Math.floor(rand() * roofMats.length)];
        const tile = new THREE.Mesh(tileGeom, mat);
        const lift = 0.14 + r * 0.012 + (rand() - 0.5) * 0.03;
        const cx = sx * (along * Math.cos(slopeAngle) - 0.04);
        const cy = baseH + H + RH - along * Math.sin(slopeAngle) + 0.14;
        tile.position.set(
          cx + sx * Math.sin(slopeAngle) * lift,
          cy + Math.cos(slopeAngle) * lift,
          localZ
        );
        tile.rotation.z = -sx * (slopeAngle + 0.04 + (rand() - 0.5) * 0.05);
        tile.rotation.y = (rand() - 0.5) * 0.06;
        tile.scale.set(0.92 + rand() * 0.16, 0.85 + rand() * 0.35, 0.9 + rand() * 0.16);
        group.add(tile);
      }
    }
  }

  // Thick timber ridge cap beam along roof peak
  const ridgeCap = new THREE.Mesh(
    new THREE.BoxGeometry(0.46, 0.38, D + overhangZ * 2.1),
    timberMat
  );
  ridgeCap.position.set(0, baseH + H + RH + 0.18, 0);
  group.add(ridgeCap);

  // --- 5. ARCHED WOODEN DOOR, RING HANDLE, STEP & WARM LANTERNS (Images 1 & 2) ---
  const doorW = 1.18;
  const doorH = 1.65;
  const doorZ = D * 0.5 + 0.04;

  const doorFrame = new THREE.Mesh(
    new THREE.BoxGeometry(doorW + 0.36, doorH + 0.22, 0.24),
    timberMat
  );
  doorFrame.position.set(0, baseH + doorH * 0.5, doorZ);
  group.add(doorFrame);

  // Curved lintel cap above door
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.62, 0.24, 0.34), timberMat);
  lintel.position.set(0, baseH + doorH + 0.14, doorZ + 0.04);
  group.add(lintel);

  const doorPanel = new THREE.Mesh(new THREE.BoxGeometry(doorW, doorH, 0.14), darkTimberMat);
  doorPanel.position.set(0, baseH + doorH * 0.5, doorZ + 0.06);
  group.add(doorPanel);

  // Iron ring door handle
  const ringHandle = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.028, 6, 12), ironMat);
  ringHandle.position.set(0.28, baseH + doorH * 0.48, doorZ + 0.16);
  group.add(ringHandle);

  // Stone doorstep
  const doorstep = new THREE.Mesh(new THREE.BoxGeometry(doorW + 0.52, 0.26, 0.65), stoneMat);
  doorstep.position.set(0, baseH * 0.45, doorZ + 0.26);
  group.add(doorstep);

  // Hanging warm lanterns flanking door
  if (spec.hasLanterns) {
    for (const sx of [-1, 1]) {
      const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.32), ironMat);
      bracket.position.set(sx * (doorW * 0.5 + 0.45), baseH + doorH * 0.85, doorZ + 0.12);
      group.add(bracket);

      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.3, 0.22), warmGlowMat);
      lamp.position.set(sx * (doorW * 0.5 + 0.45), baseH + doorH * 0.68, doorZ + 0.24);
      group.add(lamp);

      const cap = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.14, 4), ironMat);
      cap.position.set(sx * (doorW * 0.5 + 0.45), baseH + doorH * 0.86, doorZ + 0.24);
      cap.rotation.y = Math.PI * 0.25;
      group.add(cap);
    }
  }

  // Framed windows on back & sides
  const addWindow = (wx: number, wy: number, wz: number, rotY: number) => {
    const winGroup = new THREE.Group();
    winGroup.position.set(wx, wy, wz);
    winGroup.rotation.y = rotY;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.92, 0.18), timberMat);
    const sill = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.14, 0.26), timberMat);
    sill.position.y = -0.46;
    const pane = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.72, 0.08), warmGlowMat);
    pane.position.z = 0.05;
    const barV = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.74, 0.12), darkTimberMat);
    barV.position.z = 0.07;
    const barH = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.08, 0.12), darkTimberMat);
    barH.position.z = 0.07;
    winGroup.add(frame, sill, pane, barV, barH);
    group.add(winGroup);
  };

  // Back wall twin windows
  addWindow(-W * 0.24, baseH + H * 0.52, -D * 0.5 - 0.04, Math.PI);
  addWindow(W * 0.24, baseH + H * 0.52, -D * 0.5 - 0.04, Math.PI);
  // Gable attic window (unless barrel emblem occupies front gable)
  if (!spec.hasBarrelEmblem) {
    addWindow(0, baseH + H + RH * 0.42, D * 0.5 + 0.04, 0);
  }

  // --- 6. TALL STEPPED STONE CHIMNEY ---
  const chimX = spec.chimneySide * (W * 0.36);
  const chimZ = -D * 0.22;
  const chimH = H + RH + 1.55;
  const chimShaft = new THREE.Mesh(new THREE.BoxGeometry(0.84, chimH, 0.84), stoneMat);
  chimShaft.position.set(chimX, baseH + chimH * 0.5, chimZ);
  chimShaft.castShadow = true;
  group.add(chimShaft);

  const chimCap = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.28, 1.06), stoneMat);
  chimCap.position.set(chimX, baseH + chimH + 0.1, chimZ);
  group.add(chimCap);

  const chimneyTopLocal = new THREE.Vector3(chimX, baseH + chimH + 0.32, chimZ);

  // --- 7. ARCHETYPE SIGNATURE 1: TAVERN BARREL EMBLEM & SIDE BARREL RACK (Image 1!) ---
  if (spec.hasBarrelEmblem) {
    const emblem = new THREE.Group();
    emblem.position.set(0, baseH + H + RH * 0.42, D * 0.5 + 0.14);
    const barrelRim = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.34, 14), timberMat);
    barrelRim.rotation.x = Math.PI * 0.5;
    const emblemFace = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.37, 14), canvasMat);
    emblemFace.rotation.x = Math.PI * 0.5;
    const emblemRing = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.06, 6, 14), ironMat);
    emblemRing.position.z = 0.16;
    emblem.add(barrelRim, emblemFace, emblemRing);
    group.add(emblem);
  }

  if (spec.hasBarrelRack) {
    const rackSide = spec.chimneySide;
    const rackX = rackSide * (W * 0.5 + 0.68);
    const rackGroup = new THREE.Group();
    rackGroup.position.set(rackX, baseH * 0.25, 0.1);

    // Timber cradle rack posts & floor beams
    const floorBeam = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.14, 2.75), timberMat);
    floorBeam.position.y = 0.08;
    rackGroup.add(floorBeam);
    for (const rz of [-1.25, 1.25]) {
      const rp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.75, 0.2), timberMat);
      rp.position.set(rackSide * 0.36, 0.9, rz);
      rackGroup.add(rp);
    }

    // Bottom row of 3 horizontal barrels + stacked larger barrels on top (Image 1 Right View!)
    const barrelCoords: Array<[number, number, number, number]> = [
      [0, 0.52, -0.78, 0.36],
      [0, 0.52, 0.02, 0.38],
      [0, 0.52, 0.84, 0.35],
      [0, 1.26, -0.36, 0.46],
      [0, 1.18, 0.52, 0.34],
    ];
    for (const [bx, by, bz, br] of barrelCoords) {
      const b = createBarrelMesh(timberMat, ironMat, br, 0.95);
      b.rotation.z = Math.PI * 0.5;
      b.position.set(bx + 0.45, by, bz);
      rackGroup.add(b);
    }
    group.add(rackGroup);
  }

  // Flanking upright barrels beside front/left walls
  for (let i = 0; i < Math.min(3, spec.barrelCount); i++) {
    const b = createBarrelMesh(timberMat, ironMat, 0.36, 0.86);
    const side = i % 2 === 0 ? -1 : 1;
    b.position.set(
      side * (W * 0.5 + 0.46),
      0.04,
      i === 0 ? D * 0.36 : -D * 0.32 + i * 0.4
    );
    group.add(b);
  }

  // --- 8. ARCHETYPE SIGNATURE 2: WINDMILL TOWER & ANIMATED SAILS (Image 2!) ---
  let sailHub: THREE.Group | null = null;
  if (spec.archetype === 'windmill') {
    const tx = spec.towerSide * (W * 0.36);
    const tz = D * 0.24;
    const towerR = 1.48;
    const towerH = H + RH + 1.85;

    const towerCyl = new THREE.Mesh(
      new THREE.CylinderGeometry(towerR * 0.88, towerR * 1.04, towerH, 14),
      plasterMat
    );
    towerCyl.position.set(tx, baseH + towerH * 0.5, tz);
    towerCyl.castShadow = true;
    group.add(towerCyl);

    const towerOutline = new THREE.Mesh(
      new THREE.CylinderGeometry(towerR * 0.88, towerR * 1.04, towerH, 14),
      outlineMat
    );
    towerOutline.position.copy(towerCyl.position);
    group.add(towerOutline);

    // Timber collar ring & conical shingled cap
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(towerR * 0.98, towerR * 0.98, 0.26, 14),
      timberMat
    );
    collar.position.set(tx, baseH + towerH, tz);
    group.add(collar);

    const capH = 1.85;
    const towerCap = new THREE.Mesh(
      new THREE.ConeGeometry(towerR * 1.24, capH, 12),
      roofMats[0]
    );
    towerCap.position.set(tx, baseH + towerH + capH * 0.5 + 0.1, tz);
    towerCap.castShadow = true;
    group.add(towerCap);

    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), ironMat);
    finial.position.set(tx, baseH + towerH + capH + 0.15, tz);
    group.add(finial);

    // Rotating 4-Blade Timber & Canvas Windmill Sails (Front of tower!)
    sailHub = new THREE.Group();
    sailHub.position.set(tx, baseH + towerH - 0.15, tz + towerR * 0.96);

    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.55, 10), darkTimberMat);
    axle.rotation.x = Math.PI * 0.5;
    sailHub.add(axle);

    const hubCap = new THREE.Mesh(new THREE.SphereGeometry(0.26, 8, 6), ironMat);
    hubCap.position.z = 0.26;
    sailHub.add(hubCap);

    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Group();
      blade.rotation.z = (i * Math.PI) / 2 + Math.PI * 0.25;

      const spar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 3.65, 0.14), timberMat);
      spar.position.y = 1.85;
      blade.add(spar);

      const frameTop = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.09, 0.09), timberMat);
      frameTop.position.set(0.32, 3.52, 0.04);
      blade.add(frameTop);

      const frameBot = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.09, 0.09), timberMat);
      frameBot.position.set(0.28, 1.05, 0.04);
      blade.add(frameBot);

      const cloth = new THREE.Mesh(new THREE.BoxGeometry(0.84, 2.38, 0.04), canvasMat);
      cloth.position.set(0.3, 2.28, 0.06);
      cloth.rotation.y = 0.14;
      blade.add(cloth);

      sailHub.add(blade);
    }
    group.add(sailHub);

    // Stone steps + wooden ladder on tower side (Image 2 Left View)
    if (spec.hasLadderAndSteps) {
      const stepX = tx + spec.towerSide * (towerR + 0.35);
      for (let s = 0; s < 3; s++) {
        const st = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.32 * (s + 1), 0.72), stoneMat);
        st.position.set(stepX, 0.16 * (s + 1), tz - 0.8 + s * 0.52);
        group.add(st);
      }
      const ladder = new THREE.Group();
      ladder.position.set(stepX, 1.85, tz + 0.25);
      ladder.rotation.z = spec.towerSide * 0.22;
      for (const rz of [-0.22, 0.22]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.4, 0.08), timberMat);
        rail.position.z = rz;
        ladder.add(rail);
      }
      for (let r = 0; r < 6; r++) {
        const rung = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.46), darkTimberMat);
        rung.position.y = -0.95 + r * 0.38;
        ladder.add(rung);
      }
      group.add(ladder);
    }

    // Wooden rope hoist crane sticking off tower (Image 2 Left View)
    if (spec.hasHoistCrane) {
      const crane = new THREE.Group();
      crane.position.set(tx + spec.towerSide * (towerR * 0.85), baseH + H + 1.15, tz);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.14, 0.14), timberMat);
      arm.position.x = spec.towerSide * 0.45;
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.12, 0.12), timberMat);
      strut.position.set(spec.towerSide * 0.28, -0.28, 0);
      strut.rotation.z = spec.towerSide * 0.72;
      const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.55, 5), sackMat);
      rope.position.set(spec.towerSide * 0.88, -0.78, 0);
      crane.add(arm, strut, rope);
      group.add(crane);
    }
  }

  // --- 9. SIDE LEAN-TO GRAIN SHED + FLOUR SACKS + FIREWOOD (Image 2 Right & Back Views) ---
  if (spec.hasGrainShed) {
    const shedSide = spec.archetype === 'windmill' ? -spec.towerSide : -spec.chimneySide;
    const shedX = shedSide * (W * 0.5 + 0.76);
    const shed = new THREE.Group();
    shed.position.set(shedX, 0, -0.2);

    for (const sz of [-0.95, 0.95]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.95, 0.18), timberMat);
      post.position.set(shedSide * 0.55, 0.98, sz);
      shed.add(post);
    }
    const shedRoof = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.16, 2.35), darkTimberMat);
    shedRoof.position.set(0.02 * shedSide, 2.02, 0);
    shedRoof.rotation.z = -shedSide * 0.24;
    shed.add(shedRoof);

    // Stacked flour sacks tucked under the grain awning
    for (let s = 0; s < 4; s++) {
      const sack = createFlourSackMesh(sackMat, darkTimberMat);
      sack.position.set(
        (rand() - 0.5) * 0.35,
        s === 3 ? 0.52 : 0.02,
        -0.55 + (s % 3) * 0.52
      );
      sack.rotation.y = rand() * Math.PI;
      shed.add(sack);
    }
    group.add(shed);
  }

  // Stacked firewood pile at back wall
  if (spec.hasFirewood) {
    const logGeom = new THREE.CylinderGeometry(0.11, 0.12, 0.78, 6);
    logGeom.rotateX(Math.PI * 0.5);
    const woodPile = new THREE.Group();
    woodPile.position.set(-spec.chimneySide * (W * 0.22), 0.12, -D * 0.5 - 0.42);
    const rows = [3, 2, 1];
    rows.forEach((count, rowIdx) => {
      for (let i = 0; i < count; i++) {
        const log = new THREE.Mesh(logGeom, darkTimberMat);
        log.position.set((i - (count - 1) * 0.5) * 0.24, rowIdx * 0.2, (rand() - 0.5) * 0.06);
        woodPile.add(log);
      }
    });
    group.add(woodPile);
  }

  // --- 10. BAKERY BREAD-OVEN ALCOVE, STRIPED SWAYING AWNING & LOAF TABLE ---
  const swayParts: THREE.Object3D[] = [];
  let beaconSweepPivot: THREE.Group | null = null;
  const lanternGlowMats: THREE.ShaderMaterial[] = [];

  // Smooth camera-facing optical radial lantern glow (zero square/X-plane edges!)
  const addLanternHalo = (lx: number, ly: number, lz: number, size = 0.85) => {
    const haloMat = createOpticalLanternGlowMaterial(u, '#ffe094');
    haloMat.uniforms.uScale.value = size;
    lanternGlowMats.push(haloMat);
    const sprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), haloMat);
    sprite.position.set(lx, ly, lz);
    sprite.renderOrder = 8;
    group.add(sprite);
  };

  if (spec.hasLanterns && spec.archetype !== 'lighthouse') {
    addLanternHalo(-0.92, baseH + 1.18, D * 0.5 + 0.24, 0.72);
    addLanternHalo(0.92, baseH + 1.18, D * 0.5 + 0.24, 0.72);
  }

  if (spec.archetype === 'bakery') {
    // Curved domed masonry bread oven on side wall with warm glowing ember mouth
    const ovenSide = -spec.chimneySide;
    const ovenX = ovenSide * (W * 0.5 + 0.62);
    const ovenBase = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 1.08, 1.25, 10), stoneMat);
    ovenBase.position.set(ovenX, 0.62, 0.2);
    const ovenDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.96, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58),
      roofMats[0]
    );
    ovenDome.position.set(ovenX, 1.18, 0.2);
    const ovenMouth = new THREE.Mesh(new THREE.CircleGeometry(0.36, 10), warmGlowMat);
    ovenMouth.position.set(ovenX, 1.18, 1.14);
    addLanternHalo(ovenX, 1.18, 1.22, 0.92);
    group.add(ovenBase, ovenDome, ovenMouth);

    // Striped terracotta-and-cream shop awning above front bakery door
    const awningGroup = new THREE.Group();
    awningGroup.position.set(0, baseH + 2.25, D * 0.5 + 0.14);
    const stripeA = createStylizedObjectMaterial(u, {
      baseColor: '#cf5a48',
      shadowColor: '#6b3352',
      highlightColor: '#ed8470',
    });
    const stripeB = createStylizedObjectMaterial(u, {
      baseColor: '#f5ebd6',
      shadowColor: '#8d7da6',
      highlightColor: '#fffbf0',
    });
    const stripeCount = 7;
    const awningW = Math.min(W * 0.72, 3.2);
    const sw = awningW / stripeCount;
    for (let i = 0; i < stripeCount; i++) {
      const strip = new THREE.Mesh(
        new THREE.BoxGeometry(sw * 0.96, 0.08, 1.05),
        i % 2 === 0 ? stripeA : stripeB
      );
      strip.position.set(-awningW * 0.5 + (i + 0.5) * sw, -0.18, 0.45);
      strip.rotation.x = 0.36;
      awningGroup.add(strip);
    }
    group.add(awningGroup);
    swayParts.push(awningGroup);

    // Rustic outdoor wooden bread table with golden loaves
    const table = new THREE.Group();
    table.position.set(spec.chimneySide * (W * 0.34), 0, D * 0.5 + 0.75);
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.12, 0.65), timberMat);
    top.position.y = 0.76;
    table.add(top);
    for (const lx of [-0.52, 0.52]) {
      for (const lz of [-0.22, 0.22]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.76, 0.1), darkTimberMat);
        leg.position.set(lx, 0.38, lz);
        table.add(leg);
      }
    }
    const loafMat = createStylizedObjectMaterial(u, {
      baseColor: '#d99b48',
      shadowColor: '#75483a',
      highlightColor: '#f7c873',
    });
    for (let l = 0; l < 3; l++) {
      const loaf = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), loafMat);
      loaf.scale.set(1.35, 0.72, 0.88);
      loaf.position.set(-0.36 + l * 0.36, 0.9, (l % 2 - 0.5) * 0.12);
      table.add(loaf);
    }
    group.add(table);
  }

  // --- 11. SWAYING CLOTH VILLAGE BANNER (Tavern, Bakery & Cozy Cottages) ---
  if (spec.hasBanner && spec.archetype !== 'lighthouse') {
    const bannerPivot = new THREE.Group();
    const bx = spec.chimneySide * (W * 0.5 + 0.12);
    bannerPivot.position.set(bx, baseH + H - 0.35, D * 0.5 - 0.25);
    const pole = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.08, 0.08), darkTimberMat);
    pole.position.x = spec.chimneySide * 0.42;
    const clothMat = createStylizedObjectMaterial(u, {
      baseColor: spec.archetype === 'bakery' ? '#e59a45' : '#b84b62',
      shadowColor: '#56315e',
      highlightColor: spec.archetype === 'bakery' ? '#ffd085' : '#e07a8e',
      doubleSide: true,
    });
    const cloth = new THREE.Mesh(new THREE.BoxGeometry(0.62, 1.05, 0.05), clothMat);
    cloth.position.set(spec.chimneySide * 0.54, -0.58, 0);
    bannerPivot.add(pole, cloth);
    group.add(bannerPivot);
    swayParts.push(bannerPivot);
  }

  // --- 12. COASTAL LIGHTHOUSE TOWER ARCHETYPE (Replaces cottage body cleanly!) ---
  if (spec.archetype === 'lighthouse') {
    // Clear the cottage children and build a dedicated sculpted Ghibli Coastal Lighthouse
    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }
    lanternGlowMats.length = 0;

    const towerH = spec.wallHeight; // 7.6..9.0m
    const baseR = spec.width * 0.52;
    const topR = baseR * 0.62;

    // Deep octagonal stone plinth skirt so lighthouse never floats on coastal cliffs
    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(baseR * 1.12, baseR * 1.24, 1.8, 10),
      stoneMat
    );
    plinth.position.y = 0.25;
    plinth.castShadow = true;
    group.add(plinth);

    // Tapered cream plaster drum + violet anime ink outline
    const drumGeom = new THREE.CylinderGeometry(topR, baseR, towerH, 14);
    const drum = new THREE.Mesh(drumGeom, plasterMat);
    drum.position.y = 1.05 + towerH * 0.5;
    drum.castShadow = true;
    const drumInk = new THREE.Mesh(drumGeom, outlineMat);
    drumInk.position.copy(drum.position);
    group.add(drum, drumInk);

    // Painted crimson-plum maritime bands around the drum
    const bandMat = roofMats[0];
    for (const frac of [0.34, 0.68]) {
      const rBand = baseR + (topR - baseR) * frac + 0.06;
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(rBand * 0.96, rBand * 1.02, towerH * 0.17, 14),
        bandMat
      );
      band.position.y = 1.05 + towerH * frac;
      group.add(band);
    }

    // Timber entrance doorway at base (+Z)
    const lhDoor = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.9, 0.32), timberMat);
    lhDoor.position.set(0, 1.65, baseR * 0.92);
    const lhStep = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.45, 0.9), stoneMat);
    lhStep.position.set(0, 0.72, baseR * 1.05);
    group.add(lhDoor, lhStep);
    addLanternHalo(0, 2.55, baseR * 1.12, 0.7);

    // Wraparound gallery balcony + dark railing posts
    const galleryY = 1.05 + towerH;
    const gallery = new THREE.Mesh(
      new THREE.CylinderGeometry(topR * 1.38, topR * 1.18, 0.36, 14),
      stoneMat
    );
    gallery.position.y = galleryY;
    group.add(gallery);

    const railRing = new THREE.Mesh(
      new THREE.TorusGeometry(topR * 1.3, 0.06, 6, 16),
      ironMat
    );
    railRing.rotation.x = Math.PI * 0.5;
    railRing.position.y = galleryY + 0.72;
    group.add(railRing);
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.72, 5), ironMat);
      post.position.set(Math.cos(ang) * topR * 1.3, galleryY + 0.36, Math.sin(ang) * topR * 1.3);
      group.add(post);
    }

    // Glowing lantern house (emissive core — zero dynamic PointLights!)
    const lanternH = 1.45;
    const lanternCore = new THREE.Mesh(
      new THREE.CylinderGeometry(topR * 0.74, topR * 0.74, lanternH, 10),
      warmGlowMat
    );
    lanternCore.position.y = galleryY + 0.18 + lanternH * 0.5;
    group.add(lanternCore);
    addLanternHalo(0, lanternCore.position.y, 0, 2.2);

    // Conical roof dome + brass spire finial
    const cap = new THREE.Mesh(
      new THREE.ConeGeometry(topR * 1.08, spec.roofHeight, 12),
      roofMats[0]
    );
    cap.position.y = galleryY + 0.18 + lanternH + spec.roofHeight * 0.46;
    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.85, 6), ironMat);
    spire.position.y = cap.position.y + spec.roofHeight * 0.5 + 0.35;
    group.add(cap, spire);

    // Rotating soft Fresnel-faded volumetric beacon light shafts (zero hard geometric cone edges!)
    beaconSweepPivot = new THREE.Group();
    beaconSweepPivot.position.set(0, lanternCore.position.y, 0);
    const beamMat = createLighthouseBeamMaterial(u);
    const coneLen = 22.0;
    // Open tapered cylinder starting cleanly at lantern glass radius -> wide soft sea-mist spread
    const beamGeom = new THREE.CylinderGeometry(topR * 0.42, 4.4, coneLen, 24, 1, true);
    beamGeom.rotateX(Math.PI * 0.5);
    beamGeom.translate(0, 0, coneLen * 0.5 + topR * 0.35);
    const beamA = new THREE.Mesh(beamGeom, beamMat);
    beamA.renderOrder = 7;
    const beamB = new THREE.Mesh(beamGeom, beamMat);
    beamB.rotation.y = Math.PI;
    beamB.renderOrder = 7;
    beaconSweepPivot.add(beamA, beamB);
    group.add(beaconSweepPivot);
  }

  group.scale.setScalar(spec.scale);

  const scaledHalfW = (spec.archetype === 'lighthouse' ? spec.width * 0.62 : W * 0.54) * spec.scale;
  const scaledHalfD = (spec.archetype === 'lighthouse' ? spec.width * 0.62 : D * 0.54) * spec.scale;
  const footprintRadius = Math.hypot(scaledHalfW, scaledHalfD) * 0.92;
  const doorLocalOffset = new THREE.Vector3(
    0,
    0,
    (spec.archetype === 'lighthouse' ? spec.width * 0.65 : D * 0.5 + 0.9) * spec.scale
  );

  return {
    group,
    spec,
    chimneyTopLocal:
      spec.archetype === 'lighthouse' ? null : chimneyTopLocal.multiplyScalar(spec.scale),
    footprintRadius,
    halfW: scaledHalfW,
    halfD: scaledHalfD,
    doorLocalOffset,
    update: (elapsed, dt, windStrength) => {
      if (sailHub) {
        const spinRate = spec.sailSpeed * (0.45 + windStrength * 2.1);
        sailHub.rotation.z += spec.sailSpinDir * spinRate * dt;
      }
      if (beaconSweepPivot) {
        beaconSweepPivot.rotation.y += spec.sailSpeed * dt;
      }
      if (swayParts.length > 0) {
        const sway = Math.sin(elapsed * (2.2 + windStrength * 3.2) + spec.seed) * (0.04 + windStrength * 0.12);
        for (let i = 0; i < swayParts.length; i++) {
          swayParts[i].rotation.z = sway;
        }
      }
    },
  };
}

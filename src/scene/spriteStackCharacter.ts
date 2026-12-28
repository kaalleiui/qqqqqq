import * as THREE from 'three';
import type { SharedShaderUniforms } from './stylizedShaders';

export const SPRITE_VOXEL_SIZE = 0.044;
export const SPRITE_SLICE_COUNT = 36;
export const SPRITE_CHARACTER_HEIGHT = SPRITE_SLICE_COUNT * SPRITE_VOXEL_SIZE;

export type CharacterPartId =
  | 'leftLeg'
  | 'rightLeg'
  | 'torso'
  | 'leftArm'
  | 'rightArm'
  | 'head'
  | 'hairTail';

export interface VoxelCell {
  x: number;
  y: number;
  z: number;
  color: string;
}

export interface SpriteStackPartSpec {
  id: CharacterPartId;
  pivotVoxel: [number, number, number];
  voxels: VoxelCell[];
}

export interface SpriteStackCharacterRig {
  group: THREE.Group;
  update: (
    elapsed: number,
    dt: number,
    speed: number,
    windStrength: number,
    isSprinting?: boolean
  ) => void;
  dispose: () => void;
}

// Cozy pixel-art palette faithfully matched to the Flower Blouse Girl sprite-stack sheet
const PAL = {
  shoeOutline: '#2a2430',
  shoeDark: '#3b3646',
  shoeMid: '#565066',
  shoeShine: '#847e96',
  sockWhite: '#fdfbf5',
  sockShade: '#e5dfd3',
  skinLight: '#ffecd9',
  skinMid: '#fad5bc',
  skinShade: '#e6b196',
  blush: '#f89ea2',
  mouth: '#cf7d76',
  eyeOutline: '#2d1914',
  eyeDark: '#47281e',
  eyeIris: '#7c4b37',
  eyeSparkle: '#ffffff',
  skirtOutline: '#244646',
  skirtDark: '#315d5b',
  skirtMid: '#467c78',
  skirtLight: '#639d98',
  skirtBelt: '#386865',
  blouseWhite: '#fffdf7',
  blouseShade: '#eae3d6',
  flowerRed: '#eb5e68',
  flowerLeaf: '#68a66b',
  ribbonDark: '#a62630',
  ribbonMid: '#e63d46',
  ribbonLight: '#ff7379',
  hairOutline: '#593624',
  hairDark: '#7a4d34',
  hairMid: '#a9724c',
  hairLight: '#d1996e',
  hairShine: '#f0c89c',
} as const;

class VoxelLayerMap {
  private readonly map = new Map<string, VoxelCell>();

  public set(x: number, y: number, z: number, color: string): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    const iz = Math.round(z);
    this.map.set(`${ix},${iy},${iz}`, { x: ix, y: iy, z: iz, color });
  }

  public has(x: number, y: number, z: number): boolean {
    return this.map.has(`${Math.round(x)},${Math.round(y)},${Math.round(z)}`);
  }

  public delete(x: number, y: number, z: number): void {
    this.map.delete(`${Math.round(x)},${Math.round(y)},${Math.round(z)}`);
  }

  public toArray(): VoxelCell[] {
    return Array.from(this.map.values());
  }
}

/**
 * Pure deterministic generator producing all 36 vertical pixel-art sprite-stack layers
 * of Flower Blouse Girl, partitioned into 7 articulated limb/body/head/hair stacks.
 * Local coordinate convention: -Z = Front (face/eyes/chest bow/toes), +Z = Back (wavy hair/back red bow).
 */
export function buildFlowerBlouseGirlSlices(): SpriteStackPartSpec[] {
  const leftLeg = new VoxelLayerMap();
  const rightLeg = new VoxelLayerMap();
  const torso = new VoxelLayerMap();
  const leftArm = new VoxelLayerMap();
  const rightArm = new VoxelLayerMap();
  const head = new VoxelLayerMap();
  const hairTail = new VoxelLayerMap();

  // --- 1. LEGS, WHITE SOCKS & MARY JANE SHOES (Slices 0..10) ---
  const buildLeg = (target: VoxelLayerMap, cx: number) => {
    // Slices 0..2: Mary Jane black shoes with white instep strap and rounded front toes (-Z)
    for (let y = 0; y <= 2; y++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -2; dz <= 1; dz++) {
          // Taper toe corners at front
          if (dz === -2 && Math.abs(dx) === 1 && y >= 1) continue;
          if (y === 2 && dz === -2) continue;
          let col: string = PAL.shoeDark;
          if (y === 0) col = PAL.shoeOutline;
          else if (y === 1 && dz === -2) col = PAL.shoeShine;
          else if (y === 1 && dz <= 0) col = PAL.shoeMid;
          else if (y === 2 && dz === -1) col = PAL.sockWhite; // Crisp Mary Jane white strap!
          else if (y === 2 && dz === 0 && dx === 0) col = PAL.sockWhite;
          else col = PAL.shoeDark;
          target.set(cx + dx, y, dz, col);
        }
      }
    }

    // Slices 3..5: Crisp white ankle socks
    for (let y = 3; y <= 5; y++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (Math.abs(dx) === 1 && Math.abs(dz) === 1) continue;
          const isFrontLit = dz < 0 || (dx === 0 && dz === 0);
          const col = y === 5 && dz > 0 ? PAL.sockShade : isFrontLit ? PAL.sockWhite : PAL.sockShade;
          target.set(cx + dx, y, dz, col);
        }
      }
    }

    // Slices 6..10: Warm peach bare legs
    for (let y = 6; y <= 10; y++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (Math.abs(dx) === 1 && Math.abs(dz) === 1) continue;
          let col: string = dz <= 0 ? PAL.skinLight : PAL.skinMid;
          if (dz > 0 || (y === 10 && Math.abs(dx) === 1)) col = PAL.skinShade;
          target.set(cx + dx, y, dz, col);
        }
      }
    }
  };

  buildLeg(leftLeg, -2);
  buildLeg(rightLeg, 2);

  // --- 2. PLEATED FOREST-TEAL SKIRT (Slices 9..15) ---
  for (let y = 9; y <= 15; y++) {
    const t = (y - 9) / 6; // 0 = flared hem, 1 = fitted waist
    const rx = 5.3 - t * 1.55;
    const rz = 4.3 - t * 1.25;
    for (let x = -6; x <= 6; x++) {
      for (let z = -5; z <= 5; z++) {
        const normR = Math.hypot(x / rx, z / rz);
        if (normR > 1.02) continue;
        // Hollow underside slightly at hem so legs clearly emerge from skirt
        if (y <= 10 && normR < 0.45) continue;

        const angle = Math.atan2(z, x);
        const pleatWave = Math.sin(angle * 10.0);
        let col: string = PAL.skirtMid;
        if (y === 15) {
          col = PAL.skirtBelt;
        } else if (y === 9 && normR > 0.85) {
          col = pleatWave > 0.2 ? PAL.skirtDark : PAL.skirtOutline;
        } else if (pleatWave > 0.35) {
          col = PAL.skirtLight;
        } else if (pleatWave < -0.35) {
          col = PAL.skirtDark;
        }
        torso.set(x, y, z, col);
      }
    }
  }

  // --- 3. FLORAL WHITE BLOUSE + CRIMSON FRONT BOW + COLLAR + NECK (Slices 16..23) ---
  for (let y = 16; y <= 21; y++) {
    const t = (y - 16) / 5;
    const rx = 3.55 + Math.sin(t * Math.PI) * 0.45;
    const rz = 2.65 + Math.sin(t * Math.PI) * 0.25;
    for (let x = -4; x <= 4; x++) {
      for (let z = -3; z <= 3; z++) {
        const normR = Math.hypot(x / rx, z / rz);
        if (normR > 1.0) continue;

        let col: string = z <= 0 ? PAL.blouseWhite : PAL.blouseShade;
        // Subtle floral rosebud & tiny sage-leaf print scattered across the blouse!
        const isSurface = normR > 0.62;
        if (isSurface && y >= 16 && y <= 20) {
          const hash = ((x * 37 + y * 53 + z * 19) & 15);
          if (hash === 3 || hash === 11) {
            col = PAL.flowerRed;
          } else if (hash === 4 || hash === 12) {
            col = PAL.flowerLeaf;
          }
        }
        torso.set(x, y, z, col);
      }
    }
  }

  // Iconic Crimson-Red Front Chest Bow Ribbon (on front -Z of blouse, Slices 17..20)
  // Center knot + left/right puffy bow loops + twin hanging ribbon tails!
  torso.set(0, 19, -3, PAL.ribbonLight);
  torso.set(0, 20, -3, PAL.ribbonMid);
  // Bow loops
  torso.set(-1, 20, -3, PAL.ribbonLight);
  torso.set(-2, 20, -3, PAL.ribbonMid);
  torso.set(-1, 19, -3, PAL.ribbonMid);
  torso.set(-2, 19, -3, PAL.ribbonDark);
  torso.set(1, 20, -3, PAL.ribbonLight);
  torso.set(2, 20, -3, PAL.ribbonMid);
  torso.set(1, 19, -3, PAL.ribbonMid);
  torso.set(2, 19, -3, PAL.ribbonDark);
  // Twin hanging ribbon tails
  torso.set(-1, 18, -3, PAL.ribbonMid);
  torso.set(-1, 17, -3, PAL.ribbonDark);
  torso.set(1, 18, -3, PAL.ribbonMid);
  torso.set(1, 17, -3, PAL.ribbonDark);

  // Crisp White Peter-Pan Collar (Slice 21..22)
  for (let x = -3; x <= 3; x++) {
    for (let z = -2; z <= 2; z++) {
      if (Math.hypot(x / 3.2, z / 2.3) <= 1.0) {
        if (z === -2 && x === 0) continue; // cute front collar V-notch
        torso.set(x, 22, z, z <= 0 ? PAL.blouseWhite : PAL.blouseShade);
      }
    }
  }

  // Warm Peach Neck (Slices 22..23)
  for (let y = 22; y <= 23; y++) {
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        if (Math.abs(x) === 1 && Math.abs(z) === 1) continue;
        torso.set(x, y, z, y === 22 ? PAL.skinShade : PAL.skinMid);
      }
    }
  }

  // --- 4. PUFFY SHORT SLEEVES, ARMS & LITTLE HANDS (Slices 13..21) ---
  const buildArm = (target: VoxelLayerMap, side: -1 | 1) => {
    const sx = side * 5;
    // Slices 18..21: Puffy white short blouse sleeves
    for (let y = 18; y <= 21; y++) {
      const r = y === 19 || y === 20 ? 1.55 : 1.15;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (Math.hypot(dx, dz) > r) continue;
          let col: string = dz <= 0 ? PAL.blouseWhite : PAL.blouseShade;
          if (y === 19 && dx === side && dz === 0) col = PAL.flowerRed;
          target.set(sx + dx, y, dz, col);
        }
      }
    }
    // Slices 13..17: Warm peach forearms & tiny rounded hands
    for (let y = 13; y <= 17; y++) {
      const outX = y <= 14 ? sx : sx;
      for (let dx = 0; dx <= 1; dx++) {
        const ax = outX + (side > 0 ? dx - 1 : -dx + 1);
        for (let dz = -1; dz <= 0; dz++) {
          if (y === 13 && dz === -1 && dx === 1) continue;
          const col = dz < 0 ? PAL.skinLight : y <= 14 ? PAL.skinMid : PAL.skinShade;
          target.set(ax, y, dz, col);
        }
      }
    }
  };

  buildArm(leftArm, -1);
  buildArm(rightArm, 1);

  // --- 5. HEAD, PIXEL FACE, BANGS, CHESTNUT HAIR CROWN & BACK RED HAIR BOW (Slices 23..35) ---
  // Face + Head Core (Slices 23..32)
  for (let y = 23; y <= 32; y++) {
    const dy = (y - 27.6) / 4.8;
    const sliceScale = Math.sqrt(Math.max(0.15, 1.0 - dy * dy * 0.78));
    const rx = 4.6 * sliceScale;
    const rz = 4.2 * sliceScale;

    for (let x = -5; x <= 5; x++) {
      for (let z = -5; z <= 5; z++) {
        const normR = Math.hypot(x / rx, z / rz);
        if (normR > 1.0) continue;

        let col: string = PAL.skinLight;
        if (y === 23) col = PAL.skinShade;
        else if (z > 0) col = PAL.skinMid;
        else if (Math.abs(x) >= 3 && z <= 0) col = PAL.skinMid;

        head.set(x, y, z, col);
      }
    }
  }

  // Cute Little Ears (Slices 25..26 on sides)
  head.set(-5, 25, 0, PAL.skinMid);
  head.set(-5, 26, 0, PAL.skinLight);
  head.set(5, 25, 0, PAL.skinMid);
  head.set(5, 26, 0, PAL.skinLight);

  // Crisp Pixel-Art Anime Face Features on Front (-Z face surface!)
  // Find front-most z at each (x, y) so facial pixels sit cleanly flush on the face!
  const paintFrontFacePixel = (x: number, y: number, color: string) => {
    for (let z = -5; z <= 0; z++) {
      if (head.has(x, y, z)) {
        head.set(x, y, z, color);
        return;
      }
    }
  };

  // Gentle smile at Slice 24
  paintFrontFacePixel(0, 24, PAL.mouth);
  // Rosy pink blush cheeks at Slice 25
  paintFrontFacePixel(-3, 25, PAL.blush);
  paintFrontFacePixel(3, 25, PAL.blush);
  // Big warm expressive brown eyes (Slices 25..27, left x=-2..-1, right x=1..2)
  // Left eye
  paintFrontFacePixel(-2, 26, PAL.eyeIris);
  paintFrontFacePixel(-1, 26, PAL.eyeDark);
  paintFrontFacePixel(-2, 27, PAL.eyeSparkle); // crisp anime white catchlight!
  paintFrontFacePixel(-1, 27, PAL.eyeOutline);
  // Right eye
  paintFrontFacePixel(2, 26, PAL.eyeIris);
  paintFrontFacePixel(1, 26, PAL.eyeDark);
  paintFrontFacePixel(1, 27, PAL.eyeSparkle); // crisp anime white catchlight!
  paintFrontFacePixel(2, 27, PAL.eyeOutline);

  // Chestnut Hair Cap, Parted Front Bangs, Side Cheek Locks & Glossy Highlight Arc (Slices 23..35)
  for (let y = 24; y <= 35; y++) {
    const dy = (y - 29.2) / 6.2;
    const domeScale = y >= 31 ? Math.sqrt(Math.max(0.08, 1.0 - ((y - 30.2) / 5.4) ** 2)) : 1.0;
    const rx = 5.45 * domeScale;
    const rz = 5.1 * domeScale;

    for (let x = -6; x <= 6; x++) {
      for (let z = -6; z <= 6; z++) {
        const normR = Math.hypot(x / Math.max(0.8, rx), z / Math.max(0.8, rz));
        if (normR > 1.02) continue;

        // Top crown dome (Slices 31..35): full plush chestnut hair cap with glossy halo
        if (y >= 31) {
          let col: string = PAL.hairMid;
          if (y === 35) col = PAL.hairLight;
          else if ((y === 33 || y === 34) && z <= 1 && Math.abs(x) <= 3) col = PAL.hairShine;
          else if (y >= 32 && normR < 0.78) col = PAL.hairLight;
          else if (normR > 0.92 && y <= 32) col = PAL.hairDark;
          head.set(x, y, z, col);
          continue;
        }

        // Outer hair shell wrapping back & sides (Slices 24..30)
        const isBack = z >= 1;
        const isSide = Math.abs(x) >= 4 && z >= -2;
        if (isBack || isSide) {
          if (normR >= 0.72 || y >= 29) {
            const strandRipple = Math.sin(x * 1.45 + y * 0.55);
            let col: string = strandRipple > 0.32 ? PAL.hairLight : strandRipple < -0.48 ? PAL.hairDark : PAL.hairMid;
            if (normR > 0.95 && z > 3 && y <= 26) col = PAL.hairOutline;
            head.set(x, y, z, col);
          }
        }
      }
    }
  }

  // Parted Front Bangs sweeping gently across forehead (Slices 28..30, z = -4..-5)
  for (let x = -4; x <= 4; x++) {
    const bangBottom = Math.abs(x) === 0 ? 29 : 28;
    for (let y = bangBottom; y <= 30; y++) {
      const bz = Math.abs(x) <= 2 ? -5 : -4;
      const col =
        y === 30 && Math.abs(x) <= 2
          ? PAL.hairShine
          : Math.abs(x) === 4
          ? PAL.hairDark
          : (x + y) % 2 === 0
          ? PAL.hairLight
          : PAL.hairMid;
      head.set(x, y, bz, col);
    }
  }

  // Soft Cheek-Framing Side Hair Locks hanging down beside face (Slices 23..28)
  for (let y = 23; y <= 28; y++) {
    const colL = y === 23 ? PAL.hairDark : y % 2 === 0 ? PAL.hairMid : PAL.hairLight;
    head.set(-4, y, -3, colL);
    head.set(4, y, -3, colL);
    if (y >= 24) {
      head.set(-5, y, -2, PAL.hairMid);
      head.set(5, y, -2, PAL.hairMid);
    }
  }

  // ICONIC CRIMSON-RED HAIR BOW TIED AT UPPER BACK OF HEAD (+Z, Slices 26..31)!
  // Super prominent in 3rd-person POV behind her AND peeks out charmingly in 0° & 90° side views!
  // Center bow knot
  head.set(0, 29, 5, PAL.ribbonLight);
  head.set(0, 29, 6, PAL.ribbonMid);
  head.set(0, 28, 5, PAL.ribbonDark);
  // Left & Right flared bow wings (wide enough to peek out behind her hair at 0°/90° too!)
  for (const side of [-1, 1] as const) {
    head.set(side * 1, 30, 5, PAL.ribbonLight);
    head.set(side * 2, 30, 5, PAL.ribbonMid);
    head.set(side * 3, 30, 4, PAL.ribbonLight);
    head.set(side * 1, 29, 6, PAL.ribbonLight);
    head.set(side * 2, 29, 6, PAL.ribbonMid);
    head.set(side * 3, 29, 5, PAL.ribbonMid);
    head.set(side * 4, 29, 4, PAL.ribbonDark);
    head.set(side * 2, 28, 5, PAL.ribbonDark);
    head.set(side * 3, 28, 4, PAL.ribbonDark);
    // Twin draped ribbon tails cascading below the bow!
    head.set(side * 1, 27, 6, PAL.ribbonMid);
    head.set(side * 2, 26, 6, PAL.ribbonMid);
    head.set(side * 2, 25, 6, PAL.ribbonDark);
  }

  // --- 6. FLOWING WAVY CHESTNUT BACK HAIR TAIL (Slices 14..26 along +Z back) ---
  // Cascading wavy locks swaying gently behind her shoulders & floral blouse!
  for (let y = 14; y <= 26; y++) {
    const t = (26 - y) / 12; // 0 = upper nape, 1 = wavy lower tips
    const halfWidth = Math.round(4.6 - t * 1.1 + Math.sin(y * 0.72) * 0.65);
    const waveZ = Math.round(4.1 + Math.sin(y * 0.68) * 0.75 + t * 0.45);
    for (let x = -halfWidth; x <= halfWidth; x++) {
      // Taper lower tips into charming scalloped wavy curls!
      if (y === 14 && (Math.abs(x) === 0 || Math.abs(x) >= halfWidth)) continue;
      if (y === 15 && Math.abs(x) === halfWidth) continue;

      const curl = Math.sin(x * 1.25 + y * 0.6);
      const backDepth = Math.abs(x) <= halfWidth - 1 ? 2 : 1;
      for (let dz = 0; dz < backDepth; dz++) {
        const z = waveZ - dz;
        let col: string = curl > 0.35 ? PAL.hairLight : curl < -0.35 ? PAL.hairDark : PAL.hairMid;
        if (dz === 0 && (Math.abs(x) === halfWidth || y <= 15)) {
          col = PAL.hairOutline;
        } else if (dz === 1) {
          col = PAL.hairDark;
        }
        hairTail.set(x, y, z, col);
      }
    }
  }

  return [
    { id: 'leftLeg', pivotVoxel: [-2, 10, 0], voxels: leftLeg.toArray() },
    { id: 'rightLeg', pivotVoxel: [2, 10, 0], voxels: rightLeg.toArray() },
    { id: 'torso', pivotVoxel: [0, 9, 0], voxels: torso.toArray() },
    { id: 'leftArm', pivotVoxel: [-5, 20.5, 0], voxels: leftArm.toArray() },
    { id: 'rightArm', pivotVoxel: [5, 20.5, 0], voxels: rightArm.toArray() },
    { id: 'head', pivotVoxel: [0, 23, 0], voxels: head.toArray() },
    { id: 'hairTail', pivotVoxel: [0, 25.5, 3.8], voxels: hairTail.toArray() },
  ];
}

const FACE_DEFS: Array<{
  dir: [number, number, number];
  corners: Array<[number, number, number]>;
  shade: number;
  kind: number; // 0 = top, 1 = side, 2 = bottom
}> = [
  {
    dir: [0, 1, 0],
    corners: [
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
      [0, 1, 0],
    ],
    shade: 1.05,
    kind: 0,
  },
  {
    dir: [0, -1, 0],
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1],
    ],
    shade: 0.72,
    kind: 2,
  },
  {
    dir: [0, 0, 1],
    corners: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    shade: 0.94,
    kind: 1,
  },
  {
    dir: [0, 0, -1],
    corners: [
      [1, 0, 0],
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
    shade: 1.0,
    kind: 1,
  },
  {
    dir: [1, 0, 0],
    corners: [
      [1, 0, 1],
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
    ],
    shade: 0.91,
    kind: 1,
  },
  {
    dir: [-1, 0, 0],
    corners: [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
    ],
    shade: 0.91,
    kind: 1,
  },
];

/**
 * Builds an exposed-face crisp pixel-slice BufferGeometry for an articulated sprite-stack part.
 * Vertices are centered around `part.pivotVoxel` so limbs & head pivot naturally!
 */
export function buildSpriteStackPartGeometry(part: SpriteStackPartSpec): THREE.BufferGeometry {
  const occupied = new Set<string>();
  for (const v of part.voxels) {
    occupied.add(`${v.x},${v.y},${v.z}`);
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const sliceCoords: number[] = [];
  const indices: number[] = [];
  const tmpColor = new THREE.Color();

  const [px, py, pz] = part.pivotVoxel;
  const s = SPRITE_VOXEL_SIZE;

  for (const v of part.voxels) {
    tmpColor.set(v.color);
    for (const face of FACE_DEFS) {
      const nx = v.x + face.dir[0];
      const ny = v.y + face.dir[1];
      const nz = v.z + face.dir[2];
      if (occupied.has(`${nx},${ny},${nz}`)) continue;

      const baseIdx = positions.length / 3;
      const r = Math.min(1, tmpColor.r * face.shade);
      const g = Math.min(1, tmpColor.g * face.shade);
      const b = Math.min(1, tmpColor.b * face.shade);

      for (const c of face.corners) {
        const vx = (v.x + c[0] - 0.5 - px) * s;
        const vy = (v.y + c[1] - py) * s;
        const vz = (v.z + c[2] - 0.5 - pz) * s;
        positions.push(vx, vy, vz);
        normals.push(face.dir[0], face.dir[1], face.dir[2]);
        colors.push(r, g, b);
        sliceCoords.push(c[1], face.kind);
      }

      indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx, baseIdx + 2, baseIdx + 3);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setAttribute('aSliceInfo', new THREE.Float32BufferAttribute(sliceCoords, 2));
  geom.setIndex(indices);
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Stylized Sprite-Stack ShaderMaterial:
 * - Preserves razor-sharp pixel colors while showing subtle horizontal sprite-stack slice steps
 * - Harmonizes dynamically with Kaze no Oka's sunlight, violet shadows, and atmospheric fog!
 */
export function createSpriteStackMaterial(u: SharedShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: u.uSunDir,
      uSunColor: u.uSunColor,
      uSkyHorizon: u.uSkyHorizon,
      uFogColor: u.uFogColor,
      uFogDensity: u.uFogDensity,
      uShadowTint: u.uShadowTint,
      uLowSunWarmth: u.uLowSunWarmth,
      uDebugMode: u.uDebugMode,
    },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute vec2 aSliceInfo;

      varying vec3 vColor;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vSliceInfo;

      void main() {
        vColor = color;
        vSliceInfo = aSliceInfo;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyHorizon;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec3 uShadowTint;
      uniform float uLowSunWarmth;
      uniform float uDebugMode;

      varying vec3 vColor;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec2 vSliceInfo;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 L = normalize(uSunDir);
        vec3 V = normalize(cameraPosition - vWorldPos);

        // Soft cel-wrapped lighting so pixel-art face & clothing stay bright and readable from 3rd-person POV
        float ndl = clamp(dot(N, L) * 0.45 + 0.55, 0.0, 1.0);
        float cel = floor(ndl * 3.0 + 0.35) / 3.0;
        float lightMix = mix(ndl, cel, 0.45);

        if (uDebugMode > 0.5) {
          if (uDebugMode < 1.5) {
            gl_FragColor = vec4(vec3(0.25) + vec3(0.70) * ndl, 1.0);
            return;
          }
          if (uDebugMode < 2.5) {
            gl_FragColor = vec4(mix(vec3(0.14, 0.22, 0.42), vec3(0.95, 0.90, 0.52), cel), 1.0);
            return;
          }
          gl_FragColor = vec4(N * 0.5 + 0.5, 1.0);
          return;
        }

        // Authentic horizontal sprite-stack slice accent on side faces (delicate micro-step without gaps!)
        float sliceStep = vSliceInfo.y > 0.5 && vSliceInfo.y < 1.5
          ? mix(0.95, 1.02, smoothstep(0.0, 0.28, vSliceInfo.x))
          : 1.0;

        vec3 shadowCol = mix(vColor * 0.84, vColor * mix(uShadowTint, vec3(0.94, 0.91, 0.99), 0.65), 0.35);
        vec3 litCol = vColor * mix(vec3(1.0), uSunColor, 0.20 + uLowSunWarmth * 0.22) * 1.14;
        vec3 col = mix(shadowCol, litCol, smoothstep(0.08, 0.82, lightMix)) * sliceStep;

        // Gentle sky-bounce ambient so pixel-art colors stay vibrant at Noon, Golden & Twilight
        vec3 ambient = mix(mix(uShadowTint, uSkyHorizon, 0.55), vec3(1.0), 0.84);
        col *= ambient;

        // Crisp subtle rim highlight separating her silhouette from meadow & village walls
        float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        col += mix(uSkyHorizon, uSunColor, 0.55) * rim * 0.14;

        // Subtle atmospheric distance fog
        float dist = length(vWorldPos - cameraPosition);
        float fogFactor = 1.0 - exp(-pow(dist * uFogDensity, 1.42));
        col = mix(col, uFogColor, clamp(fogFactor, 0.0, 0.85));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Instantiates the complete animated 3D Sprite-Stacked Flower Blouse Girl rig
 * with grounded contact shadow and natural walk/sprint/idle/wind animations!
 */
export function buildSpriteStackCharacter(
  uniforms: SharedShaderUniforms
): SpriteStackCharacterRig {
  const root = new THREE.Group();
  root.name = 'SpriteStackFlowerBlouseGirl';

  const bodyRoot = new THREE.Group();
  bodyRoot.name = 'CharacterBodyRoot';
  root.add(bodyRoot);

  const sharedMat = createSpriteStackMaterial(uniforms);
  const parts = buildFlowerBlouseGirlSlices();
  const partMeshes = new Map<CharacterPartId, THREE.Mesh>();
  const s = SPRITE_VOXEL_SIZE;

  for (const part of parts) {
    const geom = buildSpriteStackPartGeometry(part);
    const mesh = new THREE.Mesh(geom, sharedMat);
    mesh.name = `SpriteStack_${part.id}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const [px, py, pz] = part.pivotVoxel;
    mesh.position.set(px * s, py * s, pz * s);
    partMeshes.set(part.id, mesh);
    if (part.id !== 'hairTail') {
      bodyRoot.add(mesh);
    }
  }

  // Parent flowing hair tail to head so it turns seamlessly with head & sways gracefully!
  const headMesh = partMeshes.get('head');
  const hairTailMesh = partMeshes.get('hairTail');
  if (headMesh && hairTailMesh) {
    hairTailMesh.position.set(0, (25.5 - 23) * s, 3.8 * s);
    headMesh.add(hairTailMesh);
  }

  // Soft grounded violet-tinted contact shadow disc beneath her Mary Jane shoes
  const shadowGeom = new THREE.CircleGeometry(0.46, 24);
  shadowGeom.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uShadowTint: uniforms.uShadowTint,
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uShadowTint;
      varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float a = smoothstep(1.0, 0.15, d) * 0.42;
        if (a < 0.01) discard;
        gl_FragColor = vec4(uShadowTint * 0.42, a);
      }
    `,
  });
  const shadowDisc = new THREE.Mesh(shadowGeom, shadowMat);
  shadowDisc.position.y = 0.035;
  shadowDisc.renderOrder = 2;
  root.add(shadowDisc);

  const leftLeg = partMeshes.get('leftLeg');
  const rightLeg = partMeshes.get('rightLeg');
  const torso = partMeshes.get('torso');
  const leftArm = partMeshes.get('leftArm');
  const rightArm = partMeshes.get('rightArm');

  let walkCycle = 0;

  const update = (
    elapsed: number,
    dt: number,
    speed: number,
    windStrength: number,
    isSprinting = false
  ) => {
    const moveBlend = THREE.MathUtils.clamp(speed / 4.2, 0, 1);
    const freq = isSprinting ? 11.5 : 8.2;
    if (moveBlend > 0.04) {
      walkCycle += dt * freq * (0.55 + moveBlend * 0.65);
    }

    const stride = Math.sin(walkCycle) * moveBlend;
    const bounce = Math.abs(Math.cos(walkCycle)) * 0.055 * moveBlend;
    const breathe = Math.sin(elapsed * 2.3) * 0.012 * (1 - moveBlend * 0.6);

    bodyRoot.position.y = bounce + breathe;
    // Slight energetic forward lean when walking/sprinting
    bodyRoot.rotation.x = THREE.MathUtils.lerp(
      bodyRoot.rotation.x,
      -0.06 * moveBlend * (isSprinting ? 1.6 : 1.0),
      1 - Math.exp(-10 * dt)
    );
    // Subtle playful hip/skirt sway
    bodyRoot.rotation.z = Math.sin(walkCycle) * 0.038 * moveBlend;

    // Alternating leg & opposite arm swing
    const legSwing = (isSprinting ? 0.62 : 0.44) * stride;
    const armSwing = (isSprinting ? 0.56 : 0.36) * stride;
    if (leftLeg) leftLeg.rotation.x = legSwing;
    if (rightLeg) rightLeg.rotation.x = -legSwing;
    if (leftArm) {
      leftArm.rotation.x = -armSwing;
      leftArm.rotation.z = 0.07 + Math.sin(elapsed * 1.9) * 0.025;
    }
    if (rightArm) {
      rightArm.rotation.x = armSwing;
      rightArm.rotation.z = -0.07 - Math.sin(elapsed * 1.9) * 0.025;
    }

    if (torso) {
      torso.rotation.y = Math.sin(walkCycle) * 0.05 * moveBlend;
    }

    // Head subtle curiosity tilt + responsive hair sway in wind & sprint!
    if (headMesh) {
      headMesh.rotation.z = Math.sin(elapsed * 1.45) * 0.022 * (1 - moveBlend * 0.5);
      headMesh.rotation.x = Math.sin(walkCycle * 2.0) * 0.025 * moveBlend;
    }
    if (hairTailMesh) {
      const windPush = 0.05 + windStrength * 0.14 + moveBlend * (isSprinting ? 0.24 : 0.12);
      const flutter = Math.sin(elapsed * (3.2 + windStrength * 3.0) + walkCycle) * (0.04 + windStrength * 0.05);
      hairTailMesh.rotation.x = windPush + flutter;
      hairTailMesh.rotation.z = Math.cos(elapsed * 2.4) * (0.03 + windStrength * 0.04);
    }

    // Contact shadow subtly contracts slightly at top of step bounce
    const shScale = 1.0 - bounce * 1.6;
    shadowDisc.scale.set(shScale, 1, shScale);
  };

  const dispose = () => {
    for (const mesh of partMeshes.values()) {
      mesh.geometry.dispose();
    }
    sharedMat.dispose();
    shadowGeom.dispose();
    shadowMat.dispose();
  };

  return { group: root, update, dispose };
}

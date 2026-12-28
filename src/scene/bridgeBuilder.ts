import * as THREE from 'three';
import {
  createInkOutlineMaterial,
  createStylizedObjectMaterial,
  SharedShaderUniforms,
} from './stylizedShaders';
import { SavedBridgeRecord } from './villageStorage';
import { BridgeCollider } from './worldCollider';

export interface BuiltStoneBridge {
  group: THREE.Group;
  record: SavedBridgeRecord;
  collider: BridgeCollider;
}

/**
 * Dynamically builds a stylized two-endpoint arched Stone Bridge spanning any gap
 * from (startX, startY, startZ) to (endX, endY, endZ), matching the exact parabolic
 * deck and arch underside profile used by WorldCollider for over/under arch walking!
 */
export function buildStoneBridge(
  record: SavedBridgeRecord,
  startY: number,
  endY: number,
  u: SharedShaderUniforms,
  ghostTint?: 'valid' | 'invalid'
): BuiltStoneBridge {
  const group = new THREE.Group();
  group.name = `StoneBridge_${record.id}`;

  const dx = record.endX - record.startX;
  const dz = record.endZ - record.startZ;
  const span = Math.max(4.0, Math.hypot(dx, dz));
  const yaw = Math.atan2(dx, dz); // local +Z runs from start -> end

  const isGhost = ghostTint !== undefined;
  const ghostColor = ghostTint === 'valid' ? '#34d399' : '#fb7185';
  const ghostMat = isGhost
    ? new THREE.MeshBasicMaterial({
        color: ghostColor,
        transparent: true,
        opacity: 0.52,
        depthWrite: false,
      })
    : null;

  const stoneMat =
    ghostMat ??
    createStylizedObjectMaterial(u, {
      baseColor: '#d0cac0',
      shadowColor: '#766d9e',
      highlightColor: '#f2ece2',
      chipColor: '#c3b8a8',
      chipAmount: 0.35,
      surfaceType: 'stone',
    });

  const mossStoneMat =
    ghostMat ??
    createStylizedObjectMaterial(u, {
      baseColor: '#9db598',
      shadowColor: '#5f628f',
      highlightColor: '#cfe0b4',
      mossTop: true,
      surfaceType: 'stone',
    });

  const deckTimberMat =
    ghostMat ??
    createStylizedObjectMaterial(u, {
      baseColor: '#8b5e3c',
      shadowColor: '#482e4d',
      highlightColor: '#b58458',
      surfaceType: 'timber',
    });

  const lanternGlowMat =
    ghostMat ??
    createStylizedObjectMaterial(u, {
      baseColor: '#ffd784',
      shadowColor: '#b86c36',
      highlightColor: '#fff6cc',
      emissiveWarm: true,
    });

  const inkMat = isGhost ? null : createInkOutlineMaterial(u, 0.045);

  const deckWidth = record.deckWidth;
  const archH = record.archHeight;
  const segments = Math.max(8, Math.min(20, Math.round(span * 1.25)));
  const segLen = span / segments;

  const sampleDeckY = (s: number): number => {
    const base = startY + (endY - startY) * s;
    return base + Math.sin(s * Math.PI) * archH;
  };

  // Root positioned at start bank (x, 0, z) rotated along span (+Z)
  group.position.set(record.startX, 0, record.startZ);
  group.rotation.y = yaw;

  // 1. Solid anchored stone abutments at start (z=0) and end (z=span) extending below ground
  const abutmentDepth = Math.min(2.2, span * 0.16);
  const abutmentH = 4.6;
  const startPier = new THREE.Mesh(
    new THREE.BoxGeometry(deckWidth + 0.55, abutmentH, abutmentDepth),
    stoneMat
  );
  startPier.position.set(0, startY - abutmentH * 0.5 + 0.25, abutmentDepth * 0.42);
  startPier.castShadow = !isGhost;
  group.add(startPier);

  const endPier = new THREE.Mesh(
    new THREE.BoxGeometry(deckWidth + 0.55, abutmentH, abutmentDepth),
    stoneMat
  );
  endPier.position.set(0, endY - abutmentH * 0.5 + 0.25, span - abutmentDepth * 0.42);
  endPier.castShadow = !isGhost;
  group.add(endPier);

  // 2. Curved segmented masonry arch vault + walkable deck planks + side stone parapets
  for (let i = 0; i < segments; i++) {
    const s0 = i / segments;
    const s1 = (i + 1) / segments;
    const sMid = (s0 + s1) * 0.5;
    const y0 = sampleDeckY(s0);
    const y1 = sampleDeckY(s1);
    const yMid = (y0 + y1) * 0.5;
    const tilt = Math.atan2(y1 - y0, segLen);
    const trueLen = Math.hypot(segLen, y1 - y0) + 0.08;
    const archThick = 0.48 + (1 - Math.sin(sMid * Math.PI)) * 0.36;

    const segGroup = new THREE.Group();
    segGroup.position.set(0, yMid, sMid * span);
    segGroup.rotation.x = -tilt;

    // Arch stone masonry body underneath deck
    const archBlock = new THREE.Mesh(
      new THREE.BoxGeometry(deckWidth + 0.18, archThick, trueLen),
      i % 3 === 0 ? mossStoneMat : stoneMat
    );
    archBlock.position.y = -archThick * 0.5;
    archBlock.castShadow = !isGhost;
    segGroup.add(archBlock);
    if (inkMat) {
      const ink = new THREE.Mesh(archBlock.geometry, inkMat);
      ink.position.copy(archBlock.position);
      segGroup.add(ink);
    }

    // Walkable weathered oak/cobble deck strip
    const deckStrip = new THREE.Mesh(
      new THREE.BoxGeometry(deckWidth - 0.32, 0.1, trueLen * 0.98),
      deckTimberMat
    );
    deckStrip.position.y = 0.04;
    segGroup.add(deckStrip);

    // Left & right low stone parapet walls
    for (const side of [-1, 1]) {
      const parapet = new THREE.Mesh(
        new THREE.BoxGeometry(0.28, 0.72, trueLen * 1.02),
        stoneMat
      );
      parapet.position.set(side * (deckWidth * 0.5 - 0.04), 0.36, 0);
      parapet.castShadow = !isGhost;
      segGroup.add(parapet);

      // Capstone trim
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(0.36, 0.12, trueLen * 1.04),
        i % 2 === 0 ? mossStoneMat : stoneMat
      );
      cap.position.set(side * (deckWidth * 0.5 - 0.04), 0.75, 0);
      segGroup.add(cap);
    }

    group.add(segGroup);
  }

  // 3. Corner stone bollards with warm emissive lanterns at both bridge entrances (zero PointLights!)
  const cornerParams: Array<[number, number, number]> = [
    [-deckWidth * 0.5, startY, 0.25],
    [deckWidth * 0.5, startY, 0.25],
    [-deckWidth * 0.5, endY, span - 0.25],
    [deckWidth * 0.5, endY, span - 0.25],
  ];
  for (const [cx, cy, cz] of cornerParams) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.25, 0.42), stoneMat);
    post.position.set(cx, cy + 0.62, cz);
    const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.3, 0.24), lanternGlowMat);
    lantern.position.set(cx, cy + 1.38, cz);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.18, 4), stoneMat);
    cap.position.set(cx, cy + 1.6, cz);
    cap.rotation.y = Math.PI * 0.25;
    group.add(post, lantern, cap);
  }

  const collider: BridgeCollider = {
    id: record.id,
    startX: record.startX,
    startZ: record.startZ,
    endX: record.endX,
    endZ: record.endZ,
    startY,
    endY,
    archHeight: archH,
    deckWidth,
  };

  return { group, record, collider };
}

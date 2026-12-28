import * as THREE from 'three';
import {
  cliffFactorAt,
  groundHeightAt,
  groundNormalAt,
  LANDMARKS,
  mulberry32,
  pathFactorAt,
  TERRAIN_SIZE,
  WATER_LEVEL,
  waterDepthAt,
} from './terrainMath';
import {
  createFoliageMaterial,
  createGrassMaterial,
  createInkOutlineMaterial,
  createLeafCardMaterial,
  createStylizedObjectMaterial,
  createTerrainMaterial,
  createWaterMaterial,
  createWildflowerMaterial,
  SharedShaderUniforms,
} from './stylizedShaders';
import { DirtyRect, TerrainDeformer } from './terrainDeform';
import { PondWaterSystem } from './pondWaterSystem';
import { WaterFlowSimulation, WaterObstacleCircle } from './waterSimulation';
import { DRY_WATER_LEVEL } from './villageStorage';

export const MEADOW_BOULDERS: ReadonlyArray<[number, number, number, number]> = [
  [-4.6, 17.5, 1.35, 0.4],
  [-2.5, 15.8, 0.75, 1.2],
  [4.4, 18.8, 1.25, 2.1],
  [2.6, 13.5, 0.82, 0.8],
  [-6.6, 7.6, 1.45, 1.8],
  [-7.8, -1.8, 1.15, 0.5],
  [-16.8, 1.5, 1.55, 2.6],
  [7.2, -5.2, 1.35, 1.1],
  [13.4, -4.5, 1.65, 0.2],
  [15.8, -12.5, 1.9, 2.9],
  [-1.4, -12.4, 1.1, 1.7],
];

export function getStaticWaterObstacleCircles(): WaterObstacleCircle[] {
  const circles: WaterObstacleCircle[] = [
    { x: LANDMARKS.heroOak.x, z: LANDMARKS.heroOak.z, radius: 1.5 },
  ];
  for (const [rx, rz, rs] of MEADOW_BOULDERS) {
    circles.push({ x: rx, z: rz, radius: rs * 1.05 });
  }
  return circles;
}

/**
 * Builds the continuous rolling meadow, winding dirt path, eastern cliff face,
 * and coastal seabed terrain mesh with:
 * - Dirty-rect partial vertex & central-difference normal updates (60 FPS on iGPU)
 * - Bilinear 256x256 RGBA DataTexture for crisp footpaths, dug soil, and painted grass
 */
export function buildTerrainMesh(
  u: SharedShaderUniforms,
  deformer: TerrainDeformer
): {
  mesh: THREE.Mesh;
  paintTexture: THREE.DataTexture;
  syncDeform: (deformer: TerrainDeformer, dirtyRect?: DirtyRect | null, paintChanged?: boolean) => void;
} {
  const segments = deformer.segments;
  const stride = segments + 1;
  const geom = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, segments, segments);
  geom.rotateX(-Math.PI / 2);

  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const count = posAttr.count;
  const baseY = new Float32Array(count);
  const pathArr = new Float32Array(count);
  const cliffArr = new Float32Array(count);
  const depthArr = new Float32Array(count);
  const digArr = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const y = groundHeightAt(x, z);
    baseY[i] = y;
    posAttr.setY(i, y);

    pathArr[i] = pathFactorAt(x, z);
    cliffArr[i] = cliffFactorAt(x, z);
    depthArr[i] = WATER_LEVEL - y;
    digArr[i] = 0;
  }

  geom.setAttribute('aPath', new THREE.BufferAttribute(pathArr, 1));
  geom.setAttribute('aCliff', new THREE.BufferAttribute(cliffArr, 1));
  const depthAttr = new THREE.BufferAttribute(depthArr, 1);
  const digAttr = new THREE.BufferAttribute(digArr, 1);
  geom.setAttribute('aWaterDepth', depthAttr);
  geom.setAttribute('aDigMask', digAttr);
  geom.computeVertexNormals();

  const normAttr = geom.attributes.normal as THREE.BufferAttribute;

  const paintTexture = new THREE.DataTexture(
    deformer.paintData,
    deformer.paintSize,
    deformer.paintSize,
    THREE.RGBAFormat
  );
  paintTexture.flipY = false;
  paintTexture.magFilter = THREE.LinearFilter;
  paintTexture.minFilter = THREE.LinearFilter;
  paintTexture.wrapS = THREE.ClampToEdgeWrapping;
  paintTexture.wrapT = THREE.ClampToEdgeWrapping;
  paintTexture.needsUpdate = true;

  const mat = createTerrainMaterial(u, paintTexture, TERRAIN_SIZE);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.receiveShadow = true;
  mesh.name = 'StylizedTerrain';

  const step = TERRAIN_SIZE / segments;

  const syncDeform = (
    def: TerrainDeformer,
    dirtyRect?: DirtyRect | null,
    paintChanged = true
  ) => {
    const isPartial = Boolean(dirtyRect);
    const minIx = dirtyRect ? Math.max(0, dirtyRect.minIx - 1) : 0;
    const maxIx = dirtyRect ? Math.min(segments, dirtyRect.maxIx + 1) : segments;
    const minIz = dirtyRect ? Math.max(0, dirtyRect.minIz - 1) : 0;
    const maxIz = dirtyRect ? Math.min(segments, dirtyRect.maxIz + 1) : segments;

    // 1. Update only affected vertex heights inside dirty rect
    for (let iz = minIz; iz <= maxIz; iz++) {
      for (let ix = minIx; ix <= maxIx; ix++) {
        const idx = iz * stride + ix;
        const delta = def.deltas[idx];
        const y = baseY[idx] + delta;
        posAttr.setY(idx, y);
        depthArr[idx] = WATER_LEVEL - y;
        digArr[idx] = def.digMask[idx];
      }
    }

    posAttr.needsUpdate = true;
    depthAttr.needsUpdate = true;
    digAttr.needsUpdate = true;

    // 2. Fast local central-difference normal update inside dirty patch (or full recompute on load/reset)
    if (isPartial) {
      const nMinIx = Math.max(0, minIx - 1);
      const nMaxIx = Math.min(segments, maxIx + 1);
      const nMinIz = Math.max(0, minIz - 1);
      const nMaxIz = Math.min(segments, maxIz + 1);
      const twoStep = step * 2;
      for (let iz = nMinIz; iz <= nMaxIz; iz++) {
        const izPrev = Math.max(0, iz - 1);
        const izNext = Math.min(segments, iz + 1);
        for (let ix = nMinIx; ix <= nMaxIx; ix++) {
          const ixPrev = Math.max(0, ix - 1);
          const ixNext = Math.min(segments, ix + 1);
          const hL = posAttr.getY(iz * stride + ixPrev);
          const hR = posAttr.getY(iz * stride + ixNext);
          const hD = posAttr.getY(izPrev * stride + ix);
          const hU = posAttr.getY(izNext * stride + ix);
          const nx = hL - hR;
          const ny = twoStep;
          const nz = hD - hU;
          const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);
          normAttr.setXYZ(iz * stride + ix, nx * invLen, ny * invLen, nz * invLen);
        }
      }
      normAttr.needsUpdate = true;
    } else {
      geom.computeVertexNormals();
      geom.computeBoundingSphere();
    }

    if (paintChanged) {
      paintTexture.needsUpdate = true;
    }
  };

  return { mesh, paintTexture, syncDeform };
}

/**
 * Builds a single batched stylized turquoise water mesh representing all
 * enclosed dug ponds & level canals from PondWaterSystem (with shoreline foam!).
 */
export function buildPondWaterMesh(u: SharedShaderUniforms): {
  mesh: THREE.Mesh;
  syncPonds: (waterSystem: PondWaterSystem, deformer: TerrainDeformer) => void;
} {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  geom.setAttribute('aDepth', new THREE.Float32BufferAttribute([], 1));

  const mat = createWaterMaterial(u);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = 'FilledPondWaterMesh';
  mesh.frustumCulled = false;

  const syncPonds = (waterSystem: PondWaterSystem, deformer: TerrainDeformer) => {
    const stride = waterSystem.segments + 1;
    const step = waterSystem.step;
    const half = waterSystem.halfSize;

    const positions: number[] = [];
    const depths: number[] = [];
    const visitedQuad = new Set<number>();

    for (const basin of waterSystem.basins) {
      const sy = basin.surfaceY;
      const cellSet = new Set<number>(basin.cells);
      const expanded = new Set<number>();
      for (const idx of basin.cells) {
        const ix = idx % stride;
        const iz = (idx - ix) / stride;
        for (let dz = -1; dz <= 0; dz++) {
          for (let dx = -1; dx <= 0; dx++) {
            const qx = ix + dx;
            const qz = iz + dz;
            if (qx >= 0 && qx < waterSystem.segments && qz >= 0 && qz < waterSystem.segments) {
              expanded.add(qz * stride + qx);
            }
          }
        }
      }

      for (const qIdx of expanded) {
        if (visitedQuad.has(qIdx)) continue;
        visitedQuad.add(qIdx);

        const qx = qIdx % stride;
        const qz = (qIdx - qx) / stride;
        const x0 = -half + qx * step;
        const x1 = x0 + step;
        const z0 = -half + qz * step;
        const z1 = z0 + step;

        const corners: Array<[number, number, number]> = [
          [x0, sy, z0],
          [x1, sy, z0],
          [x1, sy, z1],
          [x0, sy, z1],
        ];
        const cornerDepth = corners.map(([cx, , cz]) => {
          const rawDepth = sy - deformer.heightAt(cx, cz);
          return rawDepth > 0 ? rawDepth * 1.45 + 0.32 : rawDepth;
        });

        if (
          !cellSet.has(qz * stride + qx) &&
          !cellSet.has(qz * stride + (qx + 1)) &&
          !cellSet.has((qz + 1) * stride + qx) &&
          !cellSet.has((qz + 1) * stride + (qx + 1))
        ) {
          continue;
        }

        positions.push(
          corners[0][0], corners[0][1], corners[0][2],
          corners[3][0], corners[3][1], corners[3][2],
          corners[2][0], corners[2][1], corners[2][2],
          corners[0][0], corners[0][1], corners[0][2],
          corners[2][0], corners[2][1], corners[2][2],
          corners[1][0], corners[1][1], corners[1][2]
        );
        depths.push(
          cornerDepth[0], cornerDepth[3], cornerDepth[2],
          cornerDepth[0], cornerDepth[2], cornerDepth[1]
        );
      }
    }

    mesh.geometry.dispose();
    const nextGeom = new THREE.BufferGeometry();
    nextGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    nextGeom.setAttribute('aDepth', new THREE.Float32BufferAttribute(depths, 1));
    nextGeom.computeVertexNormals();
    mesh.geometry = nextGeom;
    mesh.visible = positions.length > 0;
  };

  return { mesh, syncPonds };
}

/**
 * Builds the live flowing shallow-water mesh + 64x64 RGBA underwater caustics DataTexture
 * + bubbling spring markers synced directly from WaterFlowSimulation.
 */
export function buildFlowingWaterMesh(
  u: SharedShaderUniforms,
  waterSim: WaterFlowSimulation
): {
  group: THREE.Group;
  waterMapTexture: THREE.DataTexture;
  syncFlowWater: (
    waterSim: WaterFlowSimulation,
    pondSystem: PondWaterSystem,
    deformer: TerrainDeformer
  ) => void;
  updateSpringMarkers: (elapsed: number) => void;
} {
  const group = new THREE.Group();
  group.name = 'FlowingWaterSimulationLayer';

  const n = waterSim.gridSize;
  const span = waterSim.worldSize - waterSim.cellSize;
  const geom = new THREE.PlaneGeometry(span, span, n - 1, n - 1);
  geom.rotateX(-Math.PI / 2);

  const count = n * n;
  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  const depthArr = new Float32Array(count);
  const flowVelArr = new Float32Array(count * 2);
  const flowFoamArr = new Float32Array(count);

  for (let iz = 0; iz < n; iz++) {
    const wz = waterSim.cellCenterZ(iz);
    for (let ix = 0; ix < n; ix++) {
      const wx = waterSim.cellCenterX(ix);
      const idx = iz * n + ix;
      posAttr.setXYZ(idx, wx, -12, wz);
    }
  }

  const depthAttr = new THREE.BufferAttribute(depthArr, 1);
  const flowVelAttr = new THREE.BufferAttribute(flowVelArr, 2);
  const flowFoamAttr = new THREE.BufferAttribute(flowFoamArr, 1);
  depthAttr.setUsage(THREE.DynamicDrawUsage);
  flowVelAttr.setUsage(THREE.DynamicDrawUsage);
  flowFoamAttr.setUsage(THREE.DynamicDrawUsage);
  posAttr.setUsage(THREE.DynamicDrawUsage);

  geom.setAttribute('aDepth', depthAttr);
  geom.setAttribute('aFlowVel', flowVelAttr);
  geom.setAttribute('aFlowFoam', flowFoamAttr);

  const mat = createWaterMaterial(u, { flowing: true });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = 'FlowingRiverWaterMesh';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.visible = false;
  group.add(mesh);

  // 64x64 RGBA DataTexture feeding live underwater caustics on submerged terrain!
  const waterMapData = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    waterMapData[i * 4 + 3] = 255;
  }
  const waterMapTexture = new THREE.DataTexture(waterMapData, n, n, THREE.RGBAFormat);
  waterMapTexture.flipY = false;
  waterMapTexture.magFilter = THREE.LinearFilter;
  waterMapTexture.minFilter = THREE.LinearFilter;
  waterMapTexture.wrapS = THREE.ClampToEdgeWrapping;
  waterMapTexture.wrapT = THREE.ClampToEdgeWrapping;
  waterMapTexture.needsUpdate = true;
  u.uWaterMap.value = waterMapTexture;
  u.uWaterSimSize.value = waterSim.worldSize;

  // Bubbling turquoise ring markers for active mountain water springs
  const springGroup = new THREE.Group();
  springGroup.name = 'WaterSpringMarkers';
  group.add(springGroup);
  const ringGeom = new THREE.RingGeometry(0.45, 0.72, 24);
  ringGeom.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#9cf6ff',
    transparent: true,
    opacity: 0.75,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  let lastSpringKey = '';

  const syncFlowWater = (
    sim: WaterFlowSimulation,
    pondSystem: PondWaterSystem,
    deformer: TerrainDeformer
  ) => {
    sim.syncTerrainHeights(deformer);
    let anyFlowVisible = false;

    for (let iz = 0; iz < n; iz++) {
      const wz = sim.cellCenterZ(iz);
      const row = iz * n;
      for (let ix = 0; ix < n; ix++) {
        const idx = row + ix;
        const wx = sim.cellCenterX(ix);
        const h = sim.terrainH[idx];
        const d = sim.obstacleMask[idx] === 1 ? 0 : sim.depth[idx];

        if (d > 0.008) {
          anyFlowVisible = true;
          posAttr.setY(idx, h + d + 0.038);
          depthArr[idx] = d;
          flowVelArr[idx * 2 + 0] = sim.velX[idx];
          flowVelArr[idx * 2 + 1] = sim.velZ[idx];
          flowFoamArr[idx] = sim.foam[idx];
        } else {
          // Tuck dry & solid-obstacle vertices cleanly beneath terrain so streams never clip walls or float
          posAttr.setY(idx, sim.obstacleMask[idx] === 1 ? h - 0.16 : h - 0.04);
          depthArr[idx] = 0;
          flowVelArr[idx * 2 + 0] = 0;
          flowVelArr[idx * 2 + 1] = 0;
          flowFoamArr[idx] = 0;
        }

        // Combine simulated depth + enclosed pond depth into underwater caustics & wet-grass map
        const pondSurf = pondSystem.samplePondSurfaceAt(wx, wz);
        const pondDepth = pondSurf > DRY_WATER_LEVEL + 1 ? Math.max(0, pondSurf - h) : 0;
        const combinedDepth = Math.max(d, pondDepth);
        const p4 = idx * 4;
        waterMapData[p4 + 0] = Math.min(255, Math.round((combinedDepth / 2.6) * 255));
        waterMapData[p4 + 1] = Math.min(255, Math.round(sim.foam[idx] * 255));
        const spd = Math.hypot(sim.velX[idx], sim.velZ[idx]);
        waterMapData[p4 + 2] = Math.min(255, Math.round(Math.min(1, spd / 4.0) * 255));
        waterMapData[p4 + 3] = 255;
      }
    }

    mesh.visible = anyFlowVisible;
    if (anyFlowVisible) {
      posAttr.needsUpdate = true;
      depthAttr.needsUpdate = true;
      flowVelAttr.needsUpdate = true;
      flowFoamAttr.needsUpdate = true;
    }
    waterMapTexture.needsUpdate = true;

    // Refresh spring ripple markers when spring list changes
    const nextSpringKey = sim.springs.map((s) => `${s.id}:${s.x.toFixed(1)},${s.z.toFixed(1)}`).join('|');
    if (nextSpringKey !== lastSpringKey) {
      lastSpringKey = nextSpringKey;
      while (springGroup.children.length > 0) {
        springGroup.remove(springGroup.children[0]);
      }
      for (const sp of sim.springs) {
        const sy = deformer.heightAt(sp.x, sp.z) + 0.16;
        const m = new THREE.Mesh(ringGeom, ringMat);
        m.position.set(sp.x, sy, sp.z);
        m.userData.baseY = sy;
        springGroup.add(m);
      }
    }
  };

  const updateSpringMarkers = (elapsed: number) => {
    for (let i = 0; i < springGroup.children.length; i++) {
      const m = springGroup.children[i];
      const pulse = 0.85 + 0.35 * ((elapsed * 1.15 + i * 0.37) % 1);
      m.scale.set(pulse, 1, pulse);
    }
  };

  return { group, waterMapTexture, syncFlowWater, updateSpringMarkers };
}

/**
 * Builds the iconic Red Plaster Clock-Tower Gatehouse (inspired directly by Image 8)
 * as a 16-part composite THREE.Group grounded at bottom-center on its terraced knoll.
 */
export function buildClockhouse(u: SharedShaderUniforms): {
  group: THREE.Group;
  updateClock: (elapsed: number) => void;
} {
  const group = new THREE.Group();
  group.name = 'RedPlasterClockhouse';

  const plasterMat = createStylizedObjectMaterial(u, {
    baseColor: '#e27462',
    shadowColor: '#9c4347',
    highlightColor: '#f5a184',
    chipColor: '#f0e7db',
    chipAmount: 0.62,
    surfaceType: 'plaster',
  });

  const stoneMat = createStylizedObjectMaterial(u, {
    baseColor: '#98a1ab',
    shadowColor: '#4c576e',
    highlightColor: '#c8cfd6',
    surfaceType: 'stone',
    mossTop: true,
  });

  const slateRoofMat = createStylizedObjectMaterial(u, {
    baseColor: '#364d68',
    shadowColor: '#1b283f',
    highlightColor: '#567594',
    surfaceType: 'shingle',
  });

  const timberMat = createStylizedObjectMaterial(u, {
    baseColor: '#8d5b3e',
    shadowColor: '#4a2b24',
    highlightColor: '#ba8156',
    surfaceType: 'timber',
  });

  const brassMat = createStylizedObjectMaterial(u, {
    baseColor: '#e2bd64',
    shadowColor: '#7c5d29',
    highlightColor: '#fff0ad',
    roughness: 0.34,
    surfaceType: 'metal',
  });

  const dialMat = createStylizedObjectMaterial(u, {
    baseColor: '#efe6cf',
    shadowColor: '#9f9482',
    highlightColor: '#fffdf5',
  });

  const darkRecessMat = createStylizedObjectMaterial(u, {
    baseColor: '#1a1d28',
    shadowColor: '#0e1018',
    highlightColor: '#2a3040',
  });

  const warmWindowMat = createStylizedObjectMaterial(u, {
    baseColor: '#f0b67d',
    shadowColor: '#80453c',
    highlightColor: '#ffe3a8',
    emissiveWarm: true,
  });

  const inkOutlineMat = createInkOutlineMaterial(u, 0.068);

  // 1. Deep stone foundation plinth (extends -1.4m below base so edges never float on hillside slopes!)
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(6.5, 2.2, 5.8), stoneMat);
  plinth.position.y = -0.4;
  plinth.castShadow = true;
  group.add(plinth);

  // 2. Main coral-red chipped-plaster tower body + crisp anime ink outline
  const mainBodyGeom = new THREE.BoxGeometry(5.9, 6.6, 5.2);
  const mainBody = new THREE.Mesh(mainBodyGeom, plasterMat);
  mainBody.position.y = 3.95;
  mainBody.castShadow = true;
  const mainBodyInk = new THREE.Mesh(mainBodyGeom, inkOutlineMat);
  mainBodyInk.position.copy(mainBody.position);
  group.add(mainBody, mainBodyInk);

  // 3. Arched entrance doorway recess & stone threshold
  const archShape = new THREE.Shape();
  archShape.moveTo(-0.75, 0);
  archShape.lineTo(-0.75, 1.55);
  archShape.absarc(0, 1.55, 0.75, Math.PI, 0, true);
  archShape.lineTo(0.75, 0);
  archShape.closePath();

  const doorVoidGeom = new THREE.ExtrudeGeometry(archShape, {
    depth: 0.35,
    bevelEnabled: false,
  });
  const doorVoid = new THREE.Mesh(doorVoidGeom, darkRecessMat);
  doorVoid.position.set(0, 0.65, 2.38);
  group.add(doorVoid);

  const doorStep = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.24, 0.7), stoneMat);
  doorStep.position.set(0, 0.72, 2.8);
  group.add(doorStep);

  // 4. Recessed circular porthole windows on front & sides (Image 8 signature detail)
  const portholeOuterGeom = new THREE.CylinderGeometry(0.28, 0.28, 0.24, 14);
  portholeOuterGeom.rotateX(Math.PI / 2);
  const portholeInnerGeom = new THREE.CylinderGeometry(0.21, 0.21, 0.28, 12);
  portholeInnerGeom.rotateX(Math.PI / 2);

  const frontPortholes: Array<[number, number]> = [
    [-1.75, 2.45],
    [1.75, 2.45],
  ];
  for (const [px, py] of frontPortholes) {
    const rim = new THREE.Mesh(portholeOuterGeom, stoneMat);
    rim.position.set(px, py, 2.58);
    const hole = new THREE.Mesh(portholeInnerGeom, darkRecessMat);
    hole.position.set(px, py, 2.61);
    group.add(rim, hole);
  }

  for (let i = -1; i <= 1; i++) {
    const sideRim = new THREE.Mesh(portholeOuterGeom, stoneMat);
    sideRim.rotation.y = Math.PI / 2;
    sideRim.position.set(2.96, 2.45, i * 1.25);
    const sideHole = new THREE.Mesh(portholeInnerGeom, darkRecessMat);
    sideHole.rotation.y = Math.PI / 2;
    sideHole.position.set(2.99, 2.45, i * 1.25);
    group.add(sideRim, sideHole);
  }

  // 5. Timber signboard plaque above doorway (clean non-coplanar offset to prevent z-fighting)
  const plaque = new THREE.Mesh(new THREE.BoxGeometry(1.45, 1.05, 0.28), timberMat);
  plaque.position.set(0, 3.85, 2.68);
  plaque.castShadow = true;
  group.add(plaque);

  const plaqueTrim = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.78, 0.14), brassMat);
  plaqueTrim.position.set(0, 3.85, 2.79);
  group.add(plaqueTrim);

  // 6. Upper arched glowing windows flanking the front clock
  const winShape = new THREE.Shape();
  winShape.moveTo(-0.36, 0);
  winShape.lineTo(-0.36, 0.78);
  winShape.absarc(0, 0.78, 0.36, Math.PI, 0, true);
  winShape.lineTo(0.36, 0);
  winShape.closePath();
  const winGeom = new THREE.ExtrudeGeometry(winShape, { depth: 0.22, bevelEnabled: false });

  for (const sx of [-1.85, 1.85]) {
    const winFrame = new THREE.Mesh(winGeom, timberMat);
    winFrame.position.set(sx, 5.15, 2.52);
    winFrame.scale.set(1.18, 1.12, 1.0);
    const winPane = new THREE.Mesh(winGeom, warmWindowMat);
    winPane.position.set(sx, 5.22, 2.6);
    group.add(winFrame, winPane);
  }

  // 7. Protruding Ornate Round Front Clock with Animated Hands
  const clockCorbel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.42, 0.65), timberMat);
  clockCorbel.position.set(0, 4.92, 2.85);
  group.add(clockCorbel);

  const clockCasing = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.98, 0.38, 22), brassMat);
  clockCasing.rotation.x = Math.PI / 2;
  clockCasing.position.set(0, 5.85, 2.78);
  group.add(clockCasing);

  const clockFace = new THREE.Mesh(new THREE.CylinderGeometry(0.82, 0.82, 0.42, 22), dialMat);
  clockFace.rotation.x = Math.PI / 2;
  clockFace.position.set(0, 5.85, 2.8);
  group.add(clockFace);

  const clockHub = new THREE.Group();
  clockHub.position.set(0, 5.85, 3.04);
  const hourHand = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.46, 0.06), darkRecessMat);
  hourHand.position.y = 0.18;
  const hourPivot = new THREE.Group();
  hourPivot.add(hourHand);

  const minuteHand = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.64, 0.06), darkRecessMat);
  minuteHand.position.y = 0.26;
  const minutePivot = new THREE.Group();
  minutePivot.add(minuteHand);

  const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.1, 10), brassMat);
  pin.rotation.x = Math.PI / 2;
  clockHub.add(hourPivot, minutePivot, pin);
  group.add(clockHub);

  // 8. Cantilevered wooden side balcony (right facade, matching Image 8)
  const balconyDeck = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.26, 2.2), timberMat);
  balconyDeck.position.set(3.38, 4.45, 0.25);
  const balconyScreen = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.35, 1.95), warmWindowMat);
  balconyScreen.position.set(3.26, 5.2, 0.25);
  const balconyRoof = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.18, 2.4), slateRoofMat);
  balconyRoof.position.set(3.42, 5.95, 0.25);
  balconyRoof.rotation.z = -0.22;
  group.add(balconyDeck, balconyScreen, balconyRoof);

  // 9. Pitched Dark Slate Gable Roof + Gables + Overhanging Eaves
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-3.05, 0);
  gableShape.lineTo(0, 2.35);
  gableShape.lineTo(3.05, 0);
  gableShape.closePath();
  const gableGeom = new THREE.ExtrudeGeometry(gableShape, { depth: 5.2, bevelEnabled: false });
  const gableWall = new THREE.Mesh(gableGeom, plasterMat);
  gableWall.position.set(0, 7.22, -2.6);
  group.add(gableWall);

  // Two angled overhanging slate roof slopes
  const slopeGeom = new THREE.BoxGeometry(4.35, 0.28, 6.2);
  const roofLeft = new THREE.Mesh(slopeGeom, slateRoofMat);
  roofLeft.position.set(-1.72, 8.42, 0);
  roofLeft.rotation.z = 0.65;
  roofLeft.castShadow = true;

  const roofRight = new THREE.Mesh(slopeGeom, slateRoofMat);
  roofRight.position.set(1.72, 8.42, 0);
  roofRight.rotation.z = -0.65;
  roofRight.castShadow = true;

  const ridgeBeam = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.42, 6.45), slateRoofMat);
  ridgeBeam.position.set(0, 9.72, 0);
  group.add(roofLeft, roofRight, ridgeBeam);

  // 10. Crowned Belfry Clock Turret, Railing & Spire (Image 8 crown)
  const turretBase = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.42, 2.3), timberMat);
  turretBase.position.set(0, 9.85, 0.15);
  const turretShaft = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.9, 1.35), slateRoofMat);
  turretShaft.position.set(0, 10.9, 0.15);
  const turretBox = new THREE.Mesh(new THREE.BoxGeometry(1.72, 1.35, 1.72), timberMat);
  turretBox.position.set(0, 12.35, 0.15);

  // Four mini clock faces on turret
  const miniDialGeom = new THREE.CylinderGeometry(0.48, 0.48, 0.14, 16);
  const dialOffsets: Array<[number, number, number, number, number]> = [
    [0, 12.35, 1.02, Math.PI / 2, 0],
    [0, 12.35, -0.72, Math.PI / 2, 0],
    [0.87, 12.35, 0.15, 0, Math.PI / 2],
    [-0.87, 12.35, 0.15, 0, Math.PI / 2],
  ];
  for (const [dx, dy, dz, rx, rz] of dialOffsets) {
    const md = new THREE.Mesh(miniDialGeom, dialMat);
    md.position.set(dx, dy, dz);
    if (rx) md.rotation.x = rx;
    if (rz) md.rotation.z = rz;
    group.add(md);
  }

  // Turret pyramid roof + brass finial lightning-rod spire + ink silhouettes
  const turretRoofGeom = new THREE.ConeGeometry(1.48, 1.35, 4);
  const turretRoof = new THREE.Mesh(turretRoofGeom, slateRoofMat);
  turretRoof.rotation.y = Math.PI / 4;
  turretRoof.position.set(0, 13.68, 0.15);
  const turretRoofInk = new THREE.Mesh(turretRoofGeom, inkOutlineMat);
  turretRoofInk.rotation.copy(turretRoof.rotation);
  turretRoofInk.position.copy(turretRoof.position);

  const spire = new THREE.Mesh(new THREE.ConeGeometry(0.18, 1.2, 8), brassMat);
  spire.position.set(0, 14.78, 0.15);
  const spireOrb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), brassMat);
  spireOrb.position.set(0, 14.32, 0.15);

  group.add(turretBase, turretShaft, turretBox, turretRoof, turretRoofInk, spire, spireOrb);

  // Position flush on terrain knoll
  const groundY = groundHeightAt(LANDMARKS.clockhouse.x, LANDMARKS.clockhouse.z);
  group.position.set(LANDMARKS.clockhouse.x, groundY - 0.15, LANDMARKS.clockhouse.z);
  group.rotation.y = LANDMARKS.clockhouse.rotationY;

  const updateClock = (elapsed: number) => {
    minutePivot.rotation.z = -elapsed * 0.22 - 0.6;
    hourPivot.rotation.z = -elapsed * 0.025 - 2.1;
  };

  return { group, updateClock };
}

/**
 * Helper to create a curved tapered branch mesh using TubeGeometry along a CatmullRomCurve3.
 */
function createBranchGeometry(
  points: THREE.Vector3[],
  radiusStart: number,
  radiusEnd: number,
  tubularSegments = 10,
  radialSegments = 7
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const geom = new THREE.TubeGeometry(curve, tubularSegments, 1.0, radialSegments, false);
  const pos = geom.attributes.position;

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    const center = curve.getPointAt(t);
    const radius = radiusStart * (1 - t) + radiusEnd * t;
    for (let j = 0; j <= radialSegments; j++) {
      const idx = i * (radialSegments + 1) + j;
      const vx = pos.getX(idx) - center.x;
      const vy = pos.getY(idx) - center.y;
      const vz = pos.getZ(idx) - center.z;
      pos.setXYZ(idx, center.x + vx * radius, center.y + vy * radius, center.z + vz * radius);
    }
  }
  geom.computeVertexNormals();
  return geom;
}

/**
 * Builds the Hero Ancient Hilltop Oak (Images 1 & 2), secondary grove trees,
 * slender cypress trees, and lush hillside bushes using composite trunks + InstancedMesh canopies.
 */
export function buildTreesAndBushes(u: SharedShaderUniforms): THREE.Group {
  const root = new THREE.Group();
  root.name = 'StylizedTreesAndBushes';

  const barkMat = createStylizedObjectMaterial(u, {
    baseColor: '#6b4d3e',
    shadowColor: '#2d232b',
    highlightColor: '#98725a',
    surfaceType: 'bark',
    roughness: 0.92,
  });

  const oakCanopyMat = createFoliageMaterial(u, {
    sun: '#a8e858',
    mid: '#3fa358',
    shadow: '#1b4f58',
  });

  const tealFoliageMat = createFoliageMaterial(u, {
    sun: '#74d685',
    mid: '#2c8f73',
    shadow: '#164552',
  });

  // Smoothly shaded pillowy foliage puff geometry (indexed SphereGeometry prevents flat-triangle faceting)
  const puffGeom = new THREE.SphereGeometry(1.0, 18, 14);
  const pPos = puffGeom.attributes.position;
  for (let i = 0; i < pPos.count; i++) {
    const vx = pPos.getX(i);
    const vy = pPos.getY(i);
    const vz = pPos.getZ(i);
    const bump = 1.0 + 0.1 * Math.sin(vx * 3.1 + vy * 2.5) * Math.cos(vz * 3.0);
    pPos.setXYZ(i, vx * bump * 1.16, vy * bump * 0.84, vz * bump * 1.12);
  }
  puffGeom.computeVertexNormals();

  // --- 1. HERO ANCIENT HILLTOP OAK (Composite multi-limb trunk + wide layered crown) ---
  const oakX = LANDMARKS.heroOak.x;
  const oakZ = LANDMARKS.heroOak.z;
  const oakY = groundHeightAt(oakX, oakZ);
  const heroOak = new THREE.Group();
  heroOak.position.set(oakX, oakY - 0.25, oakZ);

  const mainTrunk = new THREE.Mesh(
    createBranchGeometry(
      [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0.25, 2.2, 0.12),
        new THREE.Vector3(-0.15, 4.6, -0.1),
        new THREE.Vector3(0.1, 6.6, 0.05),
      ],
      1.05,
      0.46,
      12,
      8
    ),
    barkMat
  );
  mainTrunk.castShadow = true;
  heroOak.add(mainTrunk);

  // Flared roots & 6 sweeping limbs
  const limbDefs: Array<{ pts: THREE.Vector3[]; r0: number; r1: number }> = [
    {
      pts: [new THREE.Vector3(0, 3.8, 0), new THREE.Vector3(-2.4, 5.4, 1.3), new THREE.Vector3(-4.5, 6.7, 2.1)],
      r0: 0.48,
      r1: 0.16,
    },
    {
      pts: [new THREE.Vector3(0.1, 4.3, 0), new THREE.Vector3(2.6, 5.9, 1.1), new THREE.Vector3(4.9, 7.1, 1.8)],
      r0: 0.45,
      r1: 0.15,
    },
    {
      pts: [new THREE.Vector3(-0.1, 4.5, -0.1), new THREE.Vector3(-2.1, 6.4, -2.2), new THREE.Vector3(-4.1, 7.9, -3.5)],
      r0: 0.44,
      r1: 0.14,
    },
    {
      pts: [new THREE.Vector3(0.1, 4.8, -0.1), new THREE.Vector3(2.2, 6.7, -2.3), new THREE.Vector3(4.0, 8.2, -3.6)],
      r0: 0.42,
      r1: 0.14,
    },
    {
      pts: [new THREE.Vector3(0, 5.8, 0), new THREE.Vector3(-0.6, 7.8, 0.5), new THREE.Vector3(-1.0, 9.4, 0.7)],
      r0: 0.36,
      r1: 0.12,
    },
    {
      pts: [new THREE.Vector3(0, 1.1, 0), new THREE.Vector3(-1.1, 0.35, 0.8), new THREE.Vector3(-1.85, -0.2, 1.3)],
      r0: 0.44,
      r1: 0.18,
    },
    {
      pts: [new THREE.Vector3(0, 1.0, 0), new THREE.Vector3(1.15, 0.3, -0.7), new THREE.Vector3(1.8, -0.25, -1.2)],
      r0: 0.42,
      r1: 0.16,
    },
  ];

  for (const l of limbDefs) {
    const limbMesh = new THREE.Mesh(createBranchGeometry(l.pts, l.r0, l.r1, 8, 6), barkMat);
    limbMesh.castShadow = true;
    heroOak.add(limbMesh);
  }
  root.add(heroOak);

  // Collect all InstancedMesh canopy puff transforms with unified per-tree crownCenter
  type CanopyPuff = {
    pos: THREE.Vector3;
    scale: THREE.Vector3;
    rot: THREE.Euler;
    tint: THREE.Color;
    crownCenter: THREE.Vector3;
  };
  const oakPuffTransforms: CanopyPuff[] = [];
  const tealPuffTransforms: CanopyPuff[] = [];
  const rand = mulberry32(4219);

  // Hero Oak crown clusters (rich broad multi-tier Ghibli dome sharing one unified crown center!)
  const heroCrownCenter = new THREE.Vector3(oakX, oakY + 8.6, oakZ);
  const heroClusters: Array<[number, number, number, number]> = [
    [0.0, 10.6, 0.0, 3.1],
    [-2.4, 9.6, 1.1, 2.8],
    [2.5, 9.8, 0.9, 2.8],
    [-2.2, 9.9, -1.8, 2.7],
    [2.3, 10.0, -1.7, 2.6],
    [-4.6, 7.8, 1.9, 2.4],
    [4.9, 8.0, 1.6, 2.4],
    [-4.1, 8.4, -2.9, 2.3],
    [4.1, 8.5, -2.8, 2.3],
    [0.0, 8.3, 3.4, 2.4],
    [0.2, 8.6, -3.5, 2.3],
    [-5.4, 7.2, -0.6, 2.0],
    [5.6, 7.5, -0.5, 2.0],
    [-1.4, 11.4, -0.6, 2.3],
    [1.6, 11.2, 0.4, 2.2],
    [-3.1, 6.8, 2.9, 1.8],
    [3.2, 6.9, 2.7, 1.8],
    [0.0, 11.9, 0.0, 1.95],
  ];

  for (const [cx, cy, cz, r] of heroClusters) {
    for (let k = 0; k < 2; k++) {
      const ox = (rand() - 0.5) * r * 0.52;
      const oy = (rand() - 0.5) * r * 0.3;
      const oz = (rand() - 0.5) * r * 0.52;
      const s = r * (0.76 + rand() * 0.32);
      const tint = new THREE.Color().setHSL(0.24 + (rand() - 0.5) * 0.03, 0.12, 0.96 + (rand() - 0.5) * 0.08);
      oakPuffTransforms.push({
        pos: new THREE.Vector3(oakX + cx + ox, oakY - 0.25 + cy + oy, oakZ + cz + oz),
        scale: new THREE.Vector3(s * 1.06, s * 0.86, s * 1.06),
        rot: new THREE.Euler(rand() * 0.4, rand() * Math.PI * 2, rand() * 0.4),
        tint,
        crownCenter: heroCrownCenter,
      });
    }
  }

  // --- 2. GROVE TREES FRAMING CLOCKHOUSE & BACKGROUND HILLS ---
  const grovePositions: Array<{ x: number; z: number; scale: number; teal: boolean }> = [
    { x: -20.5, z: -11.5, scale: 1.15, teal: true },
    { x: -17.5, z: -17.5, scale: 1.0, teal: true },
    { x: -24.0, z: -4.0, scale: 1.1, teal: false },
    { x: -22.5, z: 6.5, scale: 0.92, teal: true },
    { x: -27.0, z: 16.0, scale: 1.2, teal: false },
    { x: -14.5, z: -24.5, scale: 0.95, teal: true },
    { x: -5.5, z: -29.0, scale: 1.05, teal: false },
    { x: 4.5, z: -32.0, scale: 0.9, teal: true },
    { x: 16.0, z: -26.5, scale: 0.92, teal: false },
    { x: -30.0, z: -22.0, scale: 1.25, teal: true },
    { x: -19.0, z: 22.0, scale: 1.0, teal: false },
    { x: 2.0, z: -40.0, scale: 1.15, teal: true },
    { x: -16.0, z: -38.0, scale: 1.2, teal: false },
  ];

  for (const g of grovePositions) {
    const gy = groundHeightAt(g.x, g.z);
    if (gy < WATER_LEVEL + 0.8) continue;

    const h = 4.5 * g.scale;
    const trunk = new THREE.Mesh(
      createBranchGeometry(
        [
          new THREE.Vector3(0, -0.55, 0),
          new THREE.Vector3((rand() - 0.5) * 0.5, h * 0.52, (rand() - 0.5) * 0.5),
          new THREE.Vector3((rand() - 0.5) * 0.4, h, (rand() - 0.5) * 0.4),
        ],
        0.52 * g.scale,
        0.2 * g.scale,
        7,
        6
      ),
      barkMat
    );
    trunk.position.set(g.x, gy - 0.2, g.z);
    trunk.castShadow = true;
    root.add(trunk);

    const treeCrownCenter = new THREE.Vector3(g.x, gy + h + 0.6 * g.scale, g.z);
    const targetList = g.teal ? tealPuffTransforms : oakPuffTransforms;
    const puffCount = 6;
    for (let p = 0; p < puffCount; p++) {
      const ang = (p / puffCount) * Math.PI * 2 + rand() * 0.5;
      const rad = p === 0 ? 0.1 : (1.15 + rand() * 0.9) * g.scale;
      const py = p === 0 ? h + 1.5 * g.scale : h + (0.25 + rand() * 1.0) * g.scale;
      const s = (p === 0 ? 2.15 : 1.58 + rand() * 0.5) * g.scale;
      targetList.push({
        pos: new THREE.Vector3(g.x + Math.cos(ang) * rad, gy - 0.2 + py, g.z + Math.sin(ang) * rad),
        scale: new THREE.Vector3(s, s * 0.88, s),
        rot: new THREE.Euler(rand() * 0.5, rand() * Math.PI * 2, rand() * 0.5),
        tint: new THREE.Color().setHSL(0.28 + (rand() - 0.5) * 0.04, 0.1, 0.95 + (rand() - 0.5) * 0.1),
        crownCenter: treeCrownCenter,
      });
    }
  }

  // --- 3. SCULPTED HILLSIDE BUSHES (Triangle cypress cones completely removed!) ---
  const bushCoords: Array<[number, number, number]> = [
    [-6.2, 13.5, 1.15],
    [-8.4, 9.2, 1.35],
    [6.4, 15.0, 1.2],
    [8.2, 9.5, 0.95],
    [-16.2, -3.5, 1.4],
    [-8.2, -11.5, 1.25],
    [5.2, -9.8, 1.1],
    [14.2, -7.2, 1.2],
    [13.6, -17.0, 1.3],
    [-11.8, 17.8, 1.3],
    [11.2, 19.5, 1.15],
    [-3.5, -17.5, 1.2],
    [15.4, 2.5, 1.1],
  ];

  for (const [bx, bz, bs] of bushCoords) {
    const by = groundHeightAt(bx, bz);
    if (by < WATER_LEVEL + 0.6) continue;
    const bushCenter = new THREE.Vector3(bx, by + 0.35 * bs, bz);
    for (let k = 0; k < 3; k++) {
      const ang = (k / 3) * Math.PI * 2 + rand() * 0.7;
      const dist = k === 0 ? 0 : 0.62 * bs;
      const rad = (k === 0 ? 1.05 : 0.8) * bs;
      tealPuffTransforms.push({
        pos: new THREE.Vector3(bx + Math.cos(ang) * dist, by + rad * 0.4, bz + Math.sin(ang) * dist),
        scale: new THREE.Vector3(rad * 1.15, rad * 0.85, rad * 1.1),
        rot: new THREE.Euler(rand() * 0.4, rand() * Math.PI * 2, rand() * 0.4),
        tint: new THREE.Color().setHSL(0.32 + (rand() - 0.5) * 0.04, 0.12, 0.93 + rand() * 0.1),
        crownCenter: bushCenter,
      });
    }
  }

  // Commit InstancedMeshes for unified-normal canopy puffs
  const dummy = new THREE.Object3D();
  const buildInstancedCanopy = (
    list: CanopyPuff[],
    mat: THREE.Material,
    name: string
  ) => {
    const clonedGeom = puffGeom.clone();
    const crownArr = new Float32Array(list.length * 3);
    for (let i = 0; i < list.length; i++) {
      crownArr[i * 3 + 0] = list[i].crownCenter.x;
      crownArr[i * 3 + 1] = list[i].crownCenter.y;
      crownArr[i * 3 + 2] = list[i].crownCenter.z;
    }
    clonedGeom.setAttribute('aCrownCenter', new THREE.InstancedBufferAttribute(crownArr, 3));

    const inst = new THREE.InstancedMesh(clonedGeom, mat, list.length);
    inst.name = name;
    inst.castShadow = true;
    for (let i = 0; i < list.length; i++) {
      dummy.position.copy(list[i].pos);
      dummy.rotation.copy(list[i].rot);
      dummy.scale.copy(list[i].scale);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, list[i].tint);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    root.add(inst);
  };

  buildInstancedCanopy(oakPuffTransforms, oakCanopyMat, 'OakCanopyInstances');
  buildInstancedCanopy(tealPuffTransforms, tealFoliageMat, 'TealFoliageInstances');

  // Camera-facing spherical billboard painterly leaf tufts sharing unified crown normals
  // (Never edge-on, zero sharp fins, melts seamlessly into the canopy silhouette!)
  const leafBillboardGeom = new THREE.PlaneGeometry(1.55, 1.55);
  const oakCardMat = createLeafCardMaterial(u, {
    sun: '#bdf55d',
    mid: '#3ea85c',
    shadow: '#2b4770',
  });
  const cardData: Array<{
    pos: THREE.Vector3;
    scale: number;
    rot: number;
    tint: THREE.Color;
    crownCenter: THREE.Vector3;
  }> = [];

  for (let i = 0; i < oakPuffTransforms.length; i++) {
    const p = oakPuffTransforms[i];
    const perPuff = i < 36 ? 4 : 2;
    for (let k = 0; k < perPuff; k++) {
      const theta = rand() * Math.PI * 2;
      const phi = (rand() - 0.25) * Math.PI * 0.6;
      const rad = p.scale.x * (0.76 + rand() * 0.2);
      cardData.push({
        pos: new THREE.Vector3(
          p.pos.x + Math.cos(theta) * Math.cos(phi) * rad,
          p.pos.y + Math.sin(phi) * rad * 0.72,
          p.pos.z + Math.sin(theta) * Math.cos(phi) * rad
        ),
        scale: 0.78 + rand() * 0.56,
        rot: rand() * Math.PI * 2,
        tint: p.tint,
        crownCenter: p.crownCenter,
      });
    }
  }

  const cardCrownArr = new Float32Array(cardData.length * 3);
  const cardScaleArr = new Float32Array(cardData.length);
  const cardRotArr = new Float32Array(cardData.length);
  for (let i = 0; i < cardData.length; i++) {
    cardCrownArr[i * 3 + 0] = cardData[i].crownCenter.x;
    cardCrownArr[i * 3 + 1] = cardData[i].crownCenter.y;
    cardCrownArr[i * 3 + 2] = cardData[i].crownCenter.z;
    cardScaleArr[i] = cardData[i].scale;
    cardRotArr[i] = cardData[i].rot;
  }
  leafBillboardGeom.setAttribute('aCrownCenter', new THREE.InstancedBufferAttribute(cardCrownArr, 3));
  leafBillboardGeom.setAttribute('aBillboardScale', new THREE.InstancedBufferAttribute(cardScaleArr, 1));
  leafBillboardGeom.setAttribute('aBillboardRot', new THREE.InstancedBufferAttribute(cardRotArr, 1));

  const leafCardsInst = new THREE.InstancedMesh(leafBillboardGeom, oakCardMat, cardData.length);
  leafCardsInst.name = 'PainterlyLeafBillboards';
  leafCardsInst.frustumCulled = false;
  for (let i = 0; i < cardData.length; i++) {
    dummy.position.copy(cardData[i].pos);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    leafCardsInst.setMatrixAt(i, dummy.matrix);
    leafCardsInst.setColorAt(i, cardData[i].tint);
  }
  leafCardsInst.instanceMatrix.needsUpdate = true;
  if (leafCardsInst.instanceColor) leafCardsInst.instanceColor.needsUpdate = true;
  root.add(leafCardsInst);

  return root;
}

/**
 * Creates a crossed 3D curved painterly grass-tuft fan geometry (2 intersecting gently curved cards
 * subdivided vertically so wind sway arches organically without flat billboards or chunky dome blobs!).
 */
function createGrassTuftFanGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const cardWidth = 0.86;
  const cardHeight = 0.58;
  const ySegs = 3;
  const angles = [0, Math.PI * 0.44];

  let vOffset = 0;
  for (let c = 0; c < angles.length; c++) {
    const ang = angles[c];
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const perpX = -sinA;
    const perpZ = cosA;

    for (let iy = 0; iy <= ySegs; iy++) {
      const ty = iy / ySegs;
      const y = ty * cardHeight;
      // Gentle outward botanical arch toward tip so tufts read softly from above AND eye level
      const arch = ty * ty * 0.10 * (c === 0 ? 1 : -1);
      for (let ix = 0; ix <= 1; ix++) {
        const tx = ix === 0 ? -0.5 : 0.5;
        const localX = tx * cardWidth;
        const px = localX * cosA + perpX * arch;
        const pz = localX * sinA + perpZ * arch;
        positions.push(px, y, pz);
        uvs.push(ix, ty);
      }
    }

    for (let iy = 0; iy < ySegs; iy++) {
      const row0 = vOffset + iy * 2;
      const row1 = row0 + 2;
      indices.push(row0, row0 + 1, row1);
      indices.push(row0 + 1, row1 + 1, row1);
    }
    vOffset += (ySegs + 1) * 2;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

export interface MeadowExclusionCircle {
  x: number;
  z: number;
  radius: number;
}

/**
 * Builds seamless painterly swaying meadow grass tufts (matching terrain paint + wetting on water contact),
 * wildflowers, faceted stylized rocks, wooden signpost with animated ribbon, and pastoral fences.
 */
export function buildMeadowDetailsAndProps(u: SharedShaderUniforms): {
  group: THREE.Group;
  updateProps: (elapsed: number, wind: number) => void;
  syncDeform: (
    deformer: TerrainDeformer,
    waterSystem?: PondWaterSystem,
    exclusions?: MeadowExclusionCircle[]
  ) => void;
} {
  const group = new THREE.Group();
  group.name = 'MeadowDetailsAndProps';
  const rand = mulberry32(9073);

  const isInsideBoulder = (x: number, z: number, pad = 0.35): boolean => {
    for (const [rx, rz, rs] of MEADOW_BOULDERS) {
      const r = rs * 1.15 + pad;
      if ((x - rx) * (x - rx) + (z - rz) * (z - rz) < r * r) return true;
    }
    return false;
  };

  // --- 1. INSTANCED SEAMLESS PAINTERLY SWAYING GRASS TUFTS (2,800 crossed curved fans in 1 draw call) ---
  const grassGeom = createGrassTuftFanGeometry();
  const grassMat = createGrassMaterial(u);
  const grassSpots: Array<{
    x: number;
    y: number;
    z: number;
    rotY: number;
    scale: number;
    scaleY: number;
    seed: number;
    normal: { x: number; y: number; z: number };
    tint: THREE.Color;
  }> = [];

  for (let attempt = 0; attempt < 7200 && grassSpots.length < 2800; attempt++) {
    const r = Math.pow(rand(), 0.72) * 44.0;
    const a = rand() * Math.PI * 2;
    const x = Math.cos(a) * r - 1.5;
    const z = Math.sin(a) * r + 3.0;

    if (x > 21 || x < -34 || z > 32 || z < -32) continue;
    const y = groundHeightAt(x, z);
    if (y < WATER_LEVEL + 0.45) continue;

    // Avoid center of dirt trail, steep cliffs, boulders, and clockhouse footprint
    if (pathFactorAt(x, z) > 0.34) continue;
    if (cliffFactorAt(x, z) > 0.35) continue;
    if (Math.hypot(x - LANDMARKS.clockhouse.x, z - LANDMARKS.clockhouse.z) < 5.0) continue;
    if (isInsideBoulder(x, z, 0.4)) continue;

    const scale = 0.72 + rand() * 0.62;
    const scaleY = scale * (0.76 + rand() * 0.48);
    // Very subtle natural tint variation so roots stay 100% color-matched to painted ground!
    const tint = new THREE.Color().setHSL(
      0.26 + (rand() - 0.5) * 0.03,
      0.10,
      0.95 + (rand() - 0.5) * 0.08
    );
    grassSpots.push({
      x,
      y: y - 0.04,
      z,
      rotY: rand() * Math.PI * 2,
      scale,
      scaleY,
      seed: rand(),
      normal: groundNormalAt(x, z),
      tint,
    });
  }

  const seedArr = new Float32Array(grassSpots.length);
  const normArr = new Float32Array(grassSpots.length * 3);
  for (let i = 0; i < grassSpots.length; i++) {
    seedArr[i] = grassSpots[i].seed;
    normArr[i * 3 + 0] = grassSpots[i].normal.x;
    normArr[i * 3 + 1] = grassSpots[i].normal.y;
    normArr[i * 3 + 2] = grassSpots[i].normal.z;
  }
  grassGeom.setAttribute('aTuftSeed', new THREE.InstancedBufferAttribute(seedArr, 1));
  grassGeom.setAttribute('aGroundNormal', new THREE.InstancedBufferAttribute(normArr, 3));

  const grassInst = new THREE.InstancedMesh(grassGeom, grassMat, grassSpots.length);
  grassInst.name = 'PainterlyMeadowGrass';
  grassInst.frustumCulled = false;
  const dummy = new THREE.Object3D();
  for (let i = 0; i < grassSpots.length; i++) {
    const g = grassSpots[i];
    dummy.position.set(g.x, g.y, g.z);
    dummy.rotation.set(0, g.rotY, 0);
    dummy.scale.set(g.scale, g.scaleY, g.scale);
    dummy.updateMatrix();
    grassInst.setMatrixAt(i, dummy.matrix);
    grassInst.setColorAt(i, g.tint);
  }
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  group.add(grassInst);

  // --- 2. WILDFLOWER CLUSTERS (Tracked for terrain sculpt & building footprint clearance — zero floating or clipping!) ---
  const flowerGeom = new THREE.DodecahedronGeometry(0.15, 0);
  const flowerMat = createWildflowerMaterial(u);
  const flowerSpots: Array<{
    x: number;
    y: number;
    z: number;
    rotX: number;
    rotY: number;
    rotZ: number;
    scale: number;
    col: THREE.Color;
  }> = [];

  const flowerColors = [
    new THREE.Color('#ff8bb5'), // Pink blossoms
    new THREE.Color('#5ca8ff'), // Sky-blue foreground blossoms (Image 2)
    new THREE.Color('#fff5d6'), // Cream blossoms (Images 3 & 4)
    new THREE.Color('#ffd84d'), // Yellow wildflowers (Image 3)
  ];

  for (let attempt = 0; attempt < 1800 && flowerSpots.length < 260; attempt++) {
    let x: number;
    let z: number;
    let col: THREE.Color;

    if (flowerSpots.length < 95) {
      const ang = rand() * Math.PI * 2;
      const dist = 5.4 + rand() * 9.0;
      x = LANDMARKS.clockhouse.x + Math.cos(ang) * dist;
      z = LANDMARKS.clockhouse.z + Math.sin(ang) * dist;
      col = rand() < 0.78 ? flowerColors[0] : flowerColors[2];
    } else if (flowerSpots.length < 185) {
      z = 4.0 + rand() * 21.0;
      const side = rand() < 0.5 ? -1 : 1;
      x = side * (2.6 + rand() * 7.5);
      col = rand() < 0.65 ? flowerColors[1] : flowerColors[2];
    } else {
      x = (rand() - 0.5) * 34;
      z = (rand() - 0.5) * 34;
      col = rand() < 0.55 ? flowerColors[3] : flowerColors[2];
    }

    const y = groundHeightAt(x, z);
    if (
      y < WATER_LEVEL + 1.0 ||
      pathFactorAt(x, z) > 0.30 ||
      cliffFactorAt(x, z) > 0.30 ||
      Math.hypot(x - LANDMARKS.clockhouse.x, z - LANDMARKS.clockhouse.z) < 5.0 ||
      isInsideBoulder(x, z, 0.45)
    ) {
      continue;
    }

    flowerSpots.push({
      x,
      y,
      z,
      rotX: rand() * 0.4,
      rotY: rand() * Math.PI * 2,
      rotZ: rand() * 0.4,
      scale: 0.62 + rand() * 0.72,
      col,
    });
  }

  const flowerInst = new THREE.InstancedMesh(flowerGeom, flowerMat, flowerSpots.length);
  flowerInst.name = 'MeadowWildflowers';
  flowerInst.frustumCulled = false;
  for (let i = 0; i < flowerSpots.length; i++) {
    const f = flowerSpots[i];
    dummy.position.set(f.x, f.y + 0.12 * f.scale, f.z);
    dummy.rotation.set(f.rotX, f.rotY, f.rotZ);
    dummy.scale.set(f.scale * 1.15, f.scale * 0.62, f.scale * 1.15);
    dummy.updateMatrix();
    flowerInst.setMatrixAt(i, dummy.matrix);
    flowerInst.setColorAt(i, f.col);
  }
  flowerInst.instanceMatrix.needsUpdate = true;
  if (flowerInst.instanceColor) flowerInst.instanceColor.needsUpdate = true;
  group.add(flowerInst);

  // --- 3. FACETED STYLIZED BOULDERS & COASTAL HEADLAND ROCKS (Grounded firmly so edges never float!) ---
  const rockGeom = new THREE.DodecahedronGeometry(1.0, 1);
  const rPos = rockGeom.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const vx = rPos.getX(i);
    const vy = rPos.getY(i);
    const vz = rPos.getZ(i);
    const fac = 0.85 + 0.25 * Math.sin(vx * 3.1 + vz * 2.4) * Math.cos(vy * 3.7);
    rPos.setXYZ(i, vx * fac * 1.22, vy * fac * 0.76, vz * fac * 1.05);
  }
  rockGeom.computeVertexNormals();

  const meadowRockMat = createStylizedObjectMaterial(u, {
    baseColor: '#8d96a6',
    shadowColor: '#3c4c69',
    highlightColor: '#c9cfd6',
    mossTop: true,
    surfaceType: 'rock',
    roughness: 0.90,
  });

  const coastalRockMat = createStylizedObjectMaterial(u, {
    baseColor: '#9c9588',
    shadowColor: '#485b70',
    highlightColor: '#d8ceb8',
    mossTop: true,
    surfaceType: 'rock',
    roughness: 0.88,
  });

  const rockInkMat = createInkOutlineMaterial(u, 0.052);
  for (const [rx, rz, rs, rot] of MEADOW_BOULDERS) {
    const ry = groundHeightAt(rx, rz);
    const rock = new THREE.Mesh(rockGeom, meadowRockMat);
    // Seated firmly into hillside so sloped downhill edges never show floating gaps!
    rock.position.set(rx, ry + rs * 0.04, rz);
    rock.scale.set(rs, rs * 0.90, rs * 1.1);
    rock.rotation.set(0.06, rot, -0.04);
    rock.castShadow = true;
    const rockInk = new THREE.Mesh(rockGeom, rockInkMat);
    rockInk.position.copy(rock.position);
    rockInk.scale.copy(rock.scale);
    rockInk.rotation.copy(rock.rotation);
    group.add(rock, rockInk);
  }

  // Coastal reef boulders & headland spires rising from turquoise cove
  const coastalRocks: Array<[number, number, number, number, number]> = [
    [22.5, -4.0, 2.6, 1.8, 0.6],
    [25.2, -13.5, 3.2, 2.5, 1.9],
    [28.5, -2.0, 1.9, 1.1, 0.2],
    [21.5, 6.2, 2.8, 2.2, 2.4],
    [32.5, -18.5, 2.4, 1.6, 1.1],
    [27.0, 10.5, 2.1, 1.4, 2.8],
    [37.0, -7.5, 1.7, 0.9, 0.5],
  ];

  for (const [rx, rz, sx, sy, rot] of coastalRocks) {
    const rock = new THREE.Mesh(rockGeom, coastalRockMat);
    rock.position.set(rx, WATER_LEVEL + sy * 0.06, rz);
    rock.scale.set(sx, sy, sx * 0.92);
    rock.rotation.set(0.06, rot, 0.08);
    rock.castShadow = true;
    group.add(rock);
  }

  // --- 4. WOODEN TRAIL SIGNPOST WITH FLUTTERING CRIMSON RIBBON (Image 3) ---
  const woodMat = createStylizedObjectMaterial(u, {
    baseColor: '#9c734e',
    shadowColor: '#4c3229',
    highlightColor: '#c9a074',
    surfaceType: 'timber',
    roughness: 0.80,
  });
  const signFaceMat = createStylizedObjectMaterial(u, {
    baseColor: '#f2e4c7',
    shadowColor: '#9e8b76',
    highlightColor: '#fff9ea',
    surfaceType: 'timber',
    roughness: 0.78,
  });
  const ribbonMat = createStylizedObjectMaterial(u, {
    baseColor: '#e25a4d',
    shadowColor: '#8a2632',
    highlightColor: '#ff8a75',
    doubleSide: true,
  });

  const signGroup = new THREE.Group();
  const signY = groundHeightAt(LANDMARKS.signpost.x, LANDMARKS.signpost.z);
  signGroup.position.set(LANDMARKS.signpost.x, signY - 0.14, LANDMARKS.signpost.z);
  signGroup.rotation.y = LANDMARKS.signpost.rotationY;

  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.1, 3.0, 7), woodMat);
  post.position.y = 1.25;
  post.castShadow = true;
  const boardA = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.34, 0.09), signFaceMat);
  boardA.position.set(0.32, 2.25, 0.06);
  boardA.rotation.z = 0.05;
  const boardB = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.28, 0.09), woodMat);
  boardB.position.set(-0.22, 1.82, -0.06);
  boardB.rotation.z = -0.06;
  const roundDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.08, 14), signFaceMat);
  roundDisc.rotation.x = Math.PI / 2;
  roundDisc.position.set(0, 2.75, 0.04);

  const ribbonPivot = new THREE.Group();
  ribbonPivot.position.set(0.75, 2.15, 0.08);
  const ribbonGeom = new THREE.PlaneGeometry(0.72, 0.11, 5, 1);
  ribbonGeom.translate(0.36, 0, 0);
  const ribbonMesh = new THREE.Mesh(ribbonGeom, ribbonMat);
  ribbonPivot.add(ribbonMesh);

  signGroup.add(post, boardA, boardB, roundDisc, ribbonPivot);
  group.add(signGroup);

  // --- 5. PASTORAL WOODEN RAIL FENCE ALONG MEADOW SLOPE (Posts extended deep into ground!) ---
  const fencePts: Array<[number, number]> = [
    [-19.5, 14.5],
    [-16.0, 12.0],
    [-12.6, 9.6],
    [-9.5, 7.2],
  ];
  const fencePostGeom = new THREE.BoxGeometry(0.16, 1.65, 0.16);
  for (let i = 0; i < fencePts.length; i++) {
    const [fx, fz] = fencePts[i];
    const fy = groundHeightAt(fx, fz);
    const fPost = new THREE.Mesh(fencePostGeom, woodMat);
    fPost.position.set(fx, fy + 0.36, fz);
    fPost.castShadow = true;
    group.add(fPost);

    if (i < fencePts.length - 1) {
      const [nx, nz] = fencePts[i + 1];
      const ny = groundHeightAt(nx, nz);
      const dx = nx - fx;
      const dy = ny - fy;
      const dz = nz - fz;
      const dist = Math.hypot(dx, dy, dz);
      const railGeom = new THREE.BoxGeometry(dist, 0.1, 0.08);
      for (const railY of [0.45, 0.88]) {
        const rail = new THREE.Mesh(railGeom, woodMat);
        rail.position.set((fx + nx) * 0.5, (fy + ny) * 0.5 + railY, (fz + nz) * 0.5);
        rail.rotation.y = -Math.atan2(dz, dx);
        rail.rotation.z = Math.atan2(dy, Math.hypot(dx, dz));
        group.add(rail);
      }
    }
  }

  const updateProps = (elapsed: number, wind: number) => {
    const freq = 4.2 + wind * 5.0;
    ribbonPivot.rotation.y = -0.25 + Math.sin(elapsed * freq) * (0.16 + wind * 0.25);
    ribbonPivot.rotation.z = -0.28 + Math.cos(elapsed * freq * 0.85) * (0.08 + wind * 0.16);
  };

  const isExcluded = (x: number, z: number, exclusions?: MeadowExclusionCircle[]): boolean => {
    if (!exclusions || exclusions.length === 0) return false;
    for (let i = 0; i < exclusions.length; i++) {
      const ex = exclusions[i];
      const dx = x - ex.x;
      const dz = z - ex.z;
      if (dx * dx + dz * dz < ex.radius * ex.radius) return true;
    }
    return false;
  };

  const syncDeform = (
    deformer: TerrainDeformer,
    waterSystem?: PondWaterSystem,
    exclusions?: MeadowExclusionCircle[]
  ) => {
    // 1. Update grass tufts: follow terrain deltas, clear cleanly out of buildings/paths/dug craters
    for (let i = 0; i < grassSpots.length; i++) {
      const g = grassSpots[i];
      const delta = deformer.sampleDelta(g.x, g.z);
      const dig = deformer.sampleDigMask(g.x, g.z);
      const path = deformer.samplePathMask(g.x, g.z);
      const grassPaint = deformer.sampleGrassMask(g.x, g.z);
      const groundY = g.y + delta;
      const deepSubmerged = waterSystem
        ? waterSystem.effectiveWaterAt(g.x, g.z) > groundY + 0.42
        : WATER_LEVEL > groundY + 0.42;

      const blocked = isExcluded(g.x, g.z, exclusions);
      const clearMask = Math.max(dig, path * 0.92) * (1 - grassPaint * 0.85);
      const scaleFactor =
        blocked || deepSubmerged || clearMask > 0.36 ? 0.0001 : Math.max(0.0001, 1 - clearMask * 1.5);
      dummy.position.set(g.x, groundY, g.z);
      dummy.rotation.set(0, g.rotY, 0);
      dummy.scale.set(
        g.scale * scaleFactor,
        g.scaleY * scaleFactor,
        g.scale * scaleFactor
      );
      dummy.updateMatrix();
      grassInst.setMatrixAt(i, dummy.matrix);
    }
    grassInst.instanceMatrix.needsUpdate = true;

    // 2. Update wildflowers: re-seat onto deformed terrain & clear cleanly from buildings/ponds/dug soil!
    for (let i = 0; i < flowerSpots.length; i++) {
      const f = flowerSpots[i];
      const delta = deformer.sampleDelta(f.x, f.z);
      const dig = deformer.sampleDigMask(f.x, f.z);
      const path = deformer.samplePathMask(f.x, f.z);
      const grassPaint = deformer.sampleGrassMask(f.x, f.z);
      const groundY = f.y + delta;
      const submerged = waterSystem
        ? waterSystem.effectiveWaterAt(f.x, f.z) > groundY + 0.14
        : WATER_LEVEL > groundY + 0.14;

      const blocked = isExcluded(f.x, f.z, exclusions);
      const clearMask = Math.max(dig, path * 0.92) * (1 - grassPaint * 0.85);
      const sf = blocked || submerged || clearMask > 0.32 ? 0.0001 : 1.0;
      dummy.position.set(f.x, groundY + 0.12 * f.scale * sf, f.z);
      dummy.rotation.set(f.rotX, f.rotY, f.rotZ);
      dummy.scale.set(f.scale * 1.15 * sf, f.scale * 0.62 * sf, f.scale * 1.15 * sf);
      dummy.updateMatrix();
      flowerInst.setMatrixAt(i, dummy.matrix);
    }
    flowerInst.instanceMatrix.needsUpdate = true;
  };

  return { group, updateProps, syncDeform };
}

/**
 * Builds the Coastal Cove Sea mesh, Perspective Volumetric Cumulus Cloud Formations,
 * Distant Misty Mountain Ring, and Slanted Stylized Rain Streaks.
 */
export function buildAtmosphereAndWater(u: SharedShaderUniforms): {
  group: THREE.Group;
  rainMesh: THREE.LineSegments;
  rainMat: THREE.LineBasicMaterial;
  syncWaterDeform: (deformer: TerrainDeformer) => void;
  updateAtmosphere: (elapsed: number, dt: number, wind: number, rainOpacity: number) => void;
} {
  const group = new THREE.Group();
  group.name = 'AtmosphereAndWater';

  // --- 1. TURQUOISE COASTAL COVE & UNDERGROUND WATER TABLE MESH ---
  // Extends beneath the mainland so digging deeply below WATER_LEVEL naturally fills pits with water!
  const waterGeom = new THREE.PlaneGeometry(300, 260, 108, 96);
  waterGeom.rotateX(-Math.PI / 2);
  waterGeom.translate(72, WATER_LEVEL, -16);

  const wPos = waterGeom.attributes.position;
  const depthArr = new Float32Array(wPos.count);
  for (let i = 0; i < wPos.count; i++) {
    const wx = wPos.getX(i);
    const wz = wPos.getZ(i);
    depthArr[i] = WATER_LEVEL - groundHeightAt(wx, wz);
  }
  const depthAttr = new THREE.BufferAttribute(depthArr, 1);
  waterGeom.setAttribute('aDepth', depthAttr);
  const waterMesh = new THREE.Mesh(waterGeom, createWaterMaterial(u));
  waterMesh.name = 'CoastalCoveWater';
  group.add(waterMesh);

  const syncWaterDeform = (deformer: TerrainDeformer) => {
    for (let i = 0; i < wPos.count; i++) {
      const wx = wPos.getX(i);
      const wz = wPos.getZ(i);
      depthArr[i] = WATER_LEVEL - deformer.heightAt(wx, wz);
    }
    depthAttr.needsUpdate = true;
  };

  const rand = mulberry32(7711);

  // --- 2. CONTINUOUS MISTY DISTANT MOUNTAIN RANGE ARC (Open ocean to East, violet shadows) ---
  const mountainMat = createStylizedObjectMaterial(u, {
    baseColor: '#769ad1',
    shadowColor: '#4c4685',
    highlightColor: '#a6c6eb',
    doubleSide: true,
  });
  const ridgeSegs = 64;
  const ridgeRadius = 132;
  const ridgePositions: number[] = [];
  const ridgeIndices: number[] = [];
  const startAng = Math.PI * 0.88;
  const endAng = -Math.PI * 0.22;
  for (let i = 0; i <= ridgeSegs; i++) {
    const t = i / ridgeSegs;
    const ang = startAng + (endAng - startAng) * t;
    const taper = Math.sin(t * Math.PI);
    const peak =
      (11.0 +
        Math.sin(t * 15.0) * 4.8 +
        Math.cos(t * 27.0 + 1.1) * 2.5 +
        Math.sin(t * 7.0) * 4.2) *
      Math.pow(taper, 0.55);
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    ridgePositions.push(cosA * ridgeRadius, -8.0, sinA * ridgeRadius);
    ridgePositions.push(cosA * ridgeRadius, peak, sinA * ridgeRadius);
    if (i < ridgeSegs) {
      const base = i * 2;
      ridgeIndices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  }
  const ridgeGeom = new THREE.BufferGeometry();
  ridgeGeom.setAttribute('position', new THREE.Float32BufferAttribute(ridgePositions, 3));
  ridgeGeom.setIndex(ridgeIndices);
  ridgeGeom.computeVertexNormals();
  const ridgeMesh = new THREE.Mesh(ridgeGeom, mountainMat);
  ridgeMesh.name = 'DistantMountainRange';
  group.add(ridgeMesh);

  // --- 3. SLANTED STYLIZED STORM RAIN STREAKS ---
  const rainCount = 420;
  const rainPositions = new Float32Array(rainCount * 6);
  const rainSeeds = new Float32Array(rainCount * 3);
  for (let i = 0; i < rainCount; i++) {
    const rx = (rand() - 0.5) * 64;
    const ry = rand() * 34;
    const rz = (rand() - 0.5) * 64;
    rainSeeds[i * 3 + 0] = rx;
    rainSeeds[i * 3 + 1] = ry;
    rainSeeds[i * 3 + 2] = rz;
    rainPositions[i * 6 + 0] = rx;
    rainPositions[i * 6 + 1] = ry;
    rainPositions[i * 6 + 2] = rz;
    rainPositions[i * 6 + 3] = rx - 0.35;
    rainPositions[i * 6 + 4] = ry - 1.35;
    rainPositions[i * 6 + 5] = rz - 0.15;
  }
  const rainGeom = new THREE.BufferGeometry();
  rainGeom.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  const rainMat = new THREE.LineBasicMaterial({
    color: 0xd4e8ff,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const rainMesh = new THREE.LineSegments(rainGeom, rainMat);
  rainMesh.frustumCulled = false;
  rainMesh.visible = false;
  group.add(rainMesh);

  const updateAtmosphere = (_elapsed: number, dt: number, wind: number, rainOpacity: number) => {
    rainMat.opacity = rainOpacity * 0.55;
    rainMesh.visible = rainOpacity > 0.02;
    if (rainMesh.visible) {
      const fallSpeed = 24.0 + wind * 14.0;
      const slantX = -0.22 - wind * 0.55;
      const posArr = rainGeom.attributes.position.array as Float32Array;
      for (let i = 0; i < rainCount; i++) {
        let ry = rainSeeds[i * 3 + 1] - fallSpeed * dt;
        let rx = rainSeeds[i * 3 + 0] + slantX * fallSpeed * dt * 0.18;
        if (ry < -4) {
          ry += 38;
          rx = (rand() - 0.5) * 64;
        }
        rainSeeds[i * 3 + 0] = rx;
        rainSeeds[i * 3 + 1] = ry;
        const rz = rainSeeds[i * 3 + 2];

        posArr[i * 6 + 0] = rx;
        posArr[i * 6 + 1] = ry;
        posArr[i * 6 + 2] = rz;
        posArr[i * 6 + 3] = rx + slantX * 1.4;
        posArr[i * 6 + 4] = ry - 1.55;
        posArr[i * 6 + 5] = rz - 0.18;
      }
      rainGeom.attributes.position.needsUpdate = true;
    }
  };

  return { group, rainMesh, rainMat, syncWaterDeform, updateAtmosphere };
}

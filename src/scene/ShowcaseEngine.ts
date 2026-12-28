import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  BuildCatalogChoice,
  CAMERA_PRESETS,
  CameraPresetId,
  DEFAULT_SHADER_SETTINGS,
  InteractionTool,
  LIGHTING_PRESETS,
  LightingMood,
  NavigationMode,
  SHADER_DEBUG_INDEX,
  ShaderSettings,
  sunDirectionFromAngles,
} from './lightingPresets';
import { createSharedShaderUniforms, createSkyMaterial, SharedShaderUniforms } from './stylizedShaders';
import {
  buildAtmosphereAndWater,
  buildClockhouse,
  buildFlowingWaterMesh,
  buildMeadowDetailsAndProps,
  buildPondWaterMesh,
  buildTerrainMesh,
  buildTreesAndBushes,
  getStaticWaterObstacleCircles,
  MeadowExclusionCircle,
} from './worldBuilders';
import { buildLivingWorld } from './livingWorld';
import { ProceduralStormAudio } from './thunderAudio';
import {
  buildSpriteStackCharacter,
  SpriteStackCharacterRig,
} from './spriteStackCharacter';
import {
  computeThirdPersonCamera,
  createInitialWalkState,
  stepWalkState,
  THIRD_PERSON_MAX_DIST,
  THIRD_PERSON_MIN_DIST,
  WALK_EYE_HEIGHT,
  WalkInput,
  WalkState,
} from './walkController';
import {
  DirtyRect,
  PAINT_TEX_SIZE,
  SculptBrushMode,
  TerrainDeformer,
  TerrainStateClone,
} from './terrainDeform';
import {
  buildStylizedHouse,
  BuiltStylizedHouse,
  generateHouseSpec,
  HouseArchetype,
  RandomizedHouseSpec,
} from './houseGenerator';
import { buildStoneBridge, BuiltStoneBridge } from './bridgeBuilder';
import { VillageSmokeSystem } from './livingVillageDetails';
import { PondWaterSystem } from './pondWaterSystem';
import { WaterFlowSimulation, WaterObstacleBox, WaterSimStateClone } from './waterSimulation';
import {
  BuildingCollider,
  BridgeCollider,
  WorldCollider,
} from './worldCollider';
import { UndoStack } from './undoStack';
import {
  compressTerrainState,
  decompressTerrainState,
  MAX_SAVED_STRUCTURES,
  SavedBridgeRecord,
  SavedBuildingRecord,
  SavedStructureRecord,
  SavedWaterBasin,
  VILLAGE_SCHEMA_VERSION,
  VillageSnapshotV1,
} from './villageStorage';
import { LANDMARKS, WATER_LEVEL } from './terrainMath';

export interface WorldStatsSnapshot {
  villageSeed: number;
  houseCount: number;
  bridgeCount: number;
  pondCount: number;
  springCount: number;
  flowingWaterActive: boolean;
  digVersion: number;
  canUndo: boolean;
  canRedo: boolean;
  hasUnsavedChanges: boolean;
  bridgeAnchorActive: boolean;
}

export interface ShowcaseStateSnapshot {
  mood: LightingMood;
  cameraPreset: CameraPresetId;
  navigationMode: NavigationMode;
  tool: InteractionTool;
  sculptMode: SculptBrushMode;
  brushRadius: number;
  buildChoice: BuildCatalogChoice;
  sunElevation: number;
  windStrength: number;
  audioEnabled: boolean;
  shader: ShaderSettings;
}

export interface ShowcaseCallbacks {
  onWebGLContextLost?: (lost: boolean) => void;
  onWorldStatsChange?: (stats: WorldStatsSnapshot) => void;
  onStatusMessage?: (message: string) => void;
}

interface PlacedBuildingRuntime {
  record: SavedBuildingRecord;
  built: BuiltStylizedHouse;
}

interface EngineUndoSnapshot {
  terrain: TerrainStateClone;
  structures: SavedStructureRecord[];
  waterBasins: SavedWaterBasin[];
  waterSim: WaterSimStateClone;
  villageSeed: number;
}

interface DirtParticle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  scale: number;
  rotSpeed: number;
}

const VILLAGE_PLOTS: Array<{
  x: number;
  z: number;
  rotationY: number;
  initialArchetype: HouseArchetype;
}> = [
  { x: 9.2, z: 3.2, rotationY: -0.32, initialArchetype: 'windmill' },
  { x: -11.4, z: 7.6, rotationY: 0.72, initialArchetype: 'tavern' },
  { x: -2.8, z: -22.5, rotationY: 0.14, initialArchetype: 'bakery' },
  { x: 16.5, z: 10.5, rotationY: -1.15, initialArchetype: 'lighthouse' },
];

const MAX_DIRT_PARTICLES = 96;
const BRUSH_RING_POINTS = 40;
const _particleDummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _targetCamPos = new THREE.Vector3();
const _targetLookAt = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _pointerNdc = new THREE.Vector2();
const _sunVec = new THREE.Vector3();
const _localVec = new THREE.Vector3();

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function sculptRingColor(mode: SculptBrushMode): number {
  switch (mode) {
    case 'dig':
      return 0xfbbf24;
    case 'raise':
      return 0x34d399;
    case 'smooth':
      return 0xa78bfa;
    case 'grass':
      return 0x4ade80;
    case 'path':
      return 0xe0a96d;
    case 'waterPour':
      return 0x22d3ee;
    case 'waterSpring':
      return 0x67e8f9;
    case 'waterFill':
      return 0x38bdf8;
    case 'waterDrain':
      return 0xfb7185;
  }
}

export class ShowcaseEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: ShowcaseCallbacks;
  private readonly isSoftwareGl: boolean;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly composer: EffectComposer | null;
  private readonly bloomPass: UnrealBloomPass | null;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly uniforms: SharedShaderUniforms;

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly fog: THREE.FogExp2;
  private readonly audio: ProceduralStormAudio;
  private readonly character: SpriteStackCharacterRig;

  private readonly deformer: TerrainDeformer;
  private readonly waterSystem: PondWaterSystem;
  private readonly waterSim: WaterFlowSimulation;
  private readonly collider: WorldCollider;
  private readonly smokeSystem: VillageSmokeSystem;
  private readonly undoStack: UndoStack<EngineUndoSnapshot>;

  private readonly terrainMesh: THREE.Mesh;
  private readonly pondWaterMesh: THREE.Mesh;
  private readonly flowWaterGroup: THREE.Group;
  private readonly villageGroup: THREE.Group;
  private readonly previewGroup: THREE.Group;
  private readonly placedBuildings: PlacedBuildingRuntime[] = [];
  private readonly placedBridges: BuiltStoneBridge[] = [];
  private buildingExclusions: MeadowExclusionCircle[] = [];

  // Visual Hover Overlays (Ground Brush Ring, Building/Bridge Ghost, Remove Ring)
  private readonly brushRing: THREE.LineLoop;
  private readonly brushRingMat: THREE.LineBasicMaterial;
  private readonly removeRing: THREE.Mesh;
  private readonly bridgeAnchorMarker: THREE.Mesh;
  private ghostGroup: THREE.Group | null = null;
  private ghostSpec: RandomizedHouseSpec | null = null;
  private ghostValid = true;
  private ghostBuildChoiceKey = '';
  private bridgeGhost: BuiltStoneBridge | null = null;
  private bridgeAnchor: { x: number; z: number } | null = null;
  private hoveredRemoveId: string | null = null;

  private readonly dirtBurstMesh: THREE.InstancedMesh;
  private readonly dirtParticles: DirtParticle[] = [];

  private readonly syncTerrainDeform: (
    deformer: TerrainDeformer,
    dirtyRect?: DirtyRect | null,
    paintChanged?: boolean
  ) => void;
  private readonly syncPondWaterMesh: (
    waterSystem: PondWaterSystem,
    deformer: TerrainDeformer
  ) => void;
  private readonly syncFlowWater: (
    waterSim: WaterFlowSimulation,
    pondSystem: PondWaterSystem,
    deformer: TerrainDeformer
  ) => void;
  private readonly updateSpringMarkers: (elapsed: number) => void;
  private readonly syncMeadowDeform: (
    deformer: TerrainDeformer,
    waterSystem?: PondWaterSystem,
    exclusions?: MeadowExclusionCircle[]
  ) => void;
  private readonly syncWaterDeform: (deformer: TerrainDeformer) => void;
  private readonly updateClock: (elapsed: number) => void;
  private readonly updateProps: (elapsed: number, wind: number) => void;
  private readonly updateLivingWorld: (elapsed: number, dt: number, wind: number) => void;
  private readonly updateAtmosphere: (
    elapsed: number,
    dt: number,
    wind: number,
    rainOpacity: number
  ) => void;

  private state: ShowcaseStateSnapshot;
  private villageSeed = 1042;
  private structureCounter = 0;
  private buildPreviewSeed = 3100;
  private buildRotationY = 0;
  private hasUnsavedChanges = false;

  private walkState: WalkState = createInitialWalkState();
  private walkInput: WalkInput = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    sprint: false,
  };
  private turnLeft = false;
  private turnRight = false;

  // Pointer interactions (drag sculpting, click-to-strike, ghost hover, walk look)
  private pointerDownPos: { x: number; y: number } | null = null;
  private isWalkDragging = false;
  private lastDragPos = { x: 0, y: 0 };
  private isSculptDragging = false;
  private pendingUndoSnapshot: EngineUndoSnapshot | null = null;
  private sculptStrokeChanged = false;
  private lastSculptTime = 0;
  private lastSculptWorldPos: { x: number; z: number } | null = null;
  private lastHoverWorldPos: THREE.Vector3 | null = null;

  private rainOpacityCurrent = 0;
  private cameraTransitionActive = false;
  private readonly thirdPersonCamPos = new THREE.Vector3();
  private readonly thirdPersonLookTarget = new THREE.Vector3();
  private thirdPersonCamInit = false;
  private disposed = false;
  private frameId = 0;
  private lastTimestamp = 0;
  private elapsed = 0;

  private readonly resizeObserver: ResizeObserver;
  private readonly handleContextLost: (e: Event) => void;
  private readonly handleContextRestored: () => void;
  private readonly handlePointerDown: (e: PointerEvent) => void;
  private readonly handlePointerMove: (e: PointerEvent) => void;
  private readonly handlePointerUp: (e: PointerEvent) => void;
  private readonly handleWheel: (e: WheelEvent) => void;
  private readonly handleContextMenu: (e: MouseEvent) => void;
  private readonly handleKeyDown: (e: KeyboardEvent) => void;
  private readonly handleKeyUp: (e: KeyboardEvent) => void;

  constructor(
    container: HTMLElement,
    initialState: ShowcaseStateSnapshot,
    callbacks: ShowcaseCallbacks = {}
  ) {
    this.container = container;
    this.state = { ...initialState, shader: { ...initialState.shader } };
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = LIGHTING_PRESETS[initialState.mood].exposure;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    this.container.appendChild(this.renderer.domElement);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    this.renderer.setSize(width, height, false);

    // Scene + Studio Environment IBL (RoomEnvironment) + Horizon Fog
    this.scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const preset = LIGHTING_PRESETS[initialState.mood];
    this.fog = new THREE.FogExp2(preset.fogColor, preset.fogDensity);
    this.scene.fog = this.fog;

    // Camera & OrbitControls
    const initialCam =
      CAMERA_PRESETS.find((c) => c.id === initialState.cameraPreset) ?? CAMERA_PRESETS[0];
    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.2, 420);
    this.camera.rotation.order = 'YXZ';
    this.camera.position.set(...initialCam.position);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(...initialCam.target);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.06;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 76;
    this.controls.addEventListener('start', () => {
      this.cameraTransitionActive = false;
    });
    this.controls.update();

    this.uniforms = createSharedShaderUniforms();

    // Warm/Cool Outdoor Lighting Rig with Soft Directional Shadows (Realism Rule #5)
    this.sunLight = new THREE.DirectionalLight(preset.sunColor, preset.sunIntensity);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.radius = 3.0;
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 120;
    const d = 38;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);

    this.hemiLight = new THREE.HemisphereLight(
      preset.hemiSkyColor,
      preset.hemiGroundColor,
      preset.hemiIntensity
    );
    this.scene.add(this.hemiLight);

    // Strict HDR-Only Emissive Bloom on Hardware GPUs (never washes out sky, clouds, or hills!)
    if (!this.isSoftwareGl) {
      const composer = new EffectComposer(this.renderer);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const bloom = new UnrealBloomPass(
        new THREE.Vector2(width, height),
        0.12,
        0.30,
        1.18
      );
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
      this.composer = composer;
      this.bloomPass = bloom;
    } else {
      this.composer = null;
      this.bloomPass = null;
    }

    // Sky Dome
    const skyMesh = new THREE.Mesh(
      new THREE.SphereGeometry(240, 28, 18),
      createSkyMaterial(this.uniforms)
    );
    skyMesh.name = 'StylizedSkyDome';
    this.scene.add(skyMesh);

    // Core World Systems: Dual-Res Terrain, Pond Water, Shallow-Water Flow Sim, Collider, Undo, Pooled Smoke
    this.deformer = new TerrainDeformer(128, 190, PAINT_TEX_SIZE);
    this.waterSystem = new PondWaterSystem(128, 190);
    this.waterSim = new WaterFlowSimulation();
    this.waterSystem.setFlowWaterSampler((x, z) => this.waterSim.waterSurfaceAt(x, z));
    this.collider = new WorldCollider();
    this.undoStack = new UndoStack<EngineUndoSnapshot>(30);
    this.smokeSystem = new VillageSmokeSystem(this.uniforms);

    const flowWaterObj = buildFlowingWaterMesh(this.uniforms, this.waterSim);
    this.flowWaterGroup = flowWaterObj.group;
    this.syncFlowWater = flowWaterObj.syncFlowWater;
    this.updateSpringMarkers = flowWaterObj.updateSpringMarkers;

    const terrainObj = buildTerrainMesh(this.uniforms, this.deformer);
    this.terrainMesh = terrainObj.mesh;
    this.syncTerrainDeform = terrainObj.syncDeform;

    const pondObj = buildPondWaterMesh(this.uniforms);
    this.pondWaterMesh = pondObj.mesh;
    this.syncPondWaterMesh = pondObj.syncPonds;

    const clockhouse = buildClockhouse(this.uniforms);
    const trees = buildTreesAndBushes(this.uniforms);
    const meadow = buildMeadowDetailsAndProps(this.uniforms);
    const atmosphere = buildAtmosphereAndWater(this.uniforms);
    const living = buildLivingWorld(this.uniforms);

    this.syncMeadowDeform = meadow.syncDeform;
    this.syncWaterDeform = atmosphere.syncWaterDeform;
    this.updateClock = clockhouse.updateClock;
    this.updateProps = meadow.updateProps;
    this.updateAtmosphere = atmosphere.updateAtmosphere;
    this.updateLivingWorld = living.updateLivingWorld;

    // Village Structures + Live Interactive Previews
    this.villageGroup = new THREE.Group();
    this.villageGroup.name = 'RandomizedStylizedVillage';

    this.previewGroup = new THREE.Group();
    this.previewGroup.name = 'InteractiveToolPreviews';

    // Terrain-conforming Sculpt Brush Ring
    const ringGeom = new THREE.BufferGeometry();
    ringGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(BRUSH_RING_POINTS * 3), 3)
    );
    this.brushRingMat = new THREE.LineBasicMaterial({
      color: sculptRingColor(this.state.sculptMode),
      transparent: true,
      opacity: 0.92,
      depthTest: true,
    });
    this.brushRing = new THREE.LineLoop(ringGeom, this.brushRingMat);
    this.brushRing.frustumCulled = false;
    this.brushRing.renderOrder = 25;
    this.brushRing.visible = false;
    this.previewGroup.add(this.brushRing);

    // Coral Remove Hover Ring
    const removeGeom = new THREE.RingGeometry(2.8, 3.35, 36);
    removeGeom.rotateX(-Math.PI / 2);
    const removeMat = new THREE.MeshBasicMaterial({
      color: 0xfb7185,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.removeRing = new THREE.Mesh(removeGeom, removeMat);
    this.removeRing.visible = false;
    this.previewGroup.add(this.removeRing);

    // Bridge Anchor A Marker
    const anchorGeom = new THREE.CylinderGeometry(0.45, 0.55, 1.1, 14);
    const anchorMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.bridgeAnchorMarker = new THREE.Mesh(anchorGeom, anchorMat);
    this.bridgeAnchorMarker.visible = false;
    this.previewGroup.add(this.bridgeAnchorMarker);

    // Populate initial showcase village (Windmill, Tavern, Bakery, Lighthouse)
    this.populateVillagePlots(true, false);

    // Tactile Dirt Clod Burst Particles for Live Digging & Building
    const clodGeom = new THREE.DodecahedronGeometry(0.18, 0);
    const clodMat = new THREE.MeshStandardMaterial({
      color: '#8f613b',
      roughness: 0.92,
      metalness: 0.02,
    });
    this.dirtBurstMesh = new THREE.InstancedMesh(clodGeom, clodMat, MAX_DIRT_PARTICLES);
    this.dirtBurstMesh.name = 'DigClodBurstParticles';
    this.dirtBurstMesh.frustumCulled = false;
    this.dirtBurstMesh.count = 0;

    // Sprite-Stacked Flower Blouse Girl playable character
    this.character = buildSpriteStackCharacter(this.uniforms);
    this.walkState = createInitialWalkState((x, z) => this.deformer.heightAt(x, z));
    this.character.group.position.set(
      this.walkState.x,
      this.walkState.y - WALK_EYE_HEIGHT,
      this.walkState.z
    );
    this.character.group.rotation.y = this.walkState.facingYaw;

    this.scene.add(
      this.terrainMesh,
      this.pondWaterMesh,
      this.flowWaterGroup,
      clockhouse.group,
      this.villageGroup,
      this.character.group,
      this.smokeSystem.mesh,
      this.previewGroup,
      trees,
      meadow.group,
      atmosphere.group,
      living.group,
      this.dirtBurstMesh
    );

    // Initialize 3rd-person POV camera cleanly on frame 1 when starting in walk/3rd-POV mode
    if (this.state.navigationMode === 'walk') {
      this.controls.enabled = false;
      this.snapThirdPersonCamera();
    }

    this.updateInteractionModeControls();
    this.emitWorldStats();

    // Procedural ambient wind audio
    this.audio = new ProceduralStormAudio();

    this.applyAtmosphereTarget(1.0);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Event Listeners
    this.handleContextLost = (e: Event) => {
      e.preventDefault();
      this.callbacks.onWebGLContextLost?.(true);
    };
    this.handleContextRestored = () => {
      this.callbacks.onWebGLContextLost?.(false);
    };
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);

    this.handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      if (this.bridgeAnchor) {
        this.cancelBridgeStart();
      }
    };
    this.renderer.domElement.addEventListener('contextmenu', this.handleContextMenu);

    this.handleWheel = (e: WheelEvent) => {
      if (this.state.navigationMode !== 'walk') return;
      e.preventDefault();
      const delta = Math.sign(e.deltaY) * 0.55;
      this.walkState.cameraDistance = THREE.MathUtils.clamp(
        this.walkState.cameraDistance + delta,
        THIRD_PERSON_MIN_DIST,
        THIRD_PERSON_MAX_DIST
      );
    };
    this.renderer.domElement.addEventListener('wheel', this.handleWheel, { passive: false });

    this.handlePointerDown = (e: PointerEvent) => {
      // Right-drag in 3rd-person POV ALWAYS orbits the camera smoothly around the character
      if (this.state.navigationMode === 'walk' && e.button === 2) {
        this.isWalkDragging = true;
        this.lastDragPos = { x: e.clientX, y: e.clientY };
        return;
      }

      if (e.button !== 0) return;
      this.pointerDownPos = { x: e.clientX, y: e.clientY };

      // In 3rd-person Explore mode, Left-drag orbits the camera around Flower Blouse Girl!
      if (this.state.navigationMode === 'walk' && this.state.tool === 'explore') {
        this.isWalkDragging = true;
        this.lastDragPos = { x: e.clientX, y: e.clientY };
        return;
      }

      // Sculpt continuous drag start (Dig / Raise / Smooth / Grass / Path / Pour Water)
      if (
        this.state.tool === 'sculpt' &&
        this.state.sculptMode !== 'waterFill' &&
        this.state.sculptMode !== 'waterDrain' &&
        this.state.sculptMode !== 'waterSpring'
      ) {
        const pt = this.raycastTerrainAtScreenPoint(e.clientX, e.clientY);
        if (pt) {
          this.isSculptDragging = true;
          this.pendingUndoSnapshot = this.captureUndoSnapshot();
          this.sculptStrokeChanged = false;
          this.lastSculptTime = 0;
          this.lastSculptWorldPos = null;
          this.applyContinuousSculptAt(pt, e.shiftKey);
        }
      }
    };

    this.handlePointerMove = (e: PointerEvent) => {
      if (this.state.navigationMode === 'walk' && this.isWalkDragging) {
        const dx = e.clientX - this.lastDragPos.x;
        const dy = e.clientY - this.lastDragPos.y;
        this.lastDragPos = { x: e.clientX, y: e.clientY };
        this.walkState.yaw -= dx * 0.0052;
        this.walkState.pitch = THREE.MathUtils.clamp(
          this.walkState.pitch + dy * 0.0042,
          -0.14,
          0.92
        );
        return;
      }

      if (this.isSculptDragging) {
        const pt = this.raycastTerrainAtScreenPoint(e.clientX, e.clientY);
        if (pt) {
          this.updateBrushRingAt(pt.x, pt.z);
          this.applyContinuousSculptAt(pt, e.shiftKey);
        }
        return;
      }

      // Live hover previews in Sculpt / Build / Remove modes
      if (this.state.tool === 'sculpt') {
        const pt = this.raycastTerrainAtScreenPoint(e.clientX, e.clientY);
        if (pt) {
          this.lastHoverWorldPos = pt.clone();
          this.updateBrushRingAt(pt.x, pt.z);
        } else {
          this.brushRing.visible = false;
        }
      } else if (this.state.tool === 'build') {
        const pt = this.raycastTerrainAtScreenPoint(e.clientX, e.clientY);
        if (pt) {
          this.lastHoverWorldPos = pt.clone();
          this.updateBuildPreviewAt(pt);
        } else {
          this.hideBuildPreviews();
        }
      } else if (this.state.tool === 'remove') {
        this.updateRemoveHoverAt(e.clientX, e.clientY);
      }
    };

    this.handlePointerUp = (e: PointerEvent) => {
      if (e.button === 0 || e.button === 2) {
        this.isWalkDragging = false;
      }

      if (this.isSculptDragging && e.button === 0) {
        this.finishSculptStroke();
        this.pointerDownPos = null;
        return;
      }

      if (!this.pointerDownPos || e.button !== 0) return;
      const moveDist = Math.hypot(
        e.clientX - this.pointerDownPos.x,
        e.clientY - this.pointerDownPos.y
      );
      this.pointerDownPos = null;

      if (moveDist < 6) {
        if (this.state.tool === 'sculpt') {
          if (this.state.sculptMode === 'waterFill') {
            this.fillWaterAtScreenPoint(e.clientX, e.clientY);
          } else if (this.state.sculptMode === 'waterDrain') {
            this.drainWaterAtScreenPoint(e.clientX, e.clientY);
          } else if (this.state.sculptMode === 'waterSpring') {
            this.placeWaterSpringAtScreenPoint(e.clientX, e.clientY);
          }
        } else if (this.state.tool === 'build') {
          this.handleBuildClickAtScreenPoint(e.clientX, e.clientY);
        } else if (this.state.tool === 'remove') {
          this.removeStructureAtScreenPoint(e.clientX, e.clientY);
        }
      }
    };

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);

    this.handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Escape' && this.bridgeAnchor) {
        this.cancelBridgeStart();
        return;
      }
      this.setWalkKey(e.code, true);
    };

    this.handleKeyUp = (e: KeyboardEvent) => {
      this.setWalkKey(e.code, false);
    };

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    this.resizeObserver = new ResizeObserver(() => {
      if (this.disposed) return;
      const w = Math.max(1, this.container.clientWidth);
      const h = Math.max(1, this.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
      this.composer?.setSize(w, h);
    });
    this.resizeObserver.observe(this.container);

    this.lastTimestamp = performance.now();
    this.tick();
  }

  private setWalkKey(code: string, down: boolean): void {
    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        this.walkInput.forward = down;
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.walkInput.backward = down;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        this.walkInput.left = down;
        break;
      case 'KeyD':
      case 'ArrowRight':
        this.walkInput.right = down;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        this.walkInput.sprint = down;
        break;
      case 'KeyQ':
        if (this.state.navigationMode === 'walk' && this.state.tool !== 'build') {
          this.turnLeft = down;
        }
        break;
      case 'KeyE':
        if (this.state.navigationMode === 'walk' && this.state.tool !== 'build') {
          this.turnRight = down;
        }
        break;
      default:
        break;
    }
  }

  private disposeObjectTree(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) {
        (obj as THREE.Mesh).geometry.dispose();
      }
      const mat = (obj as THREE.Mesh).material;
      if (Array.isArray(mat)) {
        mat.forEach((m) => m.dispose());
      } else if (mat) {
        mat.dispose();
      }
    });
  }

  private emitWorldStats(): void {
    this.callbacks.onWorldStatsChange?.({
      villageSeed: this.villageSeed,
      houseCount: this.placedBuildings.length,
      bridgeCount: this.placedBridges.length,
      pondCount: this.waterSystem.basins.length,
      springCount: this.waterSim.springs.length,
      flowingWaterActive: this.waterSim.hasActiveWater,
      digVersion: this.deformer.version,
      canUndo: this.undoStack.canUndo,
      canRedo: this.undoStack.canRedo,
      hasUnsavedChanges: this.hasUnsavedChanges,
      bridgeAnchorActive: this.bridgeAnchor !== null,
    });
  }

  private notifyStatus(message: string): void {
    this.callbacks.onStatusMessage?.(message);
  }

  private updateInteractionModeControls(): void {
    // Remap OrbitControls mouse buttons cleanly in Sculpt Mode so Left-Drag sculpts and Right-Drag rotates!
    if (this.state.tool === 'sculpt' && this.state.navigationMode === 'orbit') {
      this.controls.mouseButtons = {
        LEFT: null as unknown as THREE.MOUSE,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.ROTATE,
      };
    } else {
      this.controls.mouseButtons = {
        LEFT: THREE.MOUSE.ROTATE,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.PAN,
      };
    }

    if (this.state.tool === 'sculpt') {
      this.renderer.domElement.style.cursor = 'cell';
      this.brushRingMat.color.setHex(sculptRingColor(this.state.sculptMode));
      this.hideBuildPreviews();
      this.removeRing.visible = false;
    } else if (this.state.tool === 'build') {
      this.renderer.domElement.style.cursor = 'copy';
      this.brushRing.visible = false;
      this.removeRing.visible = false;
    } else if (this.state.tool === 'remove') {
      this.renderer.domElement.style.cursor = 'pointer';
      this.brushRing.visible = false;
      this.hideBuildPreviews();
    } else {
      this.renderer.domElement.style.cursor = 'grab';
      this.brushRing.visible = false;
      this.hideBuildPreviews();
      this.removeRing.visible = false;
    }
  }

  private captureUndoSnapshot(): EngineUndoSnapshot {
    const structures: SavedStructureRecord[] = [
      ...this.placedBuildings.map((b) => ({ ...b.record })),
      ...this.placedBridges.map((br) => ({ ...br.record })),
    ];
    return {
      terrain: this.deformer.cloneState(),
      structures,
      waterBasins: this.waterSystem.exportBasins(),
      waterSim: this.waterSim.cloneState(),
      villageSeed: this.villageSeed,
    };
  }

  private applyUndoSnapshot(snap: EngineUndoSnapshot): void {
    this.deformer.restoreState(snap.terrain);
    this.villageSeed = snap.villageSeed;
    this.rebuildStructuresFromRecords(snap.structures);
    this.waterSystem.restoreBasins(this.deformer, snap.waterBasins);
    this.waterSim.restoreState(snap.waterSim, this.deformer);
    this.syncAllTerrainAndWater(null, true);
    this.rescueWalkerIfNeeded(false);
    this.emitWorldStats();
  }

  private syncCollidersAndSmoke(): void {
    const bColliders: BuildingCollider[] = this.placedBuildings.map((item) => ({
      id: item.record.id,
      x: item.record.x,
      z: item.record.z,
      rotationY: item.record.rotationY,
      halfW: item.built.halfW,
      halfD: item.built.halfD,
      radius: item.built.footprintRadius,
    }));
    const brColliders: BridgeCollider[] = this.placedBridges.map((br) => br.collider);
    this.collider.setStructures(bColliders, brColliders);

    // Sync solid obstacles (Clockhouse, placed houses, Hero Oak, boulders) into flowing water simulation
    const waterBoxes: WaterObstacleBox[] = [
      {
        x: LANDMARKS.clockhouse.x,
        z: LANDMARKS.clockhouse.z,
        rotationY: LANDMARKS.clockhouse.rotationY,
        halfW: 3.45,
        halfD: 3.15,
      },
      ...this.placedBuildings.map((item) => ({
        x: item.record.x,
        z: item.record.z,
        rotationY: item.record.rotationY,
        halfW: item.built.halfW,
        halfD: item.built.halfD,
      })),
    ];
    this.waterSim.syncObstacles(waterBoxes, getStaticWaterObstacleCircles());

    // Keep grass tufts & wildflowers cleanly cleared around Clockhouse and every placed building
    this.buildingExclusions = [
      { x: LANDMARKS.clockhouse.x, z: LANDMARKS.clockhouse.z, radius: 5.0 },
      ...this.placedBuildings.map((item) => ({
        x: item.record.x,
        z: item.record.z,
        radius: item.built.footprintRadius + 0.55,
      })),
    ];
    this.syncMeadowDeform(this.deformer, this.waterSystem, this.buildingExclusions);

    // Update pooled chimney smoke emitters across all buildings that have chimneys
    const emitters: Array<{ x: number; y: number; z: number }> = [];
    for (const item of this.placedBuildings) {
      const localTop = item.built.chimneyTopLocal;
      if (!localTop) continue;
      item.built.group.updateMatrixWorld(true);
      _localVec.copy(localTop).applyMatrix4(item.built.group.matrixWorld);
      emitters.push({ x: _localVec.x, y: _localVec.y, z: _localVec.z });
    }
    this.smokeSystem.setEmitters(emitters);
  }

  private syncAllTerrainAndWater(dirtyRect: DirtyRect | null, paintChanged = true): void {
    this.syncTerrainDeform(this.deformer, dirtyRect, paintChanged);
    this.syncPondWaterMesh(this.waterSystem, this.deformer);
    this.syncFlowWater(this.waterSim, this.waterSystem, this.deformer);
    this.syncMeadowDeform(this.deformer, this.waterSystem, this.buildingExclusions);
    this.syncWaterDeform(this.deformer);
    this.regroundAllStructures();
  }

  private regroundAllStructures(): void {
    for (const item of this.placedBuildings) {
      const y = this.deformer.heightAt(item.record.x, item.record.z);
      item.built.group.position.y = y - 0.12;
    }

    // Re-seat bridges cleanly if banks were sculpted
    for (let i = 0; i < this.placedBridges.length; i++) {
      const oldBr = this.placedBridges[i];
      const sy = this.deformer.heightAt(oldBr.record.startX, oldBr.record.startZ);
      const ey = this.deformer.heightAt(oldBr.record.endX, oldBr.record.endZ);
      if (Math.abs(sy - oldBr.collider.startY) > 0.05 || Math.abs(ey - oldBr.collider.endY) > 0.05) {
        this.villageGroup.remove(oldBr.group);
        this.disposeObjectTree(oldBr.group);
        const rebuilt = buildStoneBridge(oldBr.record, sy, ey, this.uniforms);
        this.tagStructureId(rebuilt.group, oldBr.record.id);
        this.villageGroup.add(rebuilt.group);
        this.placedBridges[i] = rebuilt;
      }
    }

    this.syncCollidersAndSmoke();
  }

  private tagStructureId(root: THREE.Object3D, id: string): void {
    root.userData.structureId = id;
    root.traverse((child) => {
      child.userData.structureId = id;
    });
  }

  private clearVillageStructures(): void {
    for (const item of this.placedBuildings) {
      this.villageGroup.remove(item.built.group);
      this.disposeObjectTree(item.built.group);
    }
    this.placedBuildings.length = 0;

    for (const br of this.placedBridges) {
      this.villageGroup.remove(br.group);
      this.disposeObjectTree(br.group);
    }
    this.placedBridges.length = 0;
  }

  private rebuildStructuresFromRecords(records: SavedStructureRecord[]): void {
    this.clearVillageStructures();

    for (const rec of records) {
      if (rec.kind === 'building') {
        const spec = generateHouseSpec(rec.seed, rec.archetype);
        spec.scale = rec.scale;
        const built = buildStylizedHouse(spec, this.uniforms);
        const y = this.deformer.heightAt(rec.x, rec.z);
        built.group.position.set(rec.x, y - 0.12, rec.z);
        built.group.rotation.y = rec.rotationY;
        this.tagStructureId(built.group, rec.id);
        this.villageGroup.add(built.group);
        this.placedBuildings.push({ record: { ...rec }, built });
      } else {
        const sy = this.deformer.heightAt(rec.startX, rec.startZ);
        const ey = this.deformer.heightAt(rec.endX, rec.endZ);
        const builtBr = buildStoneBridge(rec, sy, ey, this.uniforms);
        this.tagStructureId(builtBr.group, rec.id);
        this.villageGroup.add(builtBr.group);
        this.placedBridges.push(builtBr);
      }
    }

    this.syncCollidersAndSmoke();
  }

  private populateVillagePlots(useInitialShowcaseArchetypes: boolean, markDirty: boolean): void {
    const records: SavedStructureRecord[] = [];
    VILLAGE_PLOTS.forEach((plot, idx) => {
      const seed = this.villageSeed + idx * 137;
      const forced = useInitialShowcaseArchetypes ? plot.initialArchetype : undefined;
      const spec = generateHouseSpec(seed, forced);
      const rot =
        plot.rotationY + (useInitialShowcaseArchetypes ? 0 : (idx % 2 ? 1 : -1) * 0.22);
      records.push({
        kind: 'building',
        id: `plot-${idx}-${seed}`,
        archetype: spec.archetype,
        seed,
        x: plot.x,
        z: plot.z,
        rotationY: rot,
        scale: spec.scale,
        isPlot: true,
      });
    });

    // Preserve any existing stone bridges when randomizing houses!
    for (const br of this.placedBridges) {
      records.push({ ...br.record });
    }

    this.rebuildStructuresFromRecords(records);
    if (markDirty) {
      this.hasUnsavedChanges = true;
    }
  }

  private spawnDirtBurst(x: number, y: number, z: number, count = 16, upwardBoost = 1): void {
    for (let i = 0; i < count; i++) {
      if (this.dirtParticles.length >= MAX_DIRT_PARTICLES) {
        this.dirtParticles.shift();
      }
      const ang = Math.random() * Math.PI * 2;
      const spd = 1.2 + Math.random() * 2.9;
      this.dirtParticles.push({
        pos: new THREE.Vector3(
          x + (Math.random() - 0.5) * 1.4,
          y + 0.15 + Math.random() * 0.35,
          z + (Math.random() - 0.5) * 1.4
        ),
        vel: new THREE.Vector3(
          Math.cos(ang) * spd,
          (2.6 + Math.random() * 3.1) * upwardBoost,
          Math.sin(ang) * spd
        ),
        life: 0,
        maxLife: 0.52 + Math.random() * 0.4,
        scale: 0.6 + Math.random() * 0.85,
        rotSpeed: (Math.random() - 0.5) * 9.0,
      });
    }
  }

  private updateDirtParticles(dt: number): void {
    let writeIdx = 0;
    for (let i = 0; i < this.dirtParticles.length; i++) {
      const p = this.dirtParticles[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;
      p.vel.y -= 11.5 * dt;
      p.pos.addScaledVector(p.vel, dt);
      const shrink = 1 - p.life / p.maxLife;
      const s = p.scale * shrink;
      _particleDummy.position.copy(p.pos);
      _particleDummy.rotation.set(
        p.life * p.rotSpeed,
        p.life * p.rotSpeed * 0.7,
        p.life * p.rotSpeed * 0.4
      );
      _particleDummy.scale.setScalar(s);
      _particleDummy.updateMatrix();
      this.dirtBurstMesh.setMatrixAt(writeIdx, _particleDummy.matrix);
      this.dirtParticles[writeIdx] = p;
      writeIdx += 1;
    }
    this.dirtParticles.length = writeIdx;
    this.dirtBurstMesh.count = writeIdx;
    if (writeIdx > 0) {
      this.dirtBurstMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private raycastTerrainAtScreenPoint(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    _pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    _raycaster.setFromCamera(_pointerNdc, this.camera);

    const hits = _raycaster.intersectObject(this.terrainMesh, false);
    if (hits.length === 0) return null;
    return hits[0].point;
  }

  private updateBrushRingAt(cx: number, cz: number): void {
    const radius =
      this.state.sculptMode === 'waterFill' || this.state.sculptMode === 'waterDrain'
        ? Math.max(2.5, this.state.brushRadius * 0.85)
        : this.state.brushRadius;
    const pos = this.brushRing.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < BRUSH_RING_POINTS; i++) {
      const ang = (i / BRUSH_RING_POINTS) * Math.PI * 2;
      const wx = cx + Math.cos(ang) * radius;
      const wz = cz + Math.sin(ang) * radius;
      const wy = this.deformer.heightAt(wx, wz) + 0.16;
      pos.setXYZ(i, wx, wy, wz);
    }
    pos.needsUpdate = true;
    this.brushRingMat.color.setHex(sculptRingColor(this.state.sculptMode));
    this.brushRing.visible = true;
  }

  private applyContinuousSculptAt(pt: THREE.Vector3, shiftInverted: boolean): void {
    const now = performance.now();
    if (this.lastSculptWorldPos) {
      const dist = Math.hypot(pt.x - this.lastSculptWorldPos.x, pt.z - this.lastSculptWorldPos.z);
      if (dist < this.state.brushRadius * 0.22 && now - this.lastSculptTime < 55) {
        return;
      }
    }
    this.lastSculptTime = now;
    this.lastSculptWorldPos = { x: pt.x, z: pt.z };

    let effectiveMode = this.state.sculptMode;
    if (shiftInverted && effectiveMode === 'dig') effectiveMode = 'raise';
    else if (shiftInverted && effectiveMode === 'raise') effectiveMode = 'dig';
    if (
      effectiveMode === 'waterFill' ||
      effectiveMode === 'waterDrain' ||
      effectiveMode === 'waterSpring'
    ) {
      return;
    }

    // Live water pour brush: pours generous real volume that visibly rushes downhill!
    if (effectiveMode === 'waterPour') {
      const poured = this.waterSim.pourWater(
        pt.x,
        pt.z,
        Math.max(2.6, this.state.brushRadius * 0.92),
        0.88,
        this.deformer
      );
      if (poured) {
        this.sculptStrokeChanged = true;
        this.syncFlowWater(this.waterSim, this.waterSystem, this.deformer);
      }
      return;
    }

    const protectedZones = this.collider.getProtectedFootprints();
    const res = this.deformer.applySculptStroke(
      effectiveMode,
      pt.x,
      pt.z,
      this.state.brushRadius,
      1.0,
      protectedZones
    );

    if (!res.changed) return;
    this.sculptStrokeChanged = true;

    // Fast dirty-rect partial terrain sync during live drag!
    this.syncTerrainDeform(this.deformer, res.dirtyRect, res.paintChanged);
    if (effectiveMode === 'dig' || effectiveMode === 'raise') {
      const newY = this.deformer.heightAt(pt.x, pt.z);
      this.spawnDirtBurst(pt.x, Math.max(pt.y, newY), pt.z, 9, effectiveMode === 'raise' ? 1.1 : 0.9);
    }
  }

  private finishSculptStroke(): void {
    this.isSculptDragging = false;
    this.lastSculptWorldPos = null;

    if (this.sculptStrokeChanged && this.pendingUndoSnapshot) {
      this.undoStack.push(this.pendingUndoSnapshot);
      this.hasUnsavedChanges = true;

      // Capture existing ponds before recalculating so breached basins spill out into live flowing streams!
      const prevBasins = this.waterSystem.exportBasins();
      const pondsChanged = this.waterSystem.recalculateAllBasins(this.deformer);
      if (pondsChanged) {
        const remainingIds = new Set(this.waterSystem.basins.map((b) => b.id));
        for (const oldB of prevBasins) {
          if (!remainingIds.has(oldB.id)) {
            this.waterSim.hydrateArea(oldB.seedX, oldB.seedZ, oldB.surfaceY, 5.5, this.deformer);
          }
        }
        this.notifyStatus('Pond rim breached—water is flowing out along your new channel!');
      }

      this.syncPondWaterMesh(this.waterSystem, this.deformer);
      this.syncFlowWater(this.waterSim, this.waterSystem, this.deformer);
      this.syncMeadowDeform(this.deformer, this.waterSystem, this.buildingExclusions);
      this.syncWaterDeform(this.deformer);
      this.regroundAllStructures();
      this.rescueWalkerIfNeeded(false);
      this.emitWorldStats();
    }

    this.pendingUndoSnapshot = null;
    this.sculptStrokeChanged = false;
  }

  private placeWaterSpringAtScreenPoint(clientX: number, clientY: number): void {
    const pt = this.raycastTerrainAtScreenPoint(clientX, clientY);
    if (!pt) return;

    const before = this.captureUndoSnapshot();
    const res = this.waterSim.addSpring(pt.x, pt.z, this.deformer, 2.4);
    if (!res.ok) {
      this.notifyStatus(res.message);
      return;
    }

    this.undoStack.push(before);
    this.hasUnsavedChanges = true;
    this.syncFlowWater(this.waterSim, this.waterSystem, this.deformer);
    this.emitWorldStats();
    this.notifyStatus(res.message);
  }

  private fillWaterAtScreenPoint(clientX: number, clientY: number): void {
    const pt = this.raycastTerrainAtScreenPoint(clientX, clientY);
    if (!pt) return;

    const before = this.captureUndoSnapshot();
    const result = this.waterSystem.fillBasinAt(this.deformer, pt.x, pt.z);
    if (!result.ok) {
      this.notifyStatus(result.message);
      return;
    }

    this.undoStack.push(before);
    this.hasUnsavedChanges = true;
    this.syncPondWaterMesh(this.waterSystem, this.deformer);
    this.syncFlowWater(this.waterSim, this.waterSystem, this.deformer);
    this.syncMeadowDeform(this.deformer, this.waterSystem, this.buildingExclusions);
    this.rescueWalkerIfNeeded(true);
    this.emitWorldStats();
    this.notifyStatus(result.message);
  }

  private drainWaterAtScreenPoint(clientX: number, clientY: number): void {
    const pt = this.raycastTerrainAtScreenPoint(clientX, clientY);
    if (!pt) return;

    const before = this.captureUndoSnapshot();
    const drainRadius = Math.max(4.0, this.state.brushRadius);
    const drainedPond = this.waterSystem.drainAt(pt.x, pt.z, drainRadius);
    const drainedFlow = this.waterSim.drainAt(pt.x, pt.z, drainRadius);
    if (!drainedPond && !drainedFlow) {
      this.notifyStatus('No water pond, stream, or spring found here to drain.');
      return;
    }

    this.undoStack.push(before);
    this.hasUnsavedChanges = true;
    this.syncPondWaterMesh(this.waterSystem, this.deformer);
    this.syncFlowWater(this.waterSim, this.waterSystem, this.deformer);
    this.syncMeadowDeform(this.deformer, this.waterSystem, this.buildingExclusions);
    this.emitWorldStats();
    this.notifyStatus(drainedFlow && drainedPond ? 'Drained pond & flowing water.' : drainedFlow ? 'Drained water stream & spring.' : 'Drained enclosed pond.');
  }

  // --- Ghost Building & Two-Point Stone Bridge Preview System ---

  private hideBuildPreviews(): void {
    if (this.ghostGroup) this.ghostGroup.visible = false;
    if (this.bridgeGhost) this.bridgeGhost.group.visible = false;
    this.bridgeAnchorMarker.visible = this.bridgeAnchor !== null;
  }

  private disposeBuildingGhost(): void {
    if (!this.ghostGroup) return;
    this.previewGroup.remove(this.ghostGroup);
    this.disposeObjectTree(this.ghostGroup);
    this.ghostGroup = null;
  }

  private disposeBridgeGhost(): void {
    if (!this.bridgeGhost) return;
    this.previewGroup.remove(this.bridgeGhost.group);
    this.disposeObjectTree(this.bridgeGhost.group);
    this.bridgeGhost = null;
  }

  private ensureBuildingGhost(valid: boolean): void {
    const choice = this.state.buildChoice;
    if (choice === 'bridge') return;

    const key = `${choice}-${this.buildPreviewSeed}-${valid ? 'ok' : 'bad'}`;
    if (this.ghostGroup && this.ghostBuildChoiceKey === key) return;

    this.disposeBuildingGhost();
    const forced = choice === 'random' ? undefined : (choice as HouseArchetype);
    const spec = generateHouseSpec(this.buildPreviewSeed, forced);
    this.ghostSpec = spec;
    const built = buildStylizedHouse(spec, this.uniforms);

    const ghostMat = new THREE.MeshBasicMaterial({
      color: valid ? 0x34d399 : 0xfb7185,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    built.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        const prev = mesh.material;
        if (Array.isArray(prev)) prev.forEach((m) => m.dispose());
        else if (prev) prev.dispose();
        mesh.material = ghostMat;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
      }
    });

    this.ghostGroup = built.group;
    this.ghostGroup.userData.footprintRadius = built.footprintRadius;
    this.ghostGroup.userData.doorLocalOffset = built.doorLocalOffset.clone();
    this.ghostValid = valid;
    this.ghostBuildChoiceKey = key;
    this.previewGroup.add(this.ghostGroup);
  }

  private updateBuildPreviewAt(pt: THREE.Vector3): void {
    if (this.state.buildChoice === 'bridge') {
      if (this.ghostGroup) this.ghostGroup.visible = false;

      if (!this.bridgeAnchor) {
        const sy = this.deformer.heightAt(pt.x, pt.z);
        this.bridgeAnchorMarker.position.set(pt.x, sy + 0.55, pt.z);
        this.bridgeAnchorMarker.visible = true;
        const okBank = sy >= WATER_LEVEL - 0.6;
        (this.bridgeAnchorMarker.material as THREE.MeshBasicMaterial).color.setHex(
          okBank ? 0x34d399 : 0xfb7185
        );
        if (this.bridgeGhost) this.bridgeGhost.group.visible = false;
        return;
      }

      // Stretching live arched bridge preview from Bank A -> hovered Bank B
      const ax = this.bridgeAnchor.x;
      const az = this.bridgeAnchor.z;
      const ay = this.deformer.heightAt(ax, az);
      this.bridgeAnchorMarker.position.set(ax, ay + 0.55, az);
      this.bridgeAnchorMarker.visible = true;

      const check = this.collider.validateBridgePlacement(ax, az, pt.x, pt.z, this.deformer);
      const ey = this.deformer.heightAt(pt.x, pt.z);
      const span = Math.max(4.0, check.span);
      const archHeight = Math.min(3.8, Math.max(1.35, span * 0.22));
      const previewRec: SavedBridgeRecord = {
        kind: 'bridge',
        id: 'ghost-bridge',
        seed: this.buildPreviewSeed,
        startX: ax,
        startZ: az,
        endX: pt.x,
        endZ: pt.z,
        archHeight,
        deckWidth: 2.8,
      };
      this.disposeBridgeGhost();
      this.bridgeGhost = buildStoneBridge(
        previewRec,
        ay,
        ey,
        this.uniforms,
        check.valid ? 'valid' : 'invalid'
      );
      this.previewGroup.add(this.bridgeGhost.group);
      return;
    }

    // Building ghost preview
    if (this.bridgeGhost) this.bridgeGhost.group.visible = false;
    this.bridgeAnchorMarker.visible = false;

    const previewRadius = this.ghostGroup?.userData.footprintRadius ?? 3.4;
    const validation = this.collider.validateBuildingPlacement(
      pt.x,
      pt.z,
      previewRadius,
      this.deformer,
      this.waterSystem
    );
    this.ensureBuildingGhost(validation.valid);
    if (this.ghostGroup) {
      const groundY = this.deformer.heightAt(pt.x, pt.z);
      this.ghostGroup.position.set(pt.x, groundY - 0.12, pt.z);
      this.ghostGroup.rotation.y = this.buildRotationY;
      this.ghostGroup.visible = true;
    }
  }

  private handleBuildClickAtScreenPoint(clientX: number, clientY: number): void {
    const pt = this.raycastTerrainAtScreenPoint(clientX, clientY);
    if (!pt) return;

    const totalCount = this.placedBuildings.length + this.placedBridges.length;
    if (totalCount >= MAX_SAVED_STRUCTURES) {
      this.notifyStatus(`Village structure limit reached (${MAX_SAVED_STRUCTURES}). Remove one first.`);
      return;
    }

    // 2-Endpoint Stone Bridge Placement
    if (this.state.buildChoice === 'bridge') {
      if (!this.bridgeAnchor) {
        const sy = this.deformer.heightAt(pt.x, pt.z);
        if (sy < WATER_LEVEL - 0.6) {
          this.notifyStatus('Anchor the bridge start on dry ground above the sea.');
          return;
        }
        this.bridgeAnchor = { x: pt.x, z: pt.z };
        this.bridgeAnchorMarker.position.set(pt.x, sy + 0.55, pt.z);
        this.bridgeAnchorMarker.visible = true;
        this.emitWorldStats();
        this.notifyStatus('Bridge start anchored—click the opposite bank (5–22m away).');
        return;
      }

      const ax = this.bridgeAnchor.x;
      const az = this.bridgeAnchor.z;
      const check = this.collider.validateBridgePlacement(ax, az, pt.x, pt.z, this.deformer);
      if (!check.valid) {
        this.notifyStatus(check.reason ?? 'Cannot place bridge here.');
        return;
      }

      const before = this.captureUndoSnapshot();
      this.undoStack.push(before);
      this.structureCounter += 1;

      const ay = this.deformer.heightAt(ax, az);
      const ey = this.deformer.heightAt(pt.x, pt.z);
      const archHeight = Math.min(3.8, Math.max(1.35, check.span * 0.22));
      const rec: SavedBridgeRecord = {
        kind: 'bridge',
        id: `bridge-${this.structureCounter}-${Date.now()}`,
        seed: this.buildPreviewSeed,
        startX: ax,
        startZ: az,
        endX: pt.x,
        endZ: pt.z,
        archHeight,
        deckWidth: 2.8,
      };
      const builtBr = buildStoneBridge(rec, ay, ey, this.uniforms);
      this.tagStructureId(builtBr.group, rec.id);
      this.villageGroup.add(builtBr.group);
      this.placedBridges.push(builtBr);

      // Paint short dirt approaches on both banks
      this.deformer.paintSurfaceCircle(ax, az, 1.8, 'path', 0.85);
      this.deformer.paintSurfaceCircle(pt.x, pt.z, 1.8, 'path', 0.85);

      this.bridgeAnchor = null;
      this.bridgeAnchorMarker.visible = false;
      this.disposeBridgeGhost();
      this.buildPreviewSeed += 79;
      this.hasUnsavedChanges = true;

      this.spawnDirtBurst(ax, ay + 0.2, az, 10, 0.85);
      this.spawnDirtBurst(pt.x, ey + 0.2, pt.z, 10, 0.85);
      this.syncAllTerrainAndWater(null, true);
      this.emitWorldStats();
      this.notifyStatus(`Built arched Stone Bridge (${check.span.toFixed(1)}m span).`);
      return;
    }

    // Building Placement (Auto-Flatten Pad + Auto-Connect Footpath + Pond Rim Check)
    this.ensureBuildingGhost(true);
    const spec =
      this.ghostSpec ??
      generateHouseSpec(
        this.buildPreviewSeed,
        this.state.buildChoice === 'random' ? undefined : (this.state.buildChoice as HouseArchetype)
      );

    const tempBuilt = buildStylizedHouse(spec, this.uniforms);
    const validation = this.collider.validateBuildingPlacement(
      pt.x,
      pt.z,
      tempBuilt.footprintRadius,
      this.deformer,
      this.waterSystem
    );
    if (!validation.valid) {
      this.disposeObjectTree(tempBuilt.group);
      this.notifyStatus(validation.reason ?? 'Cannot build here.');
      return;
    }

    const before = this.captureUndoSnapshot();
    this.undoStack.push(before);
    this.structureCounter += 1;

    // 1. Auto-flatten smooth terrace pad beneath building footprint
    const padDirty = this.deformer.flattenPad(
      pt.x,
      pt.z,
      tempBuilt.footprintRadius * 0.92,
      tempBuilt.footprintRadius + 2.6
    );

    // 2. Auto-connect organic dirt footpath from doorstep to nearest trail
    const sinR = Math.sin(this.buildRotationY);
    const cosR = Math.cos(this.buildRotationY);
    const doorOffset = tempBuilt.doorLocalOffset;
    const doorX = pt.x + doorOffset.x * cosR + doorOffset.z * sinR;
    const doorZ = pt.z - doorOffset.x * sinR + doorOffset.z * cosR;
    this.deformer.paintFootpathToTrail(doorX, doorZ, sinR, cosR);

    const groundY = this.deformer.heightAt(pt.x, pt.z);
    const rec: SavedBuildingRecord = {
      kind: 'building',
      id: `bldg-${this.structureCounter}-${Date.now()}`,
      archetype: spec.archetype,
      seed: spec.seed,
      x: pt.x,
      z: pt.z,
      rotationY: this.buildRotationY,
      scale: spec.scale,
      isPlot: false,
    };
    tempBuilt.group.position.set(pt.x, groundY - 0.12, pt.z);
    tempBuilt.group.rotation.y = this.buildRotationY;
    this.tagStructureId(tempBuilt.group, rec.id);
    this.villageGroup.add(tempBuilt.group);
    this.placedBuildings.push({ record: rec, built: tempBuilt });

    // 3. Re-evaluate ponds in case pad flattening breached an adjacent rim
    this.waterSystem.recalculateAllBasins(this.deformer);

    this.hasUnsavedChanges = true;
    this.buildPreviewSeed += 137;
    this.disposeBuildingGhost();
    this.syncAllTerrainAndWater(padDirty, true);
    this.rescueWalkerIfNeeded(true);
    this.spawnDirtBurst(pt.x, groundY + 0.25, pt.z, 16, 0.9);
    this.emitWorldStats();
    this.notifyStatus(`Built stylized ${spec.archetype} with leveled pad & footpath.`);
  }

  // --- Remove Tool Hover & Click ---

  private raycastVillageStructure(clientX: number, clientY: number): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    _pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    _raycaster.setFromCamera(_pointerNdc, this.camera);

    const hits = _raycaster.intersectObject(this.villageGroup, true);
    for (const h of hits) {
      const id = h.object.userData?.structureId as string | undefined;
      if (id) return id;
    }
    return null;
  }

  private updateRemoveHoverAt(clientX: number, clientY: number): void {
    const id = this.raycastVillageStructure(clientX, clientY);
    this.hoveredRemoveId = id;
    if (!id) {
      this.removeRing.visible = false;
      return;
    }

    const bldg = this.placedBuildings.find((b) => b.record.id === id);
    if (bldg) {
      const y = this.deformer.heightAt(bldg.record.x, bldg.record.z);
      this.removeRing.position.set(bldg.record.x, y + 0.22, bldg.record.z);
      const scale = Math.max(0.85, bldg.built.footprintRadius / 3.0);
      this.removeRing.scale.set(scale, 1, scale);
      this.removeRing.visible = true;
      return;
    }

    const br = this.placedBridges.find((b) => b.record.id === id);
    if (br) {
      const mx = (br.record.startX + br.record.endX) * 0.5;
      const mz = (br.record.startZ + br.record.endZ) * 0.5;
      const my = (br.collider.startY + br.collider.endY) * 0.5 + br.record.archHeight * 0.6;
      this.removeRing.position.set(mx, my + 0.25, mz);
      this.removeRing.scale.set(1.1, 1, 1.1);
      this.removeRing.visible = true;
    }
  }

  private removeStructureAtScreenPoint(clientX: number, clientY: number): void {
    const id = this.raycastVillageStructure(clientX, clientY) ?? this.hoveredRemoveId;
    if (!id) return;

    const bIdx = this.placedBuildings.findIndex((b) => b.record.id === id);
    if (bIdx >= 0) {
      const before = this.captureUndoSnapshot();
      this.undoStack.push(before);
      const [removed] = this.placedBuildings.splice(bIdx, 1);
      this.villageGroup.remove(removed.built.group);
      this.disposeObjectTree(removed.built.group);
      this.removeRing.visible = false;
      this.hoveredRemoveId = null;
      this.hasUnsavedChanges = true;
      this.syncCollidersAndSmoke();
      this.emitWorldStats();
      this.notifyStatus(`Removed ${removed.record.archetype} (terrain pad preserved—Undo to restore).`);
      return;
    }

    const brIdx = this.placedBridges.findIndex((b) => b.record.id === id);
    if (brIdx >= 0) {
      const before = this.captureUndoSnapshot();
      this.undoStack.push(before);
      const [removed] = this.placedBridges.splice(brIdx, 1);
      this.villageGroup.remove(removed.group);
      this.disposeObjectTree(removed.group);
      this.removeRing.visible = false;
      this.hoveredRemoveId = null;
      this.hasUnsavedChanges = true;
      this.syncCollidersAndSmoke();
      this.emitWorldStats();
      this.notifyStatus('Removed Stone Bridge (Undo to restore).');
    }
  }

  private rescueWalkerIfNeeded(notifyIfRescued: boolean): void {
    if (this.state.navigationMode !== 'walk') return;
    const footY = this.walkState.y - WALK_EYE_HEIGHT;
    const rescued = this.collider.rescueStuckWalker(
      this.walkState.x,
      footY,
      this.walkState.z,
      WALK_EYE_HEIGHT,
      this.deformer,
      this.waterSystem
    );
    if (rescued.rescued) {
      this.walkState.x = rescued.x;
      this.walkState.z = rescued.z;
      this.walkState.y = rescued.footY + WALK_EYE_HEIGHT;
      this.character.group.position.set(rescued.x, rescued.footY, rescued.z);
      if (notifyIfRescued) {
        this.notifyStatus('Moved character onto nearby dry ground.');
      }
    }
  }

  // --- Public Engine APIs ---

  public undo(): void {
    const current = this.captureUndoSnapshot();
    const prev = this.undoStack.undo(current);
    if (!prev) return;
    this.hasUnsavedChanges = true;
    this.applyUndoSnapshot(prev);
    this.notifyStatus('Undid last world edit.');
  }

  public redo(): void {
    const current = this.captureUndoSnapshot();
    const next = this.undoStack.redo(current);
    if (!next) return;
    this.hasUnsavedChanges = true;
    this.applyUndoSnapshot(next);
    this.notifyStatus('Redid world edit.');
  }

  public rotateBuildPreview(deltaRad: number): void {
    this.buildRotationY += deltaRad;
    if (this.ghostGroup) {
      this.ghostGroup.rotation.y = this.buildRotationY;
    }
  }

  public shuffleBuildPreview(): void {
    this.buildPreviewSeed += 137;
    this.disposeBuildingGhost();
    if (this.state.tool === 'build' && this.lastHoverWorldPos) {
      this.updateBuildPreviewAt(this.lastHoverWorldPos);
    }
  }

  public cancelBridgeStart(): void {
    if (!this.bridgeAnchor) return;
    this.bridgeAnchor = null;
    this.bridgeAnchorMarker.visible = false;
    this.disposeBridgeGhost();
    this.emitWorldStats();
    this.notifyStatus('Cancelled bridge anchor.');
  }

  private snapThirdPersonCamera(): void {
    const pose = computeThirdPersonCamera(this.walkState, (x, z) => this.deformer.heightAt(x, z));
    this.thirdPersonCamPos.set(pose.camX, pose.camY, pose.camZ);
    this.thirdPersonLookTarget.set(pose.lookX, pose.lookY, pose.lookZ);
    this.thirdPersonCamInit = true;
    this.camera.position.copy(this.thirdPersonCamPos);
    this.camera.lookAt(this.thirdPersonLookTarget);
  }

  public unstuckWalker(): void {
    const safeX = -0.2;
    const safeZ = 14.5;
    const footY = Math.max(WATER_LEVEL + 0.5, this.deformer.heightAt(safeX, safeZ));
    this.walkState.x = safeX;
    this.walkState.z = safeZ;
    this.walkState.y = footY + WALK_EYE_HEIGHT;
    this.walkState.bobPhase = 0;
    this.character.group.position.set(safeX, footY, safeZ);
    if (this.state.navigationMode === 'walk') {
      this.snapThirdPersonCamera();
    }
    this.notifyStatus('Returned to the meadow trail.');
  }

  public randomizeVillage(): void {
    const before = this.captureUndoSnapshot();
    this.undoStack.push(before);
    this.villageSeed += 97;
    this.populateVillagePlots(false, true);
    this.rescueWalkerIfNeeded(false);
    this.emitWorldStats();
    this.notifyStatus('Randomized village buildings.');
  }

  public resetTerrain(): void {
    const before = this.captureUndoSnapshot();
    this.undoStack.push(before);
    this.deformer.reset();
    this.waterSystem.clear();
    this.waterSim.clear();
    this.hasUnsavedChanges = true;
    this.syncAllTerrainAndWater(null, true);
    this.rescueWalkerIfNeeded(false);
    this.emitWorldStats();
    this.notifyStatus('Reset terrain, ponds, and flowing water.');
  }

  public createSnapshot(name: string): VillageSnapshotV1 {
    const structures: SavedStructureRecord[] = [
      ...this.placedBuildings.map((b) => ({ ...b.record })),
      ...this.placedBridges.map((br) => ({ ...br.record })),
    ];
    const springs = this.waterSim.exportSprings();
    const snapshot: VillageSnapshotV1 = {
      schemaVersion: VILLAGE_SCHEMA_VERSION,
      id: `village-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: name.trim() || 'My Kaze no Oka',
      savedAt: new Date().toISOString(),
      mood: this.state.mood,
      villageSeed: this.villageSeed,
      structures,
      terrain: compressTerrainState(this.deformer),
      waterBasins: this.waterSystem.exportBasins(),
      waterSprings: springs.length > 0 ? springs : undefined,
    };
    this.hasUnsavedChanges = false;
    this.emitWorldStats();
    return snapshot;
  }

  public loadSnapshot(snapshot: VillageSnapshotV1): boolean {
    const decoded = decompressTerrainState(snapshot.terrain, this.deformer.segments, PAINT_TEX_SIZE);
    if (!decoded) {
      this.notifyStatus('Could not decode saved terrain data.');
      return false;
    }

    this.cancelBridgeStart();
    this.deformer.restoreState(decoded);
    this.villageSeed = snapshot.villageSeed;
    this.rebuildStructuresFromRecords(snapshot.structures);
    this.waterSystem.restoreBasins(this.deformer, snapshot.waterBasins);
    this.waterSim.clear();
    if (snapshot.waterSprings && snapshot.waterSprings.length > 0) {
      this.waterSim.restoreSprings(snapshot.waterSprings, this.deformer);
    }
    this.undoStack.clear();
    this.hasUnsavedChanges = false;
    this.syncAllTerrainAndWater(null, true);
    this.rescueWalkerIfNeeded(false);
    this.emitWorldStats();
    this.notifyStatus(`Loaded "${snapshot.name}".`);
    return true;
  }

  public updateState(next: Partial<ShowcaseStateSnapshot>): void {
    const prevCamera = this.state.cameraPreset;
    const prevNav = this.state.navigationMode;
    const prevAudio = this.state.audioEnabled;
    const prevTool = this.state.tool;
    const prevSculpt = this.state.sculptMode;
    const prevBuildChoice = this.state.buildChoice;

    this.state = {
      ...this.state,
      ...next,
      shader: next.shader ? { ...this.state.shader, ...next.shader } : this.state.shader,
    };

    if (
      (next.tool && next.tool !== prevTool) ||
      (next.sculptMode && next.sculptMode !== prevSculpt) ||
      (next.navigationMode && next.navigationMode !== prevNav)
    ) {
      if (this.state.tool !== 'build' && this.bridgeAnchor) {
        this.cancelBridgeStart();
      }
      this.updateInteractionModeControls();
    }

    if (next.buildChoice && next.buildChoice !== prevBuildChoice) {
      if (next.buildChoice !== 'bridge' && this.bridgeAnchor) {
        this.cancelBridgeStart();
      }
      this.disposeBuildingGhost();
      this.disposeBridgeGhost();
      if (this.state.tool === 'build' && this.lastHoverWorldPos) {
        this.updateBuildPreviewAt(this.lastHoverWorldPos);
      }
    }

    // Switch cleanly between Orbit Mode and 3rd-Person POV Mode
    if (next.navigationMode && next.navigationMode !== prevNav) {
      if (next.navigationMode === 'walk') {
        this.controls.enabled = false;
        this.cameraTransitionActive = false;
        // Keep Flower Blouse Girl where she currently stands, ensure grounded & dry!
        const footY = this.deformer.heightAt(this.walkState.x, this.walkState.z);
        this.walkState.y = footY + WALK_EYE_HEIGHT;
        this.rescueWalkerIfNeeded(false);
        this.snapThirdPersonCamera();
      } else {
        this.controls.enabled = true;
        this.updateInteractionModeControls();
        const cam =
          CAMERA_PRESETS.find((c) => c.id === this.state.cameraPreset) ?? CAMERA_PRESETS[0];
        _targetCamPos.set(...cam.position);
        _targetLookAt.set(...cam.target);
        this.cameraTransitionActive = true;
      }
    }

    if (
      next.cameraPreset &&
      next.cameraPreset !== prevCamera &&
      this.state.navigationMode === 'orbit'
    ) {
      const cam = CAMERA_PRESETS.find((c) => c.id === next.cameraPreset);
      if (cam) {
        _targetCamPos.set(...cam.position);
        _targetLookAt.set(...cam.target);
        this.cameraTransitionActive = true;
      }
    }

    if (next.audioEnabled !== undefined && next.audioEnabled !== prevAudio) {
      this.audio.setEnabled(next.audioEnabled);
    }
  }

  private applyAtmosphereTarget(blend: number): void {
    const preset = LIGHTING_PRESETS[this.state.mood];
    const dir = sunDirectionFromAngles(this.state.sunElevation, preset.sunAzimuthDeg);

    _sunVec.set(dir.x, dir.y, dir.z);
    this.uniforms.uSunDir.value.lerp(_sunVec, blend).normalize();
    this.sunLight.position.copy(this.uniforms.uSunDir.value).multiplyScalar(62);

    // Smooth low-sun atmospheric curve: when Sun Elevation drops below 22°, warm the sky/sun
    // and lift hemisphere fill & window/lighthouse glow so the world stays luminous — NEVER black!
    const lowSunWarmth = THREE.MathUtils.clamp((22 - this.state.sunElevation) / 18, 0, 1);
    const noonLowBoost =
      this.state.mood === 'noon' ? lowSunWarmth : this.state.mood === 'storm' ? lowSunWarmth * 0.35 : 0;
    this.uniforms.uLowSunWarmth.value = THREE.MathUtils.lerp(
      this.uniforms.uLowSunWarmth.value,
      lowSunWarmth,
      blend
    );

    const lerpUniformColor = (target: THREE.Color, hex: string, warmHex?: string, warmAmt = 0) => {
      _tmpColor.set(hex);
      if (warmHex && warmAmt > 0.001) {
        const wCol = new THREE.Color(warmHex);
        _tmpColor.lerp(wCol, warmAmt);
      }
      target.lerp(_tmpColor, blend);
    };

    lerpUniformColor(this.uniforms.uSunColor.value, preset.sunColor, '#ffba73', noonLowBoost * 0.72);
    lerpUniformColor(this.uniforms.uSkyZenith.value, preset.skyZenith, '#294085', noonLowBoost * 0.58);
    lerpUniformColor(this.uniforms.uSkyMid.value, preset.skyMid, '#7a75b8', noonLowBoost * 0.52);
    lerpUniformColor(this.uniforms.uSkyHorizon.value, preset.skyHorizon, '#ffc994', noonLowBoost * 0.78);
    lerpUniformColor(this.uniforms.uFogColor.value, preset.fogColor, '#edb898', noonLowBoost * 0.65);
    lerpUniformColor(this.uniforms.uCloudLight.value, preset.cloudLightColor, '#ffe6cc', noonLowBoost * 0.65);
    lerpUniformColor(this.uniforms.uCloudShadow.value, preset.cloudShadowColor, '#9982ba', noonLowBoost * 0.45);
    lerpUniformColor(this.uniforms.uShadowTint.value, preset.shadowTint, '#634b8f', lowSunWarmth * 0.35);
    lerpUniformColor(this.uniforms.uGrassSunTint.value, preset.grassSunTint, '#ebd062', noonLowBoost * 0.48);
    lerpUniformColor(this.uniforms.uGrassShadowTint.value, preset.grassShadowTint, '#4d4885', lowSunWarmth * 0.35);
    lerpUniformColor(this.uniforms.uWaterShallow.value, preset.waterShallow, '#62c8c2', noonLowBoost * 0.35);
    lerpUniformColor(this.uniforms.uWaterDeep.value, preset.waterDeep, '#2d4c8f', noonLowBoost * 0.35);

    this.sunLight.color.copy(this.uniforms.uSunColor.value);
    const targetSunInt = preset.sunIntensity * (1.0 + lowSunWarmth * 0.14);
    this.sunLight.intensity = THREE.MathUtils.lerp(
      this.sunLight.intensity,
      targetSunInt,
      blend
    );

    _tmpColor.set(preset.hemiSkyColor);
    if (noonLowBoost > 0.01) _tmpColor.lerp(new THREE.Color('#ffbe99'), noonLowBoost * 0.55);
    this.hemiLight.color.lerp(_tmpColor, blend);
    _tmpColor.set(preset.hemiGroundColor);
    this.hemiLight.groundColor.lerp(_tmpColor, blend);
    const targetHemiInt = preset.hemiIntensity + lowSunWarmth * 0.32;
    this.hemiLight.intensity = THREE.MathUtils.lerp(
      this.hemiLight.intensity,
      targetHemiInt,
      blend
    );

    this.fog.color.copy(this.uniforms.uFogColor.value);
    this.fog.density = THREE.MathUtils.lerp(this.fog.density, preset.fogDensity, blend);
    this.uniforms.uFogDensity.value = this.fog.density;

    const targetWindowGlow = Math.max(preset.windowGlow, lowSunWarmth * 0.85);
    this.uniforms.uWindowGlow.value = THREE.MathUtils.lerp(
      this.uniforms.uWindowGlow.value,
      targetWindowGlow,
      blend
    );
    this.uniforms.uWetness.value = THREE.MathUtils.lerp(
      this.uniforms.uWetness.value,
      preset.wetness,
      blend
    );
    this.uniforms.uSunbeamOpacity.value = THREE.MathUtils.lerp(
      this.uniforms.uSunbeamOpacity.value,
      Math.max(preset.sunbeamOpacity, noonLowBoost * 0.72),
      blend
    );
    this.uniforms.uMistOpacity.value = THREE.MathUtils.lerp(
      this.uniforms.uMistOpacity.value,
      preset.mistOpacity,
      blend
    );
    this.rainOpacityCurrent = THREE.MathUtils.lerp(
      this.rainOpacityCurrent,
      preset.rainOpacity,
      blend
    );

    this.uniforms.uWindStrength.value = THREE.MathUtils.lerp(
      this.uniforms.uWindStrength.value,
      this.state.windStrength,
      blend
    );
    this.uniforms.uCelBands.value = this.state.shader.celBands;
    this.uniforms.uOutlineStrength.value = this.state.shader.outlineStrength;
    this.uniforms.uCloudShadowDepth.value = this.state.shader.cloudShadowDepth;
    this.uniforms.uBrushDetail.value = this.state.shader.brushDetail;
    this.uniforms.uDebugMode.value = SHADER_DEBUG_INDEX[this.state.shader.debugMode];
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (status === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = (): void => {
    if (this.disposed) return;

    const now = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (now - this.lastTimestamp) / 1000));
    this.lastTimestamp = now;
    this.elapsed += dt;

    this.uniforms.uTime.value = this.elapsed;

    const blend = 1 - Math.exp(-3.6 * dt);
    this.applyAtmosphereTarget(blend);

    const preset = LIGHTING_PRESETS[this.state.mood];
    this.uniforms.uLightningFlash.value = 0;
    this.uniforms.uSheetLightningFlash.value = 0;
    const lowSunComp = this.uniforms.uLowSunWarmth.value * 0.03;
    this.renderer.toneMappingExposure = preset.exposure + lowSunComp;

    // Step live shallow-water flow simulation whenever active streams or springs exist
    if (this.waterSim.hasActiveWater) {
      this.waterSim.step(dt, this.deformer);
      this.syncFlowWater(this.waterSim, this.waterSystem, this.deformer);
      this.updateSpringMarkers(this.elapsed);
    }

    const wind = this.uniforms.uWindStrength.value;

    // Camera & Sprite-Stacked Character Update: 3rd-Person POV Mode OR Free Orbit Mode
    if (this.state.navigationMode === 'walk') {
      if (this.turnLeft) this.walkState.yaw += 1.75 * dt;
      if (this.turnRight) this.walkState.yaw -= 1.75 * dt;
      this.walkState = stepWalkState(
        this.walkState,
        this.walkInput,
        dt,
        (x, z) => this.deformer.heightAt(x, z),
        {
          collider: this.collider,
          deformer: this.deformer,
          waterSystem: this.waterSystem,
        }
      );

      const footY = this.walkState.y - WALK_EYE_HEIGHT;
      this.character.group.position.set(this.walkState.x, footY, this.walkState.z);
      this.character.group.rotation.y = this.walkState.facingYaw;
      this.character.update(
        this.elapsed,
        dt,
        this.walkState.speed,
        wind,
        Boolean(this.walkInput.sprint)
      );

      const pose = computeThirdPersonCamera(this.walkState, (x, z) => this.deformer.heightAt(x, z));
      if (!this.thirdPersonCamInit) {
        this.thirdPersonCamPos.set(pose.camX, pose.camY, pose.camZ);
        this.thirdPersonLookTarget.set(pose.lookX, pose.lookY, pose.lookZ);
        this.thirdPersonCamInit = true;
      } else {
        const camFollow = 1 - Math.exp(-11.5 * dt);
        _targetCamPos.set(pose.camX, pose.camY, pose.camZ);
        _targetLookAt.set(pose.lookX, pose.lookY, pose.lookZ);
        this.thirdPersonCamPos.lerp(_targetCamPos, camFollow);
        this.thirdPersonLookTarget.lerp(_targetLookAt, camFollow);
      }
      this.camera.position.copy(this.thirdPersonCamPos);
      this.camera.lookAt(this.thirdPersonLookTarget);
    } else {
      // Keep Flower Blouse Girl gently idling & grounded in the village even in free Orbit mode!
      const footY = this.deformer.heightAt(this.walkState.x, this.walkState.z);
      this.character.group.position.set(this.walkState.x, footY, this.walkState.z);
      this.character.group.rotation.y = this.walkState.facingYaw;
      this.character.update(this.elapsed, dt, 0, wind, false);

      if (this.cameraTransitionActive) {
        const camLerp = 1 - Math.exp(-4.5 * dt);
        this.camera.position.lerp(_targetCamPos, camLerp);
        this.controls.target.lerp(_targetLookAt, camLerp);
        if (
          this.camera.position.distanceToSquared(_targetCamPos) < 0.04 &&
          this.controls.target.distanceToSquared(_targetLookAt) < 0.04
        ) {
          this.camera.position.copy(_targetCamPos);
          this.controls.target.copy(_targetLookAt);
          this.cameraTransitionActive = false;
        }
      }
      this.controls.update();
    }

    this.updateClock(this.elapsed);
    this.updateProps(this.elapsed, wind);
    this.updateLivingWorld(this.elapsed, dt, wind);
    this.updateAtmosphere(this.elapsed, dt, wind, this.rainOpacityCurrent);
    for (const item of this.placedBuildings) {
      item.built.update(this.elapsed, dt, wind);
    }
    this.smokeSystem.update(this.elapsed, dt, wind);
    this.updateDirtParticles(dt);
    this.audio.updateWind(wind);

    if (this.composer && this.state.shader.debugMode === 'final') {
      if (this.bloomPass) {
        this.bloomPass.strength = 0.11;
      }
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = window.requestAnimationFrame(this.tick);
    }
  };

  public dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.composer?.dispose();
    this.character.dispose();
    this.audio.dispose();

    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.renderer.domElement.removeEventListener('contextmenu', this.handleContextMenu);
    this.renderer.domElement.removeEventListener('wheel', this.handleWheel);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);

    this.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) {
        (obj as THREE.Mesh).geometry.dispose();
      }
      const mat = (obj as THREE.Mesh).material;
      if (Array.isArray(mat)) {
        mat.forEach((m) => m.dispose());
      } else if (mat) {
        mat.dispose();
      }
    });

    this.scene.environment?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

export { DEFAULT_SHADER_SETTINGS };

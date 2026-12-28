export type LightingMood = 'noon' | 'golden' | 'twilight' | 'storm';
export type CameraPresetId = 'overlook' | 'clockhouse' | 'oak' | 'cove' | 'stormSky';
export type NavigationMode = 'orbit' | 'walk';
export type InteractionTool = 'explore' | 'sculpt' | 'build' | 'remove';
export type BuildCatalogChoice =
  | 'random'
  | 'tavern'
  | 'windmill'
  | 'cottage'
  | 'bakery'
  | 'lighthouse'
  | 'bridge';
export type ShaderDebugMode = 'final' | 'lighting' | 'cel' | 'normals';

export const SHADER_DEBUG_INDEX: Record<ShaderDebugMode, number> = {
  final: 0,
  lighting: 1,
  cel: 2,
  normals: 3,
};

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export interface LightingPresetConfig {
  id: LightingMood;
  label: string;
  sunElevationDeg: number;
  sunAzimuthDeg: number;
  sunColor: string;
  sunIntensity: number;
  hemiSkyColor: string;
  hemiGroundColor: string;
  hemiIntensity: number;
  skyZenith: string;
  skyMid: string;
  skyHorizon: string;
  fogColor: string;
  fogDensity: number;
  cloudLightColor: string;
  cloudShadowColor: string;
  shadowTint: string;
  grassSunTint: string;
  grassShadowTint: string;
  waterShallow: string;
  waterDeep: string;
  windowGlow: number;
  rainOpacity: number;
  wetness: number;
  sunbeamOpacity: number;
  mistOpacity: number;
  defaultWind: number;
  defaultCloudShadow: number;
  autoLightningInterval: number; // 0 = off by default
  exposure: number;
}

export interface CameraPresetConfig {
  id: CameraPresetId;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
}

export interface ShaderSettings {
  celBands: number;
  outlineStrength: number;
  cloudShadowDepth: number;
  brushDetail: number;
  debugMode: ShaderDebugMode;
}

export const DEFAULT_SHADER_SETTINGS: ShaderSettings = {
  celBands: 4,
  outlineStrength: 0.52,
  cloudShadowDepth: 0.54,
  brushDetail: 0.75,
  debugMode: 'final',
};

export const LIGHTING_PRESETS: Record<LightingMood, LightingPresetConfig> = {
  noon: {
    id: 'noon',
    label: 'Summer Noon',
    sunElevationDeg: 52,
    sunAzimuthDeg: 38,
    sunColor: '#fff1d6',
    sunIntensity: 1.92,
    hemiSkyColor: '#72b8fa',
    hemiGroundColor: '#483b75',
    hemiIntensity: 0.86,
    skyZenith: '#0f56c9',
    skyMid: '#2d8ef0',
    skyHorizon: '#a8e3ff',
    fogColor: '#9cd4f0',
    fogDensity: 0.0044,
    cloudLightColor: '#ffffff',
    cloudShadowColor: '#6d8fd4',
    shadowTint: '#3e3570',
    grassSunTint: '#a5db4c',
    grassShadowTint: '#255a5e',
    waterShallow: '#38c7bc',
    waterDeep: '#184b94',
    windowGlow: 0.1,
    rainOpacity: 0,
    wetness: 0.0,
    sunbeamOpacity: 0.34,
    mistOpacity: 0.22,
    defaultWind: 0.44,
    defaultCloudShadow: 0.50,
    autoLightningInterval: 0,
    exposure: 0.92,
  },
  golden: {
    id: 'golden',
    label: 'Golden Hour',
    sunElevationDeg: 14,
    sunAzimuthDeg: 64,
    sunColor: '#f5a356',
    sunIntensity: 2.02,
    hemiSkyColor: '#eb9170',
    hemiGroundColor: '#4a3569',
    hemiIntensity: 0.78,
    skyZenith: '#21306e',
    skyMid: '#735a99',
    skyHorizon: '#efa969',
    fogColor: '#db9b76',
    fogDensity: 0.0054,
    cloudLightColor: '#ffe0bf',
    cloudShadowColor: '#6e528f',
    shadowTint: '#483069',
    grassSunTint: '#cfb044',
    grassShadowTint: '#373566',
    waterShallow: '#4aa8a3',
    waterDeep: '#22366e',
    windowGlow: 0.72,
    rainOpacity: 0,
    wetness: 0.06,
    sunbeamOpacity: 0.58,
    mistOpacity: 0.34,
    defaultWind: 0.36,
    defaultCloudShadow: 0.44,
    autoLightningInterval: 0,
    exposure: 0.92,
  },
  twilight: {
    id: 'twilight',
    label: 'Twilight',
    sunElevationDeg: 5,
    sunAzimuthDeg: 78,
    sunColor: '#98a6eb',
    sunIntensity: 1.05,
    hemiSkyColor: '#4c5ba3',
    hemiGroundColor: '#2c2252',
    hemiIntensity: 0.72,
    skyZenith: '#0a0d2e',
    skyMid: '#1f2863',
    skyHorizon: '#6b588f',
    fogColor: '#423c6e',
    fogDensity: 0.0072,
    cloudLightColor: '#aba6d4',
    cloudShadowColor: '#332959',
    shadowTint: '#2f2259',
    grassSunTint: '#629487',
    grassShadowTint: '#282252',
    waterShallow: '#2f5f7d',
    waterDeep: '#161c4a',
    windowGlow: 1.0,
    rainOpacity: 0.08,
    wetness: 0.25,
    sunbeamOpacity: 0.12,
    mistOpacity: 0.48,
    defaultWind: 0.52,
    defaultCloudShadow: 0.4,
    autoLightningInterval: 0,
    exposure: 0.90,
  },
  storm: {
    id: 'storm',
    label: 'Rainstorm',
    sunElevationDeg: 26,
    sunAzimuthDeg: 25,
    sunColor: '#9fb0cf',
    sunIntensity: 0.92,
    hemiSkyColor: '#4c5782',
    hemiGroundColor: '#312954',
    hemiIntensity: 0.72,
    skyZenith: '#161736',
    skyMid: '#2d325c',
    skyHorizon: '#585c85',
    fogColor: '#494c73',
    fogDensity: 0.0082,
    cloudLightColor: '#989ec2',
    cloudShadowColor: '#322c57',
    shadowTint: '#34295c',
    grassSunTint: '#5e9465',
    grassShadowTint: '#2c2954',
    waterShallow: '#2c6c80',
    waterDeep: '#18224d',
    windowGlow: 1.0,
    rainOpacity: 0.85,
    wetness: 0.92,
    sunbeamOpacity: 0.0,
    mistOpacity: 0.58,
    defaultWind: 0.92,
    defaultCloudShadow: 0.68,
    autoLightningInterval: 0,
    exposure: 0.88,
  },
};

export const CAMERA_PRESETS: CameraPresetConfig[] = [
  {
    id: 'overlook',
    label: 'Meadow Overlook',
    position: [-0.8, 10.6, 30.5],
    target: [-1.0, 5.8, -10.5],
  },
  {
    id: 'clockhouse',
    label: 'Clockhouse',
    position: [-0.4, 9.6, 11.8],
    target: [-12.5, 9.6, -7.5],
  },
  {
    id: 'oak',
    label: 'Hilltop Oak',
    position: [-3.2, 9.2, 4.8],
    target: [11.2, 10.6, -12.8],
  },
  {
    id: 'cove',
    label: 'Coastal Cove',
    position: [12.5, 11.8, 17.5],
    target: [30.0, -1.2, -12.0],
  },
  {
    id: 'stormSky',
    label: 'Storm Vista',
    position: [-7.5, 8.2, 32.0],
    target: [2.5, 15.5, -28.0],
  },
];

export function sunDirectionFromAngles(
  elevationDeg: number,
  azimuthDeg: number
): { x: number; y: number; z: number } {
  const elev = (Math.max(-5, Math.min(89, elevationDeg)) * Math.PI) / 180;
  const azim = (azimuthDeg * Math.PI) / 180;
  const cosE = Math.cos(elev);
  const x = Math.sin(azim) * cosE;
  const y = Math.sin(elev);
  const z = -Math.cos(azim) * cosE;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

export function hexToRgb(hex: string): RgbTuple {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

export function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

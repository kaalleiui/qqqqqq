import { LightingMood } from './lightingPresets';
import { PAINT_TEX_SIZE, TerrainDeformer } from './terrainDeform';

export const VILLAGE_SCHEMA_VERSION = 1 as const;
export const DRY_WATER_LEVEL = -9999;
export const MAX_IMPORT_BYTES = 512 * 1024;
export const MAX_SAVED_STRUCTURES = 24;
export const MAX_SAVED_BASINS = 24;
const STORAGE_KEY = 'kaze_no_oka_manual_saves_v1';

export type BuildingArchetype = 'tavern' | 'windmill' | 'cottage' | 'bakery' | 'lighthouse';

export interface SavedBuildingRecord {
  kind: 'building';
  id: string;
  archetype: BuildingArchetype;
  seed: number;
  x: number;
  z: number;
  rotationY: number;
  scale: number;
  isPlot: boolean;
}

export interface SavedBridgeRecord {
  kind: 'bridge';
  id: string;
  seed: number;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  archHeight: number;
  deckWidth: number;
}

export type SavedStructureRecord = SavedBuildingRecord | SavedBridgeRecord;

export interface SavedWaterBasin {
  id: string;
  seedX: number;
  seedZ: number;
  surfaceY: number;
}

export interface SavedWaterSpring {
  id: string;
  x: number;
  z: number;
  rate: number;
}

export interface CompressedTerrainPayload {
  segments: number;
  paintSize: number;
  deltasRle: number[];   // alternating [int16CmValue, runLength, ...]
  digMaskRle: number[];  // alternating [uint8Value, runLength, ...]
  pathMaskRle: number[]; // alternating [uint8Value, runLength, ...]
  grassMaskRle: number[]; // alternating [uint8Value, runLength, ...]
}

export interface VillageSnapshotV1 {
  schemaVersion: typeof VILLAGE_SCHEMA_VERSION;
  id: string;
  name: string;
  savedAt: string;
  mood: LightingMood;
  villageSeed: number;
  structures: SavedStructureRecord[];
  terrain: CompressedTerrainPayload;
  waterBasins: SavedWaterBasin[];
  waterSprings?: SavedWaterSpring[];
}

export interface SaveSlotSummary {
  id: string;
  name: string;
  savedAt: string;
  structureCount: number;
  pondCount: number;
  mood: LightingMood;
}

export interface StorageWriteResult {
  ok: boolean;
  quotaExceeded?: boolean;
  error?: string;
}

export interface ImportValidationResult {
  ok: boolean;
  snapshot?: VillageSnapshotV1;
  error?: string;
}

const VALID_MOODS = new Set<string>(['noon', 'golden', 'twilight', 'storm']);
const VALID_ARCHETYPES = new Set<string>(['tavern', 'windmill', 'cottage', 'bakery', 'lighthouse']);

/**
 * Deterministic RLE encoder for quantized signed/unsigned numeric arrays.
 * Collapses long zero-runs (untouched terrain/paint cells) to tiny payloads.
 */
export function encodeNumberRle(values: ArrayLike<number>): number[] {
  const out: number[] = [];
  const len = values.length;
  if (len === 0) return out;

  let cur = values[0];
  let run = 1;
  for (let i = 1; i < len; i++) {
    const v = values[i];
    if (v === cur) {
      run += 1;
    } else {
      out.push(cur, run);
      cur = v;
      run = 1;
    }
  }
  out.push(cur, run);
  return out;
}

export function decodeNumberRle(rle: number[], expectedLength: number): number[] | null {
  if (!Array.isArray(rle) || rle.length % 2 !== 0) return null;
  const out = new Array<number>(expectedLength);
  let pos = 0;

  for (let i = 0; i < rle.length; i += 2) {
    const val = rle[i];
    const count = rle[i + 1];
    if (!Number.isFinite(val) || !Number.isInteger(count) || count <= 0) return null;
    if (pos + count > expectedLength) return null;
    for (let k = 0; k < count; k++) {
      out[pos++] = val;
    }
  }

  return pos === expectedLength ? out : null;
}

export function compressTerrainState(deformer: TerrainDeformer): CompressedTerrainPayload {
  const qDeltas = new Int16Array(deformer.deltas.length);
  for (let i = 0; i < deformer.deltas.length; i++) {
    qDeltas[i] = Math.max(-32000, Math.min(32000, Math.round(deformer.deltas[i] * 100)));
  }

  const pixelCount = deformer.paintSize * deformer.paintSize;
  const dig = new Uint8Array(pixelCount);
  const path = new Uint8Array(pixelCount);
  const grass = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    dig[i] = deformer.paintData[o];
    path[i] = deformer.paintData[o + 1];
    grass[i] = deformer.paintData[o + 2];
  }

  return {
    segments: deformer.segments,
    paintSize: deformer.paintSize,
    deltasRle: encodeNumberRle(qDeltas),
    digMaskRle: encodeNumberRle(dig),
    pathMaskRle: encodeNumberRle(path),
    grassMaskRle: encodeNumberRle(grass),
  };
}

export function decompressTerrainState(
  payload: CompressedTerrainPayload,
  expectedSegments = 128,
  expectedPaintSize = PAINT_TEX_SIZE
): { deltas: Float32Array; paintData: Uint8Array } | null {
  if (payload.segments !== expectedSegments || payload.paintSize !== expectedPaintSize) {
    return null;
  }

  const hLen = (expectedSegments + 1) * (expectedSegments + 1);
  const pLen = expectedPaintSize * expectedPaintSize;

  const qDeltas = decodeNumberRle(payload.deltasRle, hLen);
  const dig = decodeNumberRle(payload.digMaskRle, pLen);
  const path = decodeNumberRle(payload.pathMaskRle, pLen);
  const grass = decodeNumberRle(payload.grassMaskRle, pLen);
  if (!qDeltas || !dig || !path || !grass) return null;

  const deltas = new Float32Array(hLen);
  for (let i = 0; i < hLen; i++) {
    deltas[i] = Math.max(-10, Math.min(8, qDeltas[i] / 100));
  }

  const paintData = new Uint8Array(pLen * 4);
  for (let i = 0; i < pLen; i++) {
    const o = i * 4;
    paintData[o] = Math.max(0, Math.min(255, Math.round(dig[i])));
    paintData[o + 1] = Math.max(0, Math.min(255, Math.round(path[i])));
    paintData[o + 2] = Math.max(0, Math.min(255, Math.round(grass[i])));
    paintData[o + 3] = 255;
  }

  return { deltas, paintData };
}

/**
 * Strictly validates an imported JSON snapshot BEFORE mutating any live village state.
 */
export function validateImportedSnapshot(rawText: string): ImportValidationResult {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return { ok: false, error: 'Import file is empty.' };
  }
  if (rawText.length > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'Import exceeds 512 KB maximum village file size.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax in village file.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Village snapshot must be a JSON object.' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== VILLAGE_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported schemaVersion (${String(obj.schemaVersion)}). Expected ${VILLAGE_SCHEMA_VERSION}.`,
    };
  }

  if (typeof obj.name !== 'string' || obj.name.trim().length === 0 || obj.name.length > 80) {
    return { ok: false, error: 'Snapshot name is missing or invalid.' };
  }
  if (typeof obj.mood !== 'string' || !VALID_MOODS.has(obj.mood)) {
    return { ok: false, error: 'Snapshot contains an unknown lighting mood.' };
  }
  if (typeof obj.villageSeed !== 'number' || !Number.isFinite(obj.villageSeed)) {
    return { ok: false, error: 'Snapshot villageSeed is invalid.' };
  }
  if (!Array.isArray(obj.structures) || obj.structures.length > MAX_SAVED_STRUCTURES) {
    return { ok: false, error: `Structures list invalid or exceeds ${MAX_SAVED_STRUCTURES} items.` };
  }

  const validatedStructures: SavedStructureRecord[] = [];
  for (const raw of obj.structures) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, error: 'Malformed structure entry.' };
    }
    const s = raw as Record<string, unknown>;
    if (s.kind === 'building') {
      if (
        typeof s.id !== 'string' ||
        typeof s.archetype !== 'string' ||
        !VALID_ARCHETYPES.has(s.archetype) ||
        typeof s.seed !== 'number' ||
        typeof s.x !== 'number' ||
        typeof s.z !== 'number' ||
        typeof s.rotationY !== 'number' ||
        typeof s.scale !== 'number' ||
        !Number.isFinite(s.x) ||
        !Number.isFinite(s.z) ||
        Math.abs(s.x) > 90 ||
        Math.abs(s.z) > 90
      ) {
        return { ok: false, error: 'Building record has invalid fields or out-of-bounds position.' };
      }
      validatedStructures.push({
        kind: 'building',
        id: s.id,
        archetype: s.archetype as BuildingArchetype,
        seed: s.seed,
        x: s.x,
        z: s.z,
        rotationY: s.rotationY,
        scale: Math.max(0.7, Math.min(1.35, s.scale)),
        isPlot: Boolean(s.isPlot),
      });
    } else if (s.kind === 'bridge') {
      if (
        typeof s.id !== 'string' ||
        typeof s.seed !== 'number' ||
        typeof s.startX !== 'number' ||
        typeof s.startZ !== 'number' ||
        typeof s.endX !== 'number' ||
        typeof s.endZ !== 'number' ||
        typeof s.archHeight !== 'number' ||
        typeof s.deckWidth !== 'number' ||
        !Number.isFinite(s.startX) ||
        !Number.isFinite(s.startZ) ||
        !Number.isFinite(s.endX) ||
        !Number.isFinite(s.endZ) ||
        Math.abs(s.startX) > 90 ||
        Math.abs(s.endX) > 90
      ) {
        return { ok: false, error: 'Bridge record has invalid endpoints or dimensions.' };
      }
      const span = Math.hypot(s.endX - s.startX, s.endZ - s.startZ);
      if (span < 3.5 || span > 26) {
        return { ok: false, error: 'Bridge span length is out of valid range.' };
      }
      validatedStructures.push({
        kind: 'bridge',
        id: s.id,
        seed: s.seed,
        startX: s.startX,
        startZ: s.startZ,
        endX: s.endX,
        endZ: s.endZ,
        archHeight: Math.max(0.6, Math.min(6.0, s.archHeight)),
        deckWidth: Math.max(1.8, Math.min(4.2, s.deckWidth)),
      });
    } else {
      return { ok: false, error: 'Unknown structure kind in snapshot.' };
    }
  }

  if (!obj.terrain || typeof obj.terrain !== 'object') {
    return { ok: false, error: 'Terrain payload missing from snapshot.' };
  }
  const terrain = obj.terrain as CompressedTerrainPayload;
  const decoded = decompressTerrainState(terrain, 128, PAINT_TEX_SIZE);
  if (!decoded) {
    return { ok: false, error: 'Terrain RLE payload is corrupted or wrong resolution.' };
  }

  if (!Array.isArray(obj.waterBasins) || obj.waterBasins.length > MAX_SAVED_BASINS) {
    return { ok: false, error: 'Water basins list is invalid or too large.' };
  }
  const validatedBasins: SavedWaterBasin[] = [];
  for (const rawB of obj.waterBasins) {
    if (!rawB || typeof rawB !== 'object') {
      return { ok: false, error: 'Malformed water basin entry.' };
    }
    const b = rawB as Record<string, unknown>;
    if (
      typeof b.id !== 'string' ||
      typeof b.seedX !== 'number' ||
      typeof b.seedZ !== 'number' ||
      typeof b.surfaceY !== 'number' ||
      !Number.isFinite(b.seedX) ||
      !Number.isFinite(b.seedZ) ||
      !Number.isFinite(b.surfaceY) ||
      b.surfaceY <= DRY_WATER_LEVEL + 1
    ) {
      return { ok: false, error: 'Water basin contains invalid elevation or coordinates.' };
    }
    validatedBasins.push({
      id: b.id,
      seedX: b.seedX,
      seedZ: b.seedZ,
      surfaceY: b.surfaceY,
    });
  }

  const validatedSprings: Array<{ id: string; x: number; z: number; rate: number }> = [];
  if (Array.isArray(obj.waterSprings)) {
    for (let i = 0; i < Math.min(12, obj.waterSprings.length); i++) {
      const sp = obj.waterSprings[i] as Record<string, unknown>;
      if (
        sp &&
        typeof sp === 'object' &&
        typeof sp.x === 'number' &&
        Number.isFinite(sp.x) &&
        typeof sp.z === 'number' &&
        Number.isFinite(sp.z)
      ) {
        validatedSprings.push({
          id: typeof sp.id === 'string' && sp.id ? sp.id : `spring-imp-${i}`,
          x: sp.x,
          z: sp.z,
          rate: typeof sp.rate === 'number' && Number.isFinite(sp.rate) ? sp.rate : 1.65,
        });
      }
    }
  }

  return {
    ok: true,
    snapshot: {
      schemaVersion: VILLAGE_SCHEMA_VERSION,
      id: typeof obj.id === 'string' && obj.id ? obj.id : `import-${Date.now()}`,
      name: obj.name.trim(),
      savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : new Date().toISOString(),
      mood: obj.mood as LightingMood,
      villageSeed: obj.villageSeed,
      structures: validatedStructures,
      terrain,
      waterBasins: validatedBasins,
      waterSprings: validatedSprings.length > 0 ? validatedSprings : undefined,
    },
  };
}

function readAllSlots(storage: Storage | undefined): VillageSnapshotV1[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (item): item is VillageSnapshotV1 =>
        Boolean(item && typeof item === 'object' && item.schemaVersion === VILLAGE_SCHEMA_VERSION)
    );
  } catch {
    return [];
  }
}

export function listSavedVillages(
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): SaveSlotSummary[] {
  return readAllSlots(storage).map((s) => ({
    id: s.id,
    name: s.name,
    savedAt: s.savedAt,
    structureCount: s.structures.length,
    pondCount: s.waterBasins.length,
    mood: s.mood,
  }));
}

export function loadVillageSlot(
  id: string,
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): VillageSnapshotV1 | null {
  return readAllSlots(storage).find((s) => s.id === id) ?? null;
}

export function saveVillageSlot(
  snapshot: VillageSnapshotV1,
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): StorageWriteResult {
  if (!storage) {
    return { ok: false, error: 'Browser storage is unavailable.' };
  }
  const slots = readAllSlots(storage).filter((s) => s.id !== snapshot.id);
  slots.unshift(snapshot);
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(slots));
    return { ok: true };
  } catch (err) {
    const isQuota =
      err instanceof DOMException &&
      (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014);
    return {
      ok: false,
      quotaExceeded: isQuota,
      error: isQuota
        ? 'Browser storage is full. Delete an older village slot or export JSON instead.'
        : 'Could not save village snapshot to browser storage.',
    };
  }
}

export function deleteVillageSlot(
  id: string,
  storage: Storage | undefined = typeof window !== 'undefined' ? window.localStorage : undefined
): StorageWriteResult {
  if (!storage) return { ok: false, error: 'Browser storage is unavailable.' };
  const slots = readAllSlots(storage).filter((s) => s.id !== id);
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(slots));
    return { ok: true };
  } catch {
    return { ok: false, error: 'Failed to update saved village list.' };
  }
}

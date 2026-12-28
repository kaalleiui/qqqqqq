import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BuildCatalogChoice,
  CAMERA_PRESETS,
  CameraPresetId,
  DEFAULT_SHADER_SETTINGS,
  InteractionTool,
  LIGHTING_PRESETS,
  LightingMood,
  NavigationMode,
  ShaderSettings,
} from './scene/lightingPresets';
import { SculptBrushMode } from './scene/terrainDeform';
import { ShowcaseEngine, WorldStatsSnapshot } from './scene/ShowcaseEngine';
import {
  deleteVillageSlot,
  listSavedVillages,
  loadVillageSlot,
  SaveSlotSummary,
  saveVillageSlot,
  validateImportedSnapshot,
} from './scene/villageStorage';
import { ShowcaseHud } from './components/ShowcaseHud';

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ShowcaseEngine | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [mood, setMood] = useState<LightingMood>('noon');
  const [cameraPreset, setCameraPreset] = useState<CameraPresetId>('overlook');
  const [navigationMode, setNavigationMode] = useState<NavigationMode>('walk');
  const [tool, setTool] = useState<InteractionTool>('explore');
  const [sculptMode, setSculptMode] = useState<SculptBrushMode>('dig');
  const [brushRadius, setBrushRadius] = useState<number>(4.0);
  const [buildChoice, setBuildChoice] = useState<BuildCatalogChoice>('random');
  const [sunElevation, setSunElevation] = useState<number>(LIGHTING_PRESETS.noon.sunElevationDeg);
  const [windStrength, setWindStrength] = useState<number>(LIGHTING_PRESETS.noon.defaultWind);
  const [audioEnabled, setAudioEnabled] = useState<boolean>(false);
  const [worldStats, setWorldStats] = useState<WorldStatsSnapshot>({
    villageSeed: 1042,
    houseCount: 4,
    bridgeCount: 0,
    pondCount: 0,
    springCount: 0,
    flowingWaterActive: false,
    digVersion: 0,
    canUndo: false,
    canRedo: false,
    hasUnsavedChanges: false,
    bridgeAnchorActive: false,
  });
  const [savedSlots, setSavedSlots] = useState<SaveSlotSummary[]>(() => listSavedVillages());
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [shader, setShader] = useState<ShaderSettings>(DEFAULT_SHADER_SETTINGS);
  const [hudCollapsed, setHudCollapsed] = useState<boolean>(false);
  const [contextLost, setContextLost] = useState<boolean>(false);

  const showStatus = useCallback((msg: string) => {
    setStatusMessage(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setStatusMessage(null);
      toastTimerRef.current = null;
    }, 3800);
  }, []);

  // Mount Three.js WebGLRenderer and Scene exactly ONCE
  useEffect(() => {
    const mountEl = canvasMountRef.current;
    if (!mountEl) return;

    const engine = new ShowcaseEngine(
      mountEl,
      {
        mood: 'noon',
        cameraPreset: 'overlook',
        navigationMode: 'walk',
        tool: 'explore',
        sculptMode: 'dig',
        brushRadius: 4.0,
        buildChoice: 'random',
        sunElevation: LIGHTING_PRESETS.noon.sunElevationDeg,
        windStrength: LIGHTING_PRESETS.noon.defaultWind,
        audioEnabled: false,
        shader: DEFAULT_SHADER_SETTINGS,
      },
      {
        onWebGLContextLost: (lost) => setContextLost(lost),
        onWorldStatsChange: (stats) => setWorldStats(stats),
        onStatusMessage: (msg) => showStatus(msg),
      }
    );
    engineRef.current = engine;

    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      engine.dispose();
      engineRef.current = null;
    };
  }, [showStatus]);

  // Push reactive UI controls to the running engine without tearing down WebGL
  useEffect(() => {
    engineRef.current?.updateState({
      mood,
      cameraPreset,
      navigationMode,
      tool,
      sculptMode,
      brushRadius,
      buildChoice,
      sunElevation,
      windStrength,
      audioEnabled,
      shader,
    });
  }, [
    mood,
    cameraPreset,
    navigationMode,
    tool,
    sculptMode,
    brushRadius,
    buildChoice,
    sunElevation,
    windStrength,
    audioEnabled,
    shader,
  ]);

  // Warn on browser page close when manual unsaved edits exist (zero auto-save)
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!worldStats.hasUnsavedChanges) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [worldStats.hasUnsavedChanges]);

  const handleMoodChange = useCallback((nextMood: LightingMood) => {
    const preset = LIGHTING_PRESETS[nextMood];
    setMood(nextMood);
    setSunElevation(preset.sunElevationDeg);
    setWindStrength(preset.defaultWind);
    setShader((prev) => ({ ...prev, cloudShadowDepth: preset.defaultCloudShadow }));
  }, []);

  const handleCameraPresetChange = useCallback((nextPreset: CameraPresetId) => {
    setNavigationMode('orbit');
    setCameraPreset(nextPreset);
  }, []);

  const handleRandomizeVillage = useCallback(() => {
    engineRef.current?.randomizeVillage();
  }, []);

  const handleResetTerrain = useCallback(() => {
    engineRef.current?.resetTerrain();
  }, []);

  const handleUndo = useCallback(() => {
    engineRef.current?.undo();
  }, []);

  const handleRedo = useCallback(() => {
    engineRef.current?.redo();
  }, []);

  const handleRotateBuild = useCallback((deltaRad: number) => {
    engineRef.current?.rotateBuildPreview(deltaRad);
  }, []);

  const handleShuffleBuild = useCallback(() => {
    engineRef.current?.shuffleBuildPreview();
  }, []);

  const handleCancelBridge = useCallback(() => {
    engineRef.current?.cancelBridgeStart();
  }, []);

  const handleUnstuckWalker = useCallback(() => {
    engineRef.current?.unstuckWalker();
  }, []);

  const handleSaveVillage = useCallback(
    (name: string) => {
      const engine = engineRef.current;
      if (!engine) return;
      const snap = engine.createSnapshot(name);
      const res = saveVillageSlot(snap);
      if (!res.ok) {
        showStatus(res.error ?? 'Failed to save village.');
        return;
      }
      setSavedSlots(listSavedVillages());
      showStatus(`Saved "${snap.name}" to browser storage.`);
    },
    [showStatus]
  );

  const handleLoadVillage = useCallback(
    (id: string) => {
      const engine = engineRef.current;
      if (!engine) return;
      const snap = loadVillageSlot(id);
      if (!snap) {
        showStatus('Saved village slot not found.');
        return;
      }
      const ok = engine.loadSnapshot(snap);
      if (ok) {
        handleMoodChange(snap.mood);
      }
    },
    [handleMoodChange, showStatus]
  );

  const handleDeleteVillage = useCallback(
    (id: string) => {
      const res = deleteVillageSlot(id);
      if (!res.ok) {
        showStatus(res.error ?? 'Failed to delete saved village.');
        return;
      }
      setSavedSlots(listSavedVillages());
      showStatus('Deleted saved village slot.');
    },
    [showStatus]
  );

  const handleExportVillage = useCallback(
    (name: string) => {
      const engine = engineRef.current;
      if (!engine) return;
      const snap = engine.createSnapshot(name);
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = snap.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'kaze-no-oka';
      a.href = url;
      a.download = `${safeName}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showStatus(`Exported "${snap.name}.json".`);
    },
    [showStatus]
  );

  const handleImportVillageText = useCallback(
    (rawJson: string) => {
      const engine = engineRef.current;
      if (!engine) return;
      const validated = validateImportedSnapshot(rawJson);
      if (!validated.ok || !validated.snapshot) {
        showStatus(validated.error ?? 'Invalid village JSON file.');
        return;
      }
      const ok = engine.loadSnapshot(validated.snapshot);
      if (ok) {
        handleMoodChange(validated.snapshot.mood);
      }
    },
    [handleMoodChange, showStatus]
  );

  const handleShaderChange = useCallback((patch: Partial<ShaderSettings>) => {
    setShader((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleResetShader = useCallback(() => {
    setShader(DEFAULT_SHADER_SETTINGS);
  }, []);

  // Keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z redo, Z/X/C/V tools, Q/E rotate, R shuffle/randomize, U unstuck, F walk, H HUD, 1-5 views
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) engineRef.current?.redo();
        else engineRef.current?.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        engineRef.current?.redo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'h' || e.key === 'H') {
        setHudCollapsed((prev) => !prev);
      } else if (e.key === 'f' || e.key === 'F') {
        setNavigationMode((prev) => (prev === 'walk' ? 'orbit' : 'walk'));
      } else if (e.key === 'u' || e.key === 'U') {
        engineRef.current?.unstuckWalker();
      } else if (e.key === 'z' || e.key === 'Z') {
        setTool('explore');
      } else if (e.key === 'x' || e.key === 'X') {
        setTool('sculpt');
      } else if (e.key === 'c' || e.key === 'C') {
        setTool('build');
      } else if (e.key === 'v' || e.key === 'V') {
        setTool('remove');
      } else if ((e.key === 'q' || e.key === 'Q') && tool === 'build') {
        engineRef.current?.rotateBuildPreview(-Math.PI / 6);
      } else if ((e.key === 'e' || e.key === 'E') && tool === 'build') {
        engineRef.current?.rotateBuildPreview(Math.PI / 6);
      } else if (e.key === 'r' || e.key === 'R') {
        if (tool === 'build') {
          engineRef.current?.shuffleBuildPreview();
        } else {
          engineRef.current?.randomizeVillage();
        }
      } else if (e.key >= '1' && e.key <= '5') {
        const idx = Number(e.key) - 1;
        const preset = CAMERA_PRESETS[idx];
        if (preset) {
          setNavigationMode('orbit');
          setCameraPreset(preset.id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tool, navigationMode]);

  return (
    <main
      className="relative h-screen w-screen overflow-hidden bg-[#0e1824]"
      data-mood={mood}
      data-camera={cameraPreset}
      data-nav={navigationMode}
      data-tool={tool}
      data-sculpt-mode={sculptMode}
      data-build-choice={buildChoice}
      data-village-seed={worldStats.villageSeed}
      data-house-count={worldStats.houseCount}
      data-bridge-count={worldStats.bridgeCount}
      data-pond-count={worldStats.pondCount}
      data-spring-count={worldStats.springCount}
      data-flowing-water={worldStats.flowingWaterActive ? 'true' : 'false'}
      data-sun-elevation={Math.round(sunElevation)}
      data-dig-version={worldStats.digVersion}
      data-can-undo={worldStats.canUndo ? 'true' : 'false'}
      data-can-redo={worldStats.canRedo ? 'true' : 'false'}
      data-unsaved={worldStats.hasUnsavedChanges ? 'true' : 'false'}
      data-save-count={savedSlots.length}
      data-shader-pass={shader.debugMode}
      data-hud-collapsed={hudCollapsed ? 'true' : 'false'}
    >
      {/* Isolated Empty WebGL Mount Container */}
      <div
        ref={canvasMountRef}
        data-testid="webgl-viewport"
        className="absolute inset-0 h-full w-full"
      />

      {/* Graceful WebGL Context Loss Fallback */}
      {contextLost && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#0e1824]/95 p-6 text-center">
          <div className="max-w-sm rounded-2xl border border-white/15 bg-[#142235] p-6">
            <h2 className="font-display text-lg font-semibold text-white">
              Graphics context paused
            </h2>
            <p className="mt-2 text-sm text-slate-300">
              WebGL rendering was interrupted by the browser. Reload the page to restore the 3D
              environment showcase.
            </p>
          </div>
        </div>
      )}

      {/* Ergonomic Collapsible Showcase HUD */}
      <ShowcaseHud
        mood={mood}
        cameraPreset={cameraPreset}
        navigationMode={navigationMode}
        tool={tool}
        sculptMode={sculptMode}
        brushRadius={brushRadius}
        buildChoice={buildChoice}
        houseCount={worldStats.houseCount}
        bridgeCount={worldStats.bridgeCount}
        pondCount={worldStats.pondCount}
        springCount={worldStats.springCount}
        flowingWaterActive={worldStats.flowingWaterActive}
        digVersion={worldStats.digVersion}
        canUndo={worldStats.canUndo}
        canRedo={worldStats.canRedo}
        hasUnsavedChanges={worldStats.hasUnsavedChanges}
        bridgeAnchorActive={worldStats.bridgeAnchorActive}
        savedSlots={savedSlots}
        statusMessage={statusMessage}
        sunElevation={sunElevation}
        windStrength={windStrength}
        audioEnabled={audioEnabled}
        shader={shader}
        collapsed={hudCollapsed}
        onMoodChange={handleMoodChange}
        onCameraPresetChange={handleCameraPresetChange}
        onNavigationModeChange={setNavigationMode}
        onToolChange={setTool}
        onSculptModeChange={setSculptMode}
        onBrushRadiusChange={setBrushRadius}
        onBuildChoiceChange={setBuildChoice}
        onRotateBuild={handleRotateBuild}
        onShuffleBuild={handleShuffleBuild}
        onCancelBridge={handleCancelBridge}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onUnstuckWalker={handleUnstuckWalker}
        onRandomizeVillage={handleRandomizeVillage}
        onResetTerrain={handleResetTerrain}
        onSaveVillage={handleSaveVillage}
        onLoadVillage={handleLoadVillage}
        onDeleteVillage={handleDeleteVillage}
        onExportVillage={handleExportVillage}
        onImportVillageText={handleImportVillageText}
        onSunElevationChange={setSunElevation}
        onWindStrengthChange={setWindStrength}
        onAudioToggle={() => setAudioEnabled((prev) => !prev)}
        onShaderChange={handleShaderChange}
        onResetShader={handleResetShader}
        onToggleCollapse={() => setHudCollapsed((prev) => !prev)}
      />
    </main>
  );
}

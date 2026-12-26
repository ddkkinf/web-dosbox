/* eslint-disable @typescript-eslint/no-explicit-any */
import type { CommandInterface } from "emulators";
import type { FsNode } from "emulators/dist/types/protocol/protocol";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { MountProgress } from "../../sources";
import type { DosCoreRunnerProps } from "../types";
import { createVfsCollector } from "../vfs-collector";
import {
  createDosboxX,
  triggerDosboxXLoadState,
  triggerDosboxXNextSlot,
  triggerDosboxXPrevSlot,
  triggerDosboxXSaveState,
} from "./create-dosbox-x";
import { DOSBOX_X_CODE_TO_KEYCODE } from "./keymap";

const SNAPSHOT_SLOTS = [1, 2, 3] as const;
const SNAPSHOT_PERSIST_PREFIX = ".dosbox-x-snapshots";

function flattenFsTree(node: FsNode, prefix = ""): Array<{ path: string; size: number }> {
  const results: Array<{ path: string; size: number }> = [];
  const current =
    !node.name || node.name === "."
      ? prefix
      : prefix
        ? `${prefix}/${node.name}`
        : node.name;

  if (node.nodes === null) {
    if (current) {
      results.push({ path: current, size: node.size ?? 0 });
    }
    return results;
  }

  for (const child of node.nodes) {
    results.push(...flattenFsTree(child, current));
  }
  return results;
}

function getPersistedSnapshotRelPath(slot: number): string {
  return `${SNAPSHOT_PERSIST_PREFIX}/slot${slot}.sav`;
}

export function DosboxXGame({ game, source, onExit }: DosCoreRunnerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ciRef = useRef<CommandInterface | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const audioOffsetRef = useRef<number>(0);
  const isMutedRef = useRef<boolean>(false);
  const currentSlotRef = useRef<number>(1);
  const savPathsBySlotRef = useRef<Map<number, string>>(new Map());
  const baselineSavPathsRef = useRef<Set<string>>(new Set());

  const [isReady, setIsReady] = useState(false);
  const [statusText, setStatusText] = useState("DOSBox-X 코어 초기화 중...");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [activeSlot, setActiveSlot] = useState<number>(1);
  const [savedSlots, setSavedSlots] = useState<Record<number, string>>({});
  const [isBusySnapshot, setIsBusySnapshot] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 400,
  });

  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const ensureAudioStarted = useCallback((sampleRate: number) => {
    if (audioCtxRef.current) {
      if (audioCtxRef.current.state === "suspended") {
        void audioCtxRef.current.resume();
      }
      return;
    }
    try {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx({ sampleRate: sampleRate || 44100 });
      const processor = ctx.createScriptProcessor(2048, 0, 1);
      processor.onaudioprocess = (ev) => {
        const out = ev.outputBuffer.getChannelData(0);
        if (isMutedRef.current) {
          out.fill(0);
          audioQueueRef.current = [];
          audioOffsetRef.current = 0;
          return;
        }
        let written = 0;
        while (written < out.length && audioQueueRef.current.length > 0) {
          const chunk = audioQueueRef.current[0];
          const remaining = chunk.length - audioOffsetRef.current;
          const needed = out.length - written;
          const toCopy = Math.min(remaining, needed);
          out.set(
            chunk.subarray(audioOffsetRef.current, audioOffsetRef.current + toCopy),
            written,
          );
          written += toCopy;
          audioOffsetRef.current += toCopy;
          if (audioOffsetRef.current >= chunk.length) {
            audioQueueRef.current.shift();
            audioOffsetRef.current = 0;
          }
        }
        if (written < out.length) {
          out.fill(0, written);
        }
      };
      processor.connect(ctx.destination);
      audioCtxRef.current = ctx;
    } catch {
      // Audio initialization may be blocked until user gesture
    }
  }, []);

  // Select slot by stepping DOSBox-X's internal slot counter from currentSlotRef to targetSlot
  const selectSlot = useCallback((targetSlot: number) => {
    const ci = ciRef.current;
    const prev = currentSlotRef.current;
    if (targetSlot === prev) return;

    if (ci) {
      const diff = targetSlot - prev;
      if (diff > 0) {
        for (let i = 0; i < diff; i++) triggerDosboxXNextSlot(ci);
      } else {
        for (let i = 0; i < -diff; i++) triggerDosboxXPrevSlot(ci);
      }
    }
    currentSlotRef.current = targetSlot;
    setActiveSlot(targetSlot);
  }, []);

  const handleSaveSnapshot = useCallback(async () => {
    const ci = ciRef.current;
    if (!ci || isBusySnapshot) return;

    const slot = currentSlotRef.current;
    setIsBusySnapshot(true);
    try {
      const beforeTree = await ci.fsTree().catch(() => null);
      const beforeFiles = new Map<string, number>();
      if (beforeTree) {
        for (const f of flattenFsTree(beforeTree)) {
          beforeFiles.set(f.path, f.size);
        }
      }

      triggerDosboxXSaveState(ci);

      // Give DOSBox-X a short window to finish serializing the state into VFS
      let detectedSavPath: string | null =
        savPathsBySlotRef.current.get(slot) ?? null;

      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((r) => setTimeout(r, 180));
        const afterTree = await ci.fsTree().catch(() => null);
        if (!afterTree) continue;

        const savCandidates = flattenFsTree(afterTree).filter((f) =>
          f.path.toLowerCase().endsWith(".sav"),
        );

        const changedOrNew = savCandidates.find((f) => {
          const prevSize = beforeFiles.get(f.path);
          return prevSize === undefined || prevSize !== f.size;
        });

        if (changedOrNew) {
          detectedSavPath = changedOrNew.path;
          break;
        }
        if (savCandidates.length > 0 && attempt >= 3) {
          // Fallback: pick matching slot filename or last .sav file
          const slotMatch = savCandidates.find((f) =>
            new RegExp(`(^|[^0-9])${slot}\\.sav$`, "i").test(f.path),
          );
          detectedSavPath = (slotMatch ?? savCandidates[savCandidates.length - 1]).path;
          break;
        }
      }

      let persistedNote = "";
      if (detectedSavPath) {
        savPathsBySlotRef.current.set(slot, detectedSavPath);
        try {
          const savBytes = await ci.fsReadFile(detectedSavPath);
          if (savBytes && savBytes.byteLength > 0) {
            await source.saveFile(getPersistedSnapshotRelPath(slot), savBytes);
            persistedNote = ` (${(savBytes.byteLength / 1024).toFixed(0)} KB · ${source.storageLabel} 저장)`;
          }
        } catch (persistErr) {
          console.warn("[DOSBox-X] Snapshot VFS read/persist skipped:", persistErr);
        }
      }

      const nowLabel = new Date().toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      setSavedSlots((prev) => ({ ...prev, [slot]: nowLabel }));
      showToast(`📸 스냅샷 슬롯 ${slot} 저장 완료${persistedNote}`);
    } catch (err: any) {
      showToast(`❌ 스냅샷 저장 실패: ${err?.message || err}`);
    } finally {
      setIsBusySnapshot(false);
    }
  }, [isBusySnapshot, showToast, source]);

  const handleLoadSnapshot = useCallback(async () => {
    const ci = ciRef.current;
    if (!ci || isBusySnapshot) return;

    const slot = currentSlotRef.current;
    setIsBusySnapshot(true);
    try {
      // If we have a persisted snapshot in storage and know its VFS path, restore it first
      const vfsSavPath = savPathsBySlotRef.current.get(slot);
      if (vfsSavPath && source.readSavedFile) {
        try {
          const persisted = await source.readSavedFile(
            getPersistedSnapshotRelPath(slot),
          );
          if (persisted && persisted.byteLength > 0) {
            await ci.fsWriteFile(vfsSavPath, persisted);
          }
        } catch {
          // Use in-memory DOSBox-X slot directly
        }
      }

      triggerDosboxXLoadState(ci);
      await new Promise((r) => setTimeout(r, 150));
      showToast(`⏪ 스냅샷 슬롯 ${slot} 로드 완료`);
    } catch (err: any) {
      showToast(`❌ 스냅샷 로드 실패: ${err?.message || err}`);
    } finally {
      setIsBusySnapshot(false);
    }
  }, [isBusySnapshot, showToast, source]);

  const handleToggleMute = useCallback(() => {
    const next = !isMutedRef.current;
    isMutedRef.current = next;
    setIsMuted(next);
    const ci = ciRef.current;
    if (ci) {
      if (next) ci.mute();
      else ci.unmute();
    }
  }, []);

  const handleFullscreen = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void canvas.requestFullscreen?.();
    }
  }, []);

  // Main lifecycle: collect files via OCP VFS adapter, boot DOSBox-X, wire frame/audio/input
  useEffect(() => {
    let cancelled = false;
    let activeCi: CommandInterface | null = null;
    let rgbaBuffer: Uint8ClampedArray | null = null;
    let imageData: ImageData | null = null;
    let curW = 640;
    let curH = 400;

    async function boot() {
      try {
        setStatusText(`${game.title} 파일 불러오는 중...`);
        const collector = createVfsCollector();

        await source.mountToDosFs(collector.dosFs, (progress: MountProgress) => {
          if (cancelled) return;
          if (progress.message) {
            setStatusText(progress.message);
          } else if (progress.phase === "downloading") {
            setStatusText("게임 파일 다운로드 중...");
          } else if (progress.phase === "extracting") {
            setStatusText("게임 파일 압축 해제 중...");
          } else if (progress.phase === "restoring-saves") {
            setStatusText("세이브 파일 복원 중...");
          }
        });

        if (cancelled) return;

        // Check if persisted snapshots already exist in storage
        if (source.readSavedFile) {
          const restored: Record<number, string> = {};
          for (const slot of SNAPSHOT_SLOTS) {
            try {
              const data = await source.readSavedFile(
                getPersistedSnapshotRelPath(slot),
              );
              if (data && data.byteLength > 0) {
                restored[slot] = "저장됨";
              }
            } catch {
              // Ignore missing snapshot slot
            }
          }
          if (!cancelled && Object.keys(restored).length > 0) {
            setSavedSlots(restored);
          }
        }

        const collectedFiles = collector.getFiles();
        for (const f of collectedFiles) {
          if (f.path.toLowerCase().endsWith(".sav")) {
            baselineSavPathsRef.current.add(f.path);
          }
        }

        setStatusText("DOSBox-X 엔진 시작 중...");
        const ci = await createDosboxX({
          entry: game.entry,
          cycles: game.cycles,
          files: collectedFiles,
          saveSlot: 1,
        });

        if (cancelled) {
          await ci.exit().catch(() => {});
          return;
        }

        activeCi = ci;
        ciRef.current = ci;

        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");

        const updateCanvasSize = (w: number, h: number) => {
          if (!w || !h) return;
          curW = w;
          curH = h;
          if (canvas) {
            canvas.width = w;
            canvas.height = h;
          }
          rgbaBuffer = new Uint8ClampedArray(w * h * 4);
          imageData = ctx ? ctx.createImageData(w, h) : null;
          setFrameSize({ width: w, height: h });
        };

        updateCanvasSize(ci.width() || 640, ci.height() || 400);

        const events = ci.events();
        events.onFrameSize((w, h) => {
          updateCanvasSize(w, h);
        });

        events.onFrame((rgb, rgba) => {
          if (!ctx || !canvas) return;
          if (rgba && rgba.length === curW * curH * 4) {
            if (!imageData || imageData.width !== curW || imageData.height !== curH) {
              imageData = ctx.createImageData(curW, curH);
            }
            imageData.data.set(rgba);
            ctx.putImageData(imageData, 0, 0);
          } else if (rgb && rgb.length === curW * curH * 3) {
            if (!rgbaBuffer || rgbaBuffer.length !== curW * curH * 4) {
              rgbaBuffer = new Uint8ClampedArray(curW * curH * 4);
            }
            if (!imageData || imageData.width !== curW || imageData.height !== curH) {
              imageData = ctx.createImageData(curW, curH);
            }
            const dst = imageData.data;
            let srcIdx = 0;
            let dstIdx = 0;
            const totalPixels = curW * curH;
            for (let i = 0; i < totalPixels; i++) {
              dst[dstIdx++] = rgb[srcIdx++];
              dst[dstIdx++] = rgb[srcIdx++];
              dst[dstIdx++] = rgb[srcIdx++];
              dst[dstIdx++] = 255;
            }
            ctx.putImageData(imageData, 0, 0);
          }
        });

        const soundFreq = ci.soundFrequency() || 44100;
        events.onSoundPush((samples) => {
          if (isMutedRef.current) return;
          if (audioQueueRef.current.length > 16) {
            audioQueueRef.current.shift();
          }
          audioQueueRef.current.push(new Float32Array(samples));
        });

        events.onStdout((msg) => {
          if (msg && msg.trim()) {
            console.debug("[DOSBox-X]", msg.trim());
          }
        });

        events.onMessage((msgType, ...args) => {
          if (msgType === "error") {
            console.error("[DOSBox-X]", ...args);
          }
        });

        events.onExit(() => {
          if (!cancelled) {
            onExit?.();
          }
        });

        setIsReady(true);
        showToast("DOSBox-X 실행 완료 · F6 스냅샷 저장 / F7 스냅샷 로드");

        // Resume audio on first interaction
        const wakeAudio = () => ensureAudioStarted(soundFreq);
        window.addEventListener("pointerdown", wakeAudio, { once: true });
        window.addEventListener("keydown", wakeAudio, { once: true });
      } catch (err: any) {
        if (!cancelled) {
          console.error("[DOSBox-X] Boot error:", err);
          setErrorMsg(err?.message || "DOSBox-X 실행 중 오류가 발생했습니다.");
        }
      }
    }

    void boot();

    return () => {
      cancelled = true;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      if (activeCi) {
        const exitingCi = activeCi;
        ciRef.current = null;
        void exitingCi.exit().catch(() => {});
      }
      source.dispose?.();
    };
  }, [ensureAudioStarted, game.cycles, game.entry, game.title, onExit, showToast, source]);

  // Keyboard listener (physical e.code -> GLFW keyCode, F6/F7 snapshot shortcuts)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ci = ciRef.current;
      if (!ci) return;

      // Built-in quick snapshot shortcuts (F6 = Save Snapshot, F7 = Load Snapshot)
      if (e.code === "F6" && !e.repeat) {
        e.preventDefault();
        void handleSaveSnapshot();
        return;
      }
      if (e.code === "F7" && !e.repeat) {
        e.preventDefault();
        void handleLoadSnapshot();
        return;
      }

      const keyCode = DOSBOX_X_CODE_TO_KEYCODE[e.code];
      if (keyCode !== undefined) {
        e.preventDefault();
        ci.sendKeyEvent(keyCode, true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const ci = ciRef.current;
      if (!ci) return;
      if (e.code === "F6" || e.code === "F7") {
        e.preventDefault();
        return;
      }
      const keyCode = DOSBOX_X_CODE_TO_KEYCODE[e.code];
      if (keyCode !== undefined) {
        e.preventDefault();
        ci.sendKeyEvent(keyCode, false);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [handleLoadSnapshot, handleSaveSnapshot]);

  // Mouse handlers on canvas
  const handleMouseMove = useCallback((e: MouseEvent) => {
    const ci = ciRef.current;
    const canvas = canvasRef.current;
    if (!ci || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    ci.sendMouseMotion(normX, normY);
  }, []);

  const handleMouseDown = useCallback((e: MouseEvent) => {
    const ci = ciRef.current;
    if (!ci) return;
    e.preventDefault();
    const btn = e.button === 2 ? 2 : e.button === 1 ? 1 : 0;
    ci.sendMouseButton(btn, true);
  }, []);

  const handleMouseUp = useCallback((e: MouseEvent) => {
    const ci = ciRef.current;
    if (!ci) return;
    e.preventDefault();
    const btn = e.button === 2 ? 2 : e.button === 1 ? 1 : 0;
    ci.sendMouseButton(btn, false);
  }, []);

  return (
    <div
      class="fixed inset-0 bg-black text-gray-100 flex flex-col select-none"
      data-core-id="dosbox-x"
    >
      {/* Top Toolbar */}
      <header class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-gray-950/95 border-b border-gray-800 z-20">
        <div class="flex items-center gap-2 min-w-0">
          {onExit && (
            <button
              type="button"
              onClick={onExit}
              class="px-2.5 py-1 text-xs rounded bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700"
              data-testid="dosbox-x-exit"
            >
              ← 목록
            </button>
          )}
          <span class="px-2 py-0.5 text-[11px] font-bold rounded bg-violet-600/90 text-white">
            DOSBox-X
          </span>
          <span class="text-sm font-semibold truncate">{game.title}</span>
          <span class="hidden md:inline text-[11px] text-gray-400 font-mono">
            ({frameSize.width}×{frameSize.height})
          </span>
        </div>

        {/* Snapshot Controls */}
        <div class="flex flex-wrap items-center gap-1.5">
          <div class="flex items-center rounded bg-gray-900 border border-gray-700 p-0.5">
            {SNAPSHOT_SLOTS.map((slot) => (
              <button
                key={slot}
                type="button"
                disabled={!isReady || isBusySnapshot}
                onClick={() => selectSlot(slot)}
                data-testid={`snapshot-slot-${slot}`}
                class={`px-2 py-0.5 text-[11px] rounded transition-colors ${
                  activeSlot === slot
                    ? "bg-violet-600 text-white font-bold"
                    : "text-gray-400 hover:text-gray-200"
                }`}
                title={
                  savedSlots[slot]
                    ? `슬롯 ${slot} (${savedSlots[slot]})`
                    : `슬롯 ${slot}`
                }
              >
                S{slot}
                {savedSlots[slot] ? "●" : ""}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={!isReady || isBusySnapshot}
            onClick={() => void handleSaveSnapshot()}
            data-testid="snapshot-save-btn"
            class="px-2.5 py-1 text-xs font-semibold rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white shadow-sm"
            title="현재 메모리/화면 상태를 스냅샷으로 저장 (F6)"
          >
            📸 스냅샷 저장 (F6)
          </button>

          <button
            type="button"
            disabled={!isReady || isBusySnapshot}
            onClick={() => void handleLoadSnapshot()}
            data-testid="snapshot-load-btn"
            class="px-2.5 py-1 text-xs font-semibold rounded bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white shadow-sm"
            title="저장된 스냅샷을 즉시 복원 (F7)"
          >
            ⏪ 스냅샷 로드 (F7)
          </button>

          <button
            type="button"
            onClick={handleToggleMute}
            class="px-2 py-1 text-xs rounded bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700"
            title="음소거 토글"
          >
            {isMuted ? "🔇" : "🔊"}
          </button>

          <button
            type="button"
            onClick={handleFullscreen}
            class="px-2 py-1 text-xs rounded bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700"
            title="전체화면"
          >
            ⛶
          </button>
        </div>
      </header>

      {/* Emulator Canvas Area */}
      <main class="relative flex-1 flex items-center justify-center overflow-hidden bg-black">
        <canvas
          ref={canvasRef}
          data-testid="dosbox-x-canvas"
          class="max-w-full max-h-full w-auto h-auto object-contain cursor-crosshair"
          style={{ imageRendering: "pixelated", aspectRatio: "4 / 3" }}
          onMouseMove={handleMouseMove}
          onMouseDown={handleMouseDown}
          onMouseUp={handleMouseUp}
          onContextMenu={(e) => e.preventDefault()}
        />

        {!isReady && !errorMsg && (
          <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/85 gap-3 z-10">
            <div class="w-8 h-8 border-2 border-violet-400 border-t-transparent rounded-full animate-spin" />
            <p class="text-sm text-gray-200 font-medium">{statusText}</p>
            <p class="text-xs text-gray-500">
              DOSBox-X 코어 (스냅샷 세이브/로드 지원)
            </p>
          </div>
        )}

        {errorMsg && (
          <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-6 text-center gap-4 z-10">
            <p class="text-red-400 font-semibold text-base">
              DOSBox-X 실행 오류
            </p>
            <p class="text-sm text-gray-300 max-w-md">{errorMsg}</p>
            {onExit && (
              <button
                type="button"
                onClick={onExit}
                class="px-4 py-2 text-xs font-semibold rounded bg-gray-800 hover:bg-gray-700 text-white border border-gray-600"
              >
                목록으로 돌아가기
              </button>
            )}
          </div>
        )}

        {toastMsg && (
          <div
            data-testid="dosbox-x-toast"
            class="absolute bottom-4 left-1/2 -translate-x-1/2 px-4 py-2 rounded-lg bg-gray-900/95 border border-violet-500/50 text-xs text-gray-100 shadow-lg z-30"
          >
            {toastMsg}
          </div>
        )}
      </main>
    </div>
  );
}

/* eslint-disable @typescript-eslint/no-explicit-any */
import type { CommandInterface } from "emulators";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { MountProgress } from "../../sources";
import {
  detectTouchPrimaryDevice,
  isPortraitViewport,
  lockLandscapeOrientation,
  requestMobileLandscape,
  unlockOrientation,
} from "../../utils/mobile-orientation";
import type { DosCoreRunnerProps } from "../types";
import { createVfsCollector } from "../vfs-collector";
import {
  DOSBOX_X_SAVEFILE_NAME,
  createDosboxX,
  triggerDosboxXLoadState,
  triggerDosboxXSaveState,
} from "./create-dosbox-x";
import { DOSBOX_X_CODE_TO_KEYCODE } from "./keymap";
import { loadSnapshotFromIdb, saveSnapshotToIdb } from "./snapshot-storage";

const SNAPSHOT_SLOTS = [1, 2, 3] as const;
const SNAPSHOT_PERSIST_PREFIX = "dosbox_x_snapshots";

function getPersistedSnapshotRelPath(slot: number): string {
  return `${SNAPSHOT_PERSIST_PREFIX}/slot${slot}.sav`;
}

export function DosboxXGame({ game, source, onExit }: DosCoreRunnerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const screenContainerRef = useRef<HTMLDivElement>(null);
  const ciRef = useRef<CommandInterface | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const soundFreqRef = useRef<number>(44100);
  const audioQueueRef = useRef<Float32Array[]>([]);
  const audioOffsetRef = useRef<number>(0);
  const isMutedRef = useRef<boolean>(false);
  const currentSlotRef = useRef<number>(1);
  const lastTouchTimeRef = useRef<number>(0);
  const touchStateRef = useRef<{
    touchId: number | null;
    button: number;
    pressed: boolean;
    pressTimer: number | null;
    downAt: number;
  }>({
    touchId: null,
    button: 0,
    pressed: false,
    pressTimer: null,
    downAt: 0,
  });

  const [isTouchPrimary] = useState<boolean>(() => detectTouchPrimaryDevice());
  const [isPortrait, setIsPortrait] = useState<boolean>(() =>
    isPortraitViewport(),
  );
  const [autoLandscape, setAutoLandscape] = useState<boolean>(
    () => isTouchPrimary,
  );
  const isRotatedLandscape = isTouchPrimary && autoLandscape && isPortrait;
  const isRotatedLandscapeRef = useRef(isRotatedLandscape);
  isRotatedLandscapeRef.current = isRotatedLandscape;

  const [isReady, setIsReady] = useState(false);
  const [statusText, setStatusText] = useState("DOSBox-X 코어 초기화 중...");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [activeSlot, setActiveSlot] = useState<number>(1);
  const [savedSlots, setSavedSlots] = useState<Record<number, string>>({});
  const [isBusySnapshot, setIsBusySnapshot] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [touchRightClickMode, setTouchRightClickMode] = useState(false);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 400,
  });
  const [displaySize, setDisplaySize] = useState<{ width: number; height: number }>({
    width: 640,
    height: 480,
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

  // Select active snapshot slot (each slot is persisted independently via savefile swap)
  const selectSlot = useCallback((targetSlot: number) => {
    if (targetSlot === currentSlotRef.current) return;
    currentSlotRef.current = targetSlot;
    setActiveSlot(targetSlot);
  }, []);

  const handleSaveSnapshot = useCallback(async () => {
    const ci = ciRef.current;
    if (!ci || isBusySnapshot) return;

    const slot = currentSlotRef.current;
    setIsBusySnapshot(true);
    try {
      // Remove previous temp savefile so we can reliably detect when DOSBox-X finishes writing
      await ci.fsDeleteFile(DOSBOX_X_SAVEFILE_NAME).catch(() => {});

      triggerDosboxXSaveState(ci);

      // Wait for DOSBox-X to finish writing /home/web_user/__dosbox_x_state.sav
      let savBytes: Uint8Array | null = null;
      let prevLen = -1;
      for (let attempt = 0; attempt < 20; attempt++) {
        await new Promise((r) => setTimeout(r, 150));
        try {
          const data = await ci.fsReadFile(DOSBOX_X_SAVEFILE_NAME);
          if (data && data.byteLength > 0) {
            if (data.byteLength === prevLen) {
              savBytes = data;
              break;
            }
            prevLen = data.byteLength;
            savBytes = data;
          }
        } catch {
          // File not created yet
        }
      }

      if (!savBytes || savBytes.byteLength === 0) {
        throw new Error("스냅샷 파일이 생성되지 않았습니다.");
      }

      // 1. Always persist to IndexedDB for instant cross-restart restore
      const savedAt = await saveSnapshotToIdb(game.id, slot, savBytes);

      // 2. Also persist to GameRuntimeSource (Local folder / Google Drive) in background
      let storageNote = "브라우저 저장소";
      try {
        await source.saveFile(getPersistedSnapshotRelPath(slot), savBytes);
        storageNote = source.storageLabel;
      } catch (persistErr) {
        console.warn("[DOSBox-X] Source snapshot sync skipped:", persistErr);
      }

      const nowLabel = new Date(savedAt).toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      setSavedSlots((prev) => ({ ...prev, [slot]: nowLabel }));
      showToast(
        `📸 스냅샷 슬롯 ${slot} 저장 완료 (${(savBytes.byteLength / 1024).toFixed(0)} KB · ${storageNote})`,
      );
    } catch (err: any) {
      showToast(`❌ 스냅샷 저장 실패: ${err?.message || err}`);
    } finally {
      setIsBusySnapshot(false);
    }
  }, [game.id, isBusySnapshot, showToast, source]);

  const handleLoadSnapshot = useCallback(async () => {
    const ci = ciRef.current;
    if (!ci || isBusySnapshot) return;

    const slot = currentSlotRef.current;
    setIsBusySnapshot(true);
    try {
      // Load from IndexedDB first, falling back to backing source (Local folder / Google Drive)
      let savBytes: Uint8Array | null = null;
      const fromIdb = await loadSnapshotFromIdb(game.id, slot).catch(() => null);
      if (fromIdb && fromIdb.bytes.byteLength > 0) {
        savBytes = fromIdb.bytes;
      } else if (source.readSavedFile) {
        const fromSource = await source
          .readSavedFile(getPersistedSnapshotRelPath(slot))
          .catch(() => null);
        if (fromSource && fromSource.byteLength > 0) {
          savBytes = fromSource;
          void saveSnapshotToIdb(game.id, slot, fromSource).catch(() => {});
        }
      }

      if (!savBytes || savBytes.byteLength === 0) {
        showToast(`⚠️ 슬롯 ${slot}에 저장된 스냅샷이 없습니다.`);
        return;
      }

      // Write a copy of snapshot bytes into DOSBox-X savefile path (Worker transfer detaches buffer)
      const byteSize = savBytes.byteLength;
      await ci.fsWriteFile(DOSBOX_X_SAVEFILE_NAME, new Uint8Array(savBytes));
      triggerDosboxXLoadState(ci);
      await new Promise((r) => setTimeout(r, 150));
      showToast(
        `⏪ 스냅샷 슬롯 ${slot} 로드 완료 (${(byteSize / 1024).toFixed(0)} KB)`,
      );
    } catch (err: any) {
      showToast(`❌ 스냅샷 로드 실패: ${err?.message || err}`);
    } finally {
      setIsBusySnapshot(false);
    }
  }, [game.id, isBusySnapshot, showToast, source]);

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
    const doc = window.document;
    if (!doc.fullscreenElement) {
      const req = doc.documentElement.requestFullscreen?.();
      if (req && typeof req.then === "function") {
        req
          .then(() => {
            if (isTouchPrimary) {
              void lockLandscapeOrientation();
            }
          })
          .catch(() => {
            // Ignore fullscreen request errors on unsupported mobile browsers
          });
      }
    } else {
      doc.exitFullscreen?.().catch(() => {
        // Ignore fullscreen exit errors
      });
      if (isTouchPrimary) {
        unlockOrientation();
      }
    }
  }, [isTouchPrimary]);

  const toggleAutoLandscape = useCallback(() => {
    const next = !autoLandscape;
    setAutoLandscape(next);
    if (next) {
      void requestMobileLandscape();
      showToast("가로(랜드스케이프) 모드 ON");
    } else {
      unlockOrientation();
      showToast("가로(랜드스케이프) 자동 고정 OFF");
    }
  }, [autoLandscape, showToast]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(!!window.document.fullscreenElement);
    };
    window.document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      window.document.removeEventListener(
        "fullscreenchange",
        onFullscreenChange,
      );
    };
  }, []);

  // Dynamically fit canvas to the full available viewport at 4:3 aspect ratio
  // Uses clientWidth/clientHeight (layout dimensions before CSS rotate(90deg))
  const updateDisplaySize = useCallback(() => {
    setIsPortrait(isPortraitViewport());
    const container = screenContainerRef.current;
    if (!container) return;
    const cw = Math.floor(container.clientWidth);
    const ch = Math.floor(container.clientHeight);
    if (cw <= 0 || ch <= 0) return;

    const aspect = 4 / 3;
    let w: number;
    let h: number;
    if (cw / ch > aspect) {
      h = ch;
      w = Math.floor(ch * aspect);
    } else {
      w = cw;
      h = Math.floor(cw / aspect);
    }
    setDisplaySize({ width: w, height: h });
  }, []);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(updateDisplaySize);
    return () => window.cancelAnimationFrame(rafId);
  }, [isRotatedLandscape, updateDisplaySize]);

  useEffect(() => {
    const container = screenContainerRef.current;
    if (!container) return;

    updateDisplaySize();
    const ro = new ResizeObserver(updateDisplaySize);
    ro.observe(container);
    window.addEventListener("resize", updateDisplaySize);
    window.addEventListener("orientationchange", updateDisplaySize);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", updateDisplaySize);
      window.removeEventListener("orientationchange", updateDisplaySize);
    };
  }, [updateDisplaySize]);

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

        // Check if persisted snapshots already exist in IndexedDB or backing storage
        const restored: Record<number, string> = {};
        for (const slot of SNAPSHOT_SLOTS) {
          try {
            const fromIdb = await loadSnapshotFromIdb(game.id, slot);
            if (fromIdb && fromIdb.bytes.byteLength > 0) {
              restored[slot] = new Date(fromIdb.savedAt).toLocaleTimeString("ko-KR", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              });
              continue;
            }
          } catch {
            // Ignore IDB read error
          }
          if (source.readSavedFile) {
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
        }
        if (!cancelled && Object.keys(restored).length > 0) {
          setSavedSlots(restored);
        }

        const collectedFiles = collector.getFiles();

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
        soundFreqRef.current = soundFreq;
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

        let hasExited = false;
        const triggerExit = () => {
          if (!cancelled && !hasExited) {
            hasExited = true;
            onExit?.();
          }
        };

        // Note: emulators v8's CommandInterfaceOverTransportLayer.onExit() handles
        // backend-initiated "ws-exit" (e.g., DOS `exit` in [autoexec]) without calling
        // events().fireExit() unless ci.exit() was initiated from JS. Hook both.
        events.onExit(triggerExit);
        const ciInternal = ci as unknown as {
          exited?: boolean;
          onExit?: (...args: unknown[]) => void;
        };
        if (typeof ciInternal.onExit === "function") {
          const origOnExit = ciInternal.onExit;
          ciInternal.onExit = function (...args: unknown[]) {
            origOnExit.apply(this, args);
            triggerExit();
          };
        }
        if (ciInternal.exited) {
          triggerExit();
        }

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
  }, [ensureAudioStarted, game.cycles, game.entry, game.id, game.title, onExit, showToast, source]);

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

  const getNormalizedCanvasPos = useCallback(
    (clientX: number, clientY: number): { nx: number; ny: number } | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      if (isRotatedLandscapeRef.current) {
        const uPhys = Math.max(
          0,
          Math.min(1, (clientX - rect.left) / rect.width),
        );
        const vPhys = Math.max(
          0,
          Math.min(1, (clientY - rect.top) / rect.height),
        );
        return { nx: vPhys, ny: 1 - uPhys };
      }
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      return { nx, ny };
    },
    [],
  );

  // Mouse handlers on canvas (ignore synthetic mouse events shortly after touch)
  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      if (Date.now() - lastTouchTimeRef.current < 500) return;
      const ci = ciRef.current;
      if (!ci) return;
      const pos = getNormalizedCanvasPos(e.clientX, e.clientY);
      if (!pos) return;
      ci.sendMouseMotion(pos.nx, pos.ny);
    },
    [getNormalizedCanvasPos],
  );

  const handleMouseDown = useCallback(
    (e: MouseEvent) => {
      if (Date.now() - lastTouchTimeRef.current < 500) return;
      const ci = ciRef.current;
      if (!ci) return;
      e.preventDefault();
      ensureAudioStarted(soundFreqRef.current);
      const pos = getNormalizedCanvasPos(e.clientX, e.clientY);
      if (pos) ci.sendMouseMotion(pos.nx, pos.ny);
      // DOSBox-X button mapping: 0 = left, 1 = right, 2 = middle
      const btn = e.button === 2 ? 1 : e.button === 1 ? 2 : 0;
      ci.sendMouseButton(btn, true);
    },
    [ensureAudioStarted, getNormalizedCanvasPos],
  );

  const handleMouseUp = useCallback((e: MouseEvent) => {
    if (Date.now() - lastTouchTimeRef.current < 500) return;
    const ci = ciRef.current;
    if (!ci) return;
    e.preventDefault();
    const btn = e.button === 2 ? 1 : e.button === 1 ? 2 : 0;
    ci.sendMouseButton(btn, false);
  }, []);

  // Mobile touch-to-mouse handlers (attached with { passive: false } so preventDefault works on iOS/Android)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const releaseTouchButton = () => {
      const ci = ciRef.current;
      const st = touchStateRef.current;
      if (st.pressTimer !== null) {
        window.clearTimeout(st.pressTimer);
        st.pressTimer = null;
      }
      if (ci && st.pressed) {
        const elapsed = Date.now() - st.downAt;
        const btn = st.button;
        const release = () => {
          ciRef.current?.sendMouseButton(btn, false);
        };
        if (elapsed < 45) {
          window.setTimeout(release, 45 - elapsed);
        } else {
          release();
        }
      }
      st.touchId = null;
      st.pressed = false;
    };

    const onTouchStart = (e: TouchEvent) => {
      const ci = ciRef.current;
      if (!ci) return;
      e.preventDefault();
      lastTouchTimeRef.current = Date.now();
      ensureAudioStarted(soundFreqRef.current);

      // Two-finger tap -> right click (button 1 in DOSBox-X)
      if (e.touches.length >= 2) {
        releaseTouchButton();
        const t0 = e.touches[0];
        const pos = getNormalizedCanvasPos(t0.clientX, t0.clientY);
        if (pos) ci.sendMouseMotion(pos.nx, pos.ny);
        window.setTimeout(() => {
          ciRef.current?.sendMouseButton(1, true);
          window.setTimeout(() => {
            ciRef.current?.sendMouseButton(1, false);
          }, 60);
        }, 25);
        return;
      }

      const touch = e.changedTouches[0];
      if (!touch) return;
      const pos = getNormalizedCanvasPos(touch.clientX, touch.clientY);
      if (!pos) return;

      const st = touchStateRef.current;
      if (st.pressTimer !== null) {
        window.clearTimeout(st.pressTimer);
        st.pressTimer = null;
      }

      // DOSBox-X button mapping: 0 = left, 1 = right
      const button = touchRightClickMode ? 1 : 0;
      st.touchId = touch.identifier;
      st.button = button;
      st.pressed = false;

      // Move cursor first, then press slightly after so DOS mouse driver sees the new position
      ci.sendMouseMotion(pos.nx, pos.ny);
      st.pressTimer = window.setTimeout(() => {
        st.pressTimer = null;
        if (st.touchId === touch.identifier && ciRef.current) {
          st.pressed = true;
          st.downAt = Date.now();
          ciRef.current.sendMouseButton(button, true);
        }
      }, 25);
    };

    const onTouchMove = (e: TouchEvent) => {
      const ci = ciRef.current;
      const st = touchStateRef.current;
      if (!ci || st.touchId === null) return;
      e.preventDefault();
      lastTouchTimeRef.current = Date.now();

      for (let i = 0; i < e.touches.length; i++) {
        const touch = e.touches[i];
        if (touch.identifier === st.touchId) {
          const pos = getNormalizedCanvasPos(touch.clientX, touch.clientY);
          if (pos) ci.sendMouseMotion(pos.nx, pos.ny);
          break;
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const ci = ciRef.current;
      const st = touchStateRef.current;
      if (!ci) return;
      e.preventDefault();
      lastTouchTimeRef.current = Date.now();

      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === st.touchId) {
          // If finger lifted before the 25ms press delay fired, still perform a quick tap click
          if (st.pressTimer !== null && !st.pressed) {
            window.clearTimeout(st.pressTimer);
            st.pressTimer = null;
            const btn = st.button;
            st.touchId = null;
            ci.sendMouseButton(btn, true);
            window.setTimeout(() => {
              ciRef.current?.sendMouseButton(btn, false);
            }, 55);
          } else {
            releaseTouchButton();
          }
          break;
        }
      }
    };

    const opts: AddEventListenerOptions = { passive: false };
    canvas.addEventListener("touchstart", onTouchStart, opts);
    canvas.addEventListener("touchmove", onTouchMove, opts);
    canvas.addEventListener("touchend", onTouchEnd, opts);
    canvas.addEventListener("touchcancel", onTouchEnd, opts);
    return () => {
      releaseTouchButton();
      canvas.removeEventListener("touchstart", onTouchStart, opts);
      canvas.removeEventListener("touchmove", onTouchMove, opts);
      canvas.removeEventListener("touchend", onTouchEnd, opts);
      canvas.removeEventListener("touchcancel", onTouchEnd, opts);
    };
  }, [ensureAudioStarted, getNormalizedCanvasPos, touchRightClickMode]);

  return (
    <div
      class={`game text-gray-100 ${isRotatedLandscape ? "game--rotated-landscape" : ""}`}
      data-core-id="dosbox-x"
    >
      {/* Responsive Toolbar: Left slim sidebar in landscape / rotated-landscape, Top bar in portrait */}
      <header
        class="dosbox-x__toolbar"
        onMouseDown={(e) => e.preventDefault()}
      >
        {/* Top / Left Group: Exit, Badge, Snapshot Slots & Save/Load */}
        <div class="dosbox-x__toolbar-group">
          {onExit && (
            <button
              type="button"
              onClick={onExit}
              class="dosbox-x__btn bg-red-900/70 hover:bg-red-800 active:bg-red-700 text-gray-100 border border-red-700/60"
              data-testid="dosbox-x-exit"
              title="런처 목록으로 돌아가기"
            >
              <span>←</span>
              <span>목록</span>
            </button>
          )}
          <span
            class="dosbox-x__badge"
            title={`DOSBox-X · ${game.title} (${frameSize.width}×${frameSize.height})`}
          >
            DBX
          </span>
          <span class="dosbox-x__meta text-xs font-semibold truncate max-w-[140px]">
            {game.title}
          </span>
          <span class="dosbox-x__meta text-[11px] text-gray-400 font-mono">
            ({frameSize.width}×{frameSize.height})
          </span>

          {/* Snapshot Slots */}
          <div class="dosbox-x__slots">
            {SNAPSHOT_SLOTS.map((slot) => (
              <button
                key={slot}
                type="button"
                disabled={!isReady || isBusySnapshot}
                onClick={() => selectSlot(slot)}
                data-testid={`snapshot-slot-${slot}`}
                class={`dosbox-x__slot-btn ${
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
            class="dosbox-x__btn font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white shadow-sm"
            title="현재 메모리/화면 상태를 스냅샷으로 저장 (F6)"
          >
            <span>📸</span>
            <span>저장</span>
          </button>

          <button
            type="button"
            disabled={!isReady || isBusySnapshot}
            onClick={() => void handleLoadSnapshot()}
            data-testid="snapshot-load-btn"
            class="dosbox-x__btn font-semibold bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white shadow-sm"
            title="저장된 스냅샷을 즉시 복원 (F7)"
          >
            <span>⏪</span>
            <span>로드</span>
          </button>
        </div>

        {/* Bottom / Right Group: Touch Click Mode, Auto-Landscape, Mute, Fullscreen */}
        <div class="dosbox-x__toolbar-group">
          <button
            type="button"
            onClick={() => setTouchRightClickMode((prev) => !prev)}
            data-testid="touch-right-click-toggle"
            class={`dosbox-x__btn border ${
              touchRightClickMode
                ? "bg-amber-600/90 border-amber-400 text-white font-semibold"
                : "bg-gray-800 hover:bg-gray-700 text-gray-200 border-gray-700"
            }`}
            title="터치 클릭 모드 전환 (좌클릭 / 우클릭, 두 손가락 탭은 항상 우클릭)"
          >
            <span>👆</span>
            <span>{touchRightClickMode ? "우클릭" : "좌클릭"}</span>
          </button>

          {isTouchPrimary && (
            <button
              type="button"
              onClick={toggleAutoLandscape}
              class={`dosbox-x__btn border ${
                autoLandscape
                  ? "bg-emerald-600/30 border-emerald-500/60 text-emerald-300"
                  : "bg-gray-800 hover:bg-gray-700 text-gray-400 border-gray-700"
              }`}
              title={
                autoLandscape
                  ? "자동 가로(랜드스케이프) 모드 ON (누르면 해제)"
                  : "자동 가로(랜드스케이프) 모드 OFF (누르면 가로 고정)"
              }
            >
              <span>📱</span>
              <span>가로</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleToggleMute}
            class="dosbox-x__btn bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700"
            title="음소거 토글"
          >
            <span>{isMuted ? "🔇" : "🔊"}</span>
          </button>

          <button
            type="button"
            onClick={handleFullscreen}
            class={`dosbox-x__btn border ${
              isFullscreen
                ? "bg-violet-600/40 border-violet-400 text-white"
                : "bg-gray-800 hover:bg-gray-700 text-gray-200 border-gray-700"
            }`}
            title="전체화면"
          >
            <span>⛶</span>
          </button>
        </div>
      </header>

      {/* Emulator Canvas Area */}
      <main
        ref={screenContainerRef}
        class="relative flex-1 min-h-0 flex items-center justify-center overflow-hidden bg-black"
        style={{ touchAction: "none" }}
      >
        <canvas
          ref={canvasRef}
          data-testid="dosbox-x-canvas"
          class="block cursor-none select-none"
          style={{
            width: `${displaySize.width}px`,
            height: `${displaySize.height}px`,
            imageRendering: "pixelated",
            touchAction: "none",
            WebkitTouchCallout: "none",
            WebkitUserSelect: "none",
          }}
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

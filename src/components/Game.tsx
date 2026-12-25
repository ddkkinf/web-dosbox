/* eslint-disable @typescript-eslint/no-explicit-any */
import fileDialog from "file-dialog";
import { saveAs } from "file-saver";
import nipple from "nipplejs";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";

import { createDos } from "../dos/create-dos";
import {
  DosFsWatcher,
  readDosFsFileCaseInsensitive,
  watchDosFsDirectoryChanges,
  writeDosFsFileCaseInsensitive,
} from "../dos/dos-fs";
import {
  applyHighRewardFixes,
  isHighRewardGame,
  resolveHighRewardMouseYScale,
} from "../dos/high-reward";
import { applyPoksoSamFixes } from "../dos/pokso-sam";
import {
  EventHandler,
  blockAddEventListener,
  createKeyboardEvent,
  getBlockedHandler,
  restoreAddEventListener,
} from "../event";
import {
  GameConfig,
  GameRuntimeSource,
  MountProgress,
  RollbackDriveSaveResult,
} from "../sources";
import {
  detectTouchPrimaryDevice,
  isPortraitViewport,
  lockLandscapeOrientation,
  releaseMobileLandscape,
  requestMobileLandscape,
  unlockOrientation,
} from "../utils/mobile-orientation";
import { SaveHistoryModal } from "./SaveHistoryModal";
import { VirtualKeyboard } from "./VirtualKeyboard";

const JOYSTICK_MAPS = [
  105, // ArrowRightUp
  104, // ArrowUp
  103, // ArrowLeftUp
  100, // ArrowLeft
  97, // ArrowLeftDown
  98, // ArrowDown
  99, // ArrowRightDown
  102, // ArrowRight
];

/**
 * Complete physical KeyboardEvent.code -> DOM keyCode table matching
 * js-dos wdosbox.js (SDL.lookupKeyCodeForEvent / SDL.keyCodes) and
 * DOSBox DefaultKeys. Ensures Korean IME (e.keyCode === 229) never breaks input.
 */
const CODE_TO_KEYCODE: Record<string, number> = {
  Escape: 27,
  F1: 112,
  F2: 113,
  F3: 114,
  F4: 115,
  F5: 116,
  F6: 117,
  F7: 118,
  F8: 119,
  F9: 120,
  F10: 121,
  F11: 122,
  F12: 123,

  Backquote: 192,
  Digit1: 49,
  Digit2: 50,
  Digit3: 51,
  Digit4: 52,
  Digit5: 53,
  Digit6: 54,
  Digit7: 55,
  Digit8: 56,
  Digit9: 57,
  Digit0: 48,
  Minus: 173,
  Equal: 187,
  Backspace: 8,

  Tab: 9,
  KeyQ: 81,
  KeyW: 87,
  KeyE: 69,
  KeyR: 82,
  KeyT: 84,
  KeyY: 89,
  KeyU: 85,
  KeyI: 73,
  KeyO: 79,
  KeyP: 80,
  BracketLeft: 219,
  BracketRight: 221,
  Backslash: 220,

  CapsLock: 20,
  KeyA: 65,
  KeyS: 83,
  KeyD: 68,
  KeyF: 70,
  KeyG: 71,
  KeyH: 72,
  KeyJ: 74,
  KeyK: 75,
  KeyL: 76,
  Semicolon: 59,
  Quote: 222,
  Enter: 13,

  ShiftLeft: 16,
  ShiftRight: 16,
  KeyZ: 90,
  KeyX: 88,
  KeyC: 67,
  KeyV: 86,
  KeyB: 66,
  KeyN: 78,
  KeyM: 77,
  Comma: 188,
  Period: 190,
  Slash: 191,

  ControlLeft: 17,
  ControlRight: 17,
  AltLeft: 18,
  AltRight: 18,
  Space: 32,

  Insert: 45,
  Delete: 46,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,

  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,

  NumLock: 144,
  ScrollLock: 145,
  Pause: 19,
  NumpadDivide: 111,
  NumpadMultiply: 106,
  NumpadSubtract: 109,
  NumpadAdd: 107,
  NumpadEnter: 13,
  NumpadDecimal: 110,
  Numpad0: 96,
  Numpad1: 97,
  Numpad2: 98,
  Numpad3: 99,
  Numpad4: 100,
  Numpad5: 101,
  Numpad6: 102,
  Numpad7: 103,
  Numpad8: 104,
  Numpad9: 105,
};

const CODE_TO_LOCATION: Record<string, number> = {
  ShiftLeft: 1,
  ControlLeft: 1,
  AltLeft: 1,
  ShiftRight: 2,
  ControlRight: 2,
  AltRight: 2,
};

/**
 * Default Tenkeyless & Numpad alias map (used by Uncharted Waters 2, Eiketsuden, etc.)
 */
const DEFAULT_KEY_ALIAS: Record<string, number> = {
  KeyR: 107, // +
  KeyE: 109, // -
  KeyW: 106, // *
  KeyQ: 111, // /

  // Tenkeyless 8-way Numpad (UIO/JKL/M,. -> Numpad 789/456/123)
  KeyU: 103, // Numpad7 (LeftUp)
  KeyI: 104, // Numpad8 (Up)
  KeyO: 105, // Numpad9 (RightUp)
  KeyJ: 100, // Numpad4 (Left)
  KeyK: 101, // Numpad5 (Center)
  KeyL: 102, // Numpad6 (Right)
  KeyM: 97, // Numpad1 (LeftDown)
  Comma: 98, // Numpad2 (Down)
  Period: 99, // Numpad3 (RightDown)

  ArrowLeftDown: 97,
  ArrowRightDown: 99,
  ArrowLeftUp: 103,
  ArrowRightUp: 105,

  Enter: 13,
  NumpadEnter: 13,
  ArrowLeft: 100, // Numpad4
  ArrowUp: 104, // Numpad8
  ArrowRight: 102, // Numpad6
  ArrowDown: 98, // Numpad2
};

/**
 * Prince of Persia 8-way directional & tenkeyless alias map.
 * Uses extended navigation keyCodes (Home=36/0x47, Up=38/0x48, PageUp=33/0x49,
 * Left=37/0x4B, Down=40/0x50, Right=39/0x4D) which set the exact same hardware
 * scan codes in PRINCE.EXE's INT 09h table without triggering BIOS shifted-numpad
 * ASCII digits when Shift (action/careful step/grab/sword) is held.
 */
const PRINCE_KEY_ALIAS: Record<string, number> = {
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,

  // Tenkeyless 8-way keypad (U=<7> Left-Up Jump, I=<8> Up, O=<9> Right-Up Jump)
  KeyU: 36, // Home (scancode 0x47 == Numpad7)
  KeyI: 38, // Up (scancode 0x48 == Numpad8)
  KeyO: 33, // PageUp (scancode 0x49 == Numpad9)
  KeyJ: 37, // Left (scancode 0x4B == Numpad4)
  KeyK: 40, // Down (scancode 0x50 == Numpad2)
  KeyL: 39, // Right (scancode 0x4D == Numpad6)
  KeyM: 35, // End (scancode 0x4F == Numpad1)
  Comma: 40, // Down (scancode 0x50 == Numpad2)
  Period: 34, // PageDown (scancode 0x51 == Numpad3)

  // Physical Numpad -> Extended nav equivalents for Shift compatibility
  Numpad7: 36,
  Numpad8: 38,
  Numpad9: 33,
  Numpad4: 37,
  Numpad5: 40,
  Numpad6: 39,
  Numpad1: 35,
  Numpad2: 40,
  Numpad3: 34,
};

const PRINCE_NUMPAD_TO_NAV: Record<number, number> = {
  103: 36, // Numpad7 -> Home (Up-Left)
  104: 38, // Numpad8 -> Up
  105: 33, // Numpad9 -> PageUp (Up-Right)
  100: 37, // Numpad4 -> Left
  101: 40, // Numpad5 -> Down
  102: 39, // Numpad6 -> Right
  97: 35, // Numpad1 -> End
  98: 40, // Numpad2 -> Down
  99: 34, // Numpad3 -> PageDown
};

const TOUCH_MOVE_TO_DOWN_MS = 28;
const TOUCH_MIN_CLICK_HOLD_MS = 60;
const TOUCH_DRAG_THRESHOLD_PX = 8;
const TOUCH_RIGHT_CLICK_MAX_DRIFT_PX = 16;

export interface GameProps {
  game: GameConfig;
  source: GameRuntimeSource;
  onExit: () => void;
}

export function Game({ game, source, onExit }: GameProps) {
  const [width, setWidth] = useState(640);
  const [height, setHeight] = useState(480);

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

  const [mobileInputMode, setMobileInputMode] = useState<"mouse" | "joystick">(
    "mouse",
  );

  const [joystickCode, setJoystickCode] = useState<number | null>(null);
  const joystickCodeBefore = useRef<number | null>(null);

  const [enabledToggleFns, setEnabledToggleFns] = useState(false);
  const [showSaveHistoryModal, setShowSaveHistoryModal] = useState(false);
  const showSaveHistoryModalRef = useRef(false);
  const [enabledToggleFullscreen, setEnabledToggleFullscreen] = useState(false);
  const [enabledToggleKeyboard, setEnabledToggleKeyboard] = useState(
    game.id.includes("water2"),
  );
  const [enabledTenkeyless, setEnabledTenkeyless] = useState(
    game.id.includes("water2") ||
      game.id.toLowerCase().includes("prince") ||
      game.entry.toUpperCase() === "KOEI.COM",
  );
  const isNativeAutolock =
    !isTouchPrimary && (game.useMouse ?? isHighRewardGame(game));
  const [isPointerLocked, setIsPointerLocked] = useState(false);
  const [autoLockMouse, setAutoLockMouse] = useState<boolean>(isNativeAutolock);
  const [mouseSens, setMouseSens] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("web-dosbox-mouse-sens"));
      return Number.isFinite(saved) && saved > 0 ? saved : 1;
    } catch {
      return 1;
    }
  });

  useEffect(() => {
    (window as any).__DOSBOX_MOUSE_SENS__ = mouseSens;
    try {
      localStorage.setItem("web-dosbox-mouse-sens", String(mouseSens));
    } catch {
      // Ignore storage error
    }
  }, [mouseSens]);

  const dosMouseLockedRef = useRef(false);

  const syncDosMouseCapture = useCallback(
    (locked: boolean) => {
      // When native DOSBox autolock=true is enabled, DOSBox itself syncs sdl.mouse.locked
      // via emscripten pointerlockchange callback. Sending Ctrl+F10 would double-toggle it.
      if (isNativeAutolock) return;
      if (locked !== dosMouseLockedRef.current && keydownHandlers.current.length > 0) {
        dosMouseLockedRef.current = locked;
        // Send Ctrl+F10 to toggle DOSBox internal sdl.mouse.locked (relative vs absolute mode)
        const ctrlDown = createKeyboardEvent("keydown", 17, 1);
        const f10Down = createKeyboardEvent("keydown", 121, 0);
        const f10Up = createKeyboardEvent("keyup", 121, 0);
        const ctrlUp = createKeyboardEvent("keyup", 17, 1);
        keydownHandlers.current.forEach((h) => h(ctrlDown));
        keydownHandlers.current.forEach((h) => h(f10Down));
        keyupHandlers.current.forEach((h) => h(f10Up));
        keyupHandlers.current.forEach((h) => h(ctrlUp));
      }
    },
    [isNativeAutolock],
  );

  const requestCanvasPointerLock = useCallback(() => {
    const el = canvas.current;
    if (!el || typeof el.requestPointerLock !== "function") return;
    if (document.pointerLockElement === el) return;
    try {
      Promise.resolve(el.requestPointerLock()).catch(() => {
        // Ignore browser SecurityError if user re-clicks immediately after ESC
      });
    } catch {
      // Ignore sync pointer lock errors
    }
  }, []);

  useEffect(() => {
    (window as any).__DOSBOX_MOUSE_Y_SCALE__ =
      resolveHighRewardMouseYScale(game);
    return () => {
      (window as any).__DOSBOX_MOUSE_Y_SCALE__ = 1;
    };
  }, [game]);

  useEffect(() => {
    const onPointerLockChange = () => {
      const locked = document.pointerLockElement === canvas.current;
      setIsPointerLocked(locked);
      syncDosMouseCapture(locked);
    };
    const onWindowBlur = () => {
      // DOSBox automatically unlocks sdl.mouse.locked on window blur
      dosMouseLockedRef.current = false;
    };
    document.addEventListener("pointerlockchange", onPointerLockChange);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("pointerlockchange", onPointerLockChange);
      window.removeEventListener("blur", onWindowBlur);
      if (document.pointerLockElement === canvas.current) {
        document.exitPointerLock?.();
      }
    };
  }, [syncDosMouseCapture]);

  const screen = useRef<HTMLDivElement>(null);
  const canvasContainer = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const mobileController = useRef<HTMLDivElement>(null);

  const isClearExit = useRef(false);
  const keydownHandlers = useRef<EventHandler[]>([]);
  const keyupHandlers = useRef<EventHandler[]>([]);
  const pressedKeysRef = useRef<
    Map<string, { keyCode: number; location: number }>
  >(new Map());

  const dosFsRef = useRef<any>(null);
  const ciRef = useRef<any>(null);
  const watcherRef = useRef<DosFsWatcher | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSavesCountRef = useRef<number>(0);

  const saveFile = game.saveFile || "SAVE.DAT";
  const [mountProgress, setMountProgress] = useState<MountProgress | null>(
    null,
  );

  const [toastMessage, setToastMessage] = useState<string | undefined>();
  const [innerToastMessage, setInnerToastMessage] = useState<
    string | undefined
  >();

  useEffect(() => {
    if (toastMessage) {
      setInnerToastMessage(toastMessage);
      const timeout = setTimeout(() => {
        setToastMessage(undefined);
      }, 3000);
      return () => clearTimeout(timeout);
    }
  }, [toastMessage]);

  const handleResize = useCallback(() => {
    setIsPortrait(isPortraitViewport());
    if (!screen.current) return;
    const screenWidth = screen.current.clientWidth;
    const screenHeight = screen.current.clientHeight;
    if (screenWidth <= 0 || screenHeight <= 0) return;
    if (screenWidth / 640 > screenHeight / 480) {
      setWidth(~~((screenHeight * 640) / 480));
      setHeight(screenHeight);
    } else {
      setWidth(screenWidth);
      setHeight(~~((screenWidth * 480) / 640));
    }
  }, []);

  useEffect(() => {
    const rafId = window.requestAnimationFrame(handleResize);
    return () => window.cancelAnimationFrame(rafId);
  }, [isRotatedLandscape, handleResize]);

  useEffect(() => {
    const el = screen.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      handleResize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [handleResize]);

  const handleBeforeUnload = useCallback((e: BeforeUnloadEvent) => {
    if (isClearExit.current) {
      return;
    }
    e.preventDefault();
    return (e.returnValue =
      "페이지를 벗어나면 저장하지 않은 내용이 날아갈 수 있습니다.");
  }, []);

  const handleFullScreenChange = useCallback(() => {
    setEnabledToggleFullscreen(!!window.document.fullscreenElement);
  }, []);

  const isPrinceGame = game.id.toLowerCase().includes("prince");

  const handleKeyDown = useCallback(
    (code: number, location = 0) => {
      const resolvedCode =
        isPrinceGame && PRINCE_NUMPAD_TO_NAV[code] !== undefined
          ? PRINCE_NUMPAD_TO_NAV[code]
          : code;
      const event = createKeyboardEvent("keydown", resolvedCode, location);
      keydownHandlers.current.forEach((handler) => handler(event));
    },
    [isPrinceGame],
  );

  const handleKeyUp = useCallback(
    (code: number, location = 0) => {
      const resolvedCode =
        isPrinceGame && PRINCE_NUMPAD_TO_NAV[code] !== undefined
          ? PRINCE_NUMPAD_TO_NAV[code]
          : code;
      const event = createKeyboardEvent("keyup", resolvedCode, location);
      keyupHandlers.current.forEach((handler) => handler(event));
    },
    [isPrinceGame],
  );

  const resolveKeyMapping = useCallback(
    (e: KeyboardEvent): { keyCode: number; location: number } => {
      const hasModifier = e.ctrlKey || e.altKey || e.metaKey;
      const location = CODE_TO_LOCATION[e.code] ?? e.location ?? 0;

      if (!hasModifier) {
        if (isPrinceGame) {
          // Always convert physical Numpad 1..9 to extended nav keys in Prince of Persia so Shift+Numpad works
          if (e.code.startsWith("Numpad") && PRINCE_KEY_ALIAS[e.code] !== undefined) {
            return { keyCode: PRINCE_KEY_ALIAS[e.code], location: 0 };
          }
          // Apply U/I/O/J/K/L/M/,/. tenkeyless mapping when enabled (preserving Shift+L cheat)
          if (enabledTenkeyless && !(e.shiftKey && e.code === "KeyL")) {
            const princeAlias = PRINCE_KEY_ALIAS[e.code];
            if (princeAlias !== undefined) {
              return { keyCode: princeAlias, location: 0 };
            }
          }
        } else if (enabledTenkeyless) {
          const alias = DEFAULT_KEY_ALIAS[e.code];
          if (alias !== undefined) {
            return { keyCode: alias, location: 0 };
          }
        }
      }

      const physicalCode =
        CODE_TO_KEYCODE[e.code] ?? (e.keyCode !== 229 ? e.keyCode : 0);
      return { keyCode: physicalCode, location };
    },
    [enabledTenkeyless, isPrinceGame],
  );

  const releaseAllPressedKeys = useCallback(() => {
    pressedKeysRef.current.forEach(({ keyCode, location }) => {
      const event = createKeyboardEvent("keyup", keyCode, location);
      keyupHandlers.current.forEach((handler) => handler(event));
    });
    pressedKeysRef.current.clear();
  }, []);

  const handleDocumentKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (showSaveHistoryModalRef.current) {
        if (e.key === "Escape") {
          setShowSaveHistoryModal(false);
        }
        return;
      }
      // Allow browser DevTools shortcuts (F12, Cmd+Option+I)
      if (e.metaKey) {
        return;
      }
      e.preventDefault();

      const existing = pressedKeysRef.current.get(e.code);
      if (existing) {
        handleKeyDown(existing.keyCode, existing.location);
        return;
      }

      const mapped = resolveKeyMapping(e);
      if (!mapped.keyCode) {
        return;
      }
      pressedKeysRef.current.set(e.code, mapped);
      handleKeyDown(mapped.keyCode, mapped.location);
    },
    [handleKeyDown, resolveKeyMapping],
  );

  const handleDocumentKeyUp = useCallback(
    (e: KeyboardEvent) => {
      if (showSaveHistoryModalRef.current) {
        return;
      }
      const existing = pressedKeysRef.current.get(e.code);
      if (existing) {
        e.preventDefault();
        pressedKeysRef.current.delete(e.code);
        handleKeyUp(existing.keyCode, existing.location);
        return;
      }

      const mapped = resolveKeyMapping(e);
      if (mapped.keyCode) {
        e.preventDefault();
        handleKeyUp(mapped.keyCode, mapped.location);
      }
    },
    [handleKeyUp, resolveKeyMapping],
  );

  useEffect(() => {
    if (joystickCode === joystickCodeBefore.current) {
      return;
    }
    if (joystickCodeBefore.current) {
      handleKeyUp(joystickCodeBefore.current);
    }
    if (joystickCode) {
      handleKeyDown(joystickCode);
    }
    joystickCodeBefore.current = joystickCode;
  }, [joystickCode, joystickCodeBefore, handleKeyDown, handleKeyUp]);

  useEffect(() => {
    if (mobileInputMode !== "joystick" || !mobileController.current) {
      setJoystickCode(null);
      return;
    }

    const joystick = nipple.create({
      zone: mobileController.current,
    });

    joystick.on("move", (_, data) => {
      if (data.force > 0.3) {
        const angle = isRotatedLandscapeRef.current
          ? (data.angle.degree + 90) % 360
          : data.angle.degree;
        setJoystickCode(
          JOYSTICK_MAPS[(Math.floor((angle - 22.5) / 45) + 8) % 8],
        );
      } else {
        setJoystickCode(null);
      }
    });

    joystick.on("end", () => {
      setJoystickCode(null);
    });

    return () => {
      setJoystickCode(null);
      joystick.destroy();
    };
  }, [mobileInputMode]);

  // Translate touch gestures on the game canvas into reliable DOSBox mouse events:
  // - Single tap: move DOS cursor to tap position -> left click (held >= 60ms so polling games catch it)
  // - Single-finger drag: left-button drag across the canvas
  // - Two-finger tap: right click (cancel / menu in DOS games)
  useEffect(() => {
    const container = canvasContainer.current;
    if (!container || mobileInputMode !== "mouse") return;

    const state: {
      activeTouchId: number | null;
      button: 0 | 2;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      downFired: boolean;
      downAt: number;
      pendingRelease: boolean;
      downTimer: number | null;
      upTimer: number | null;
    } = {
      activeTouchId: null,
      button: 0,
      startX: 0,
      startY: 0,
      lastX: 0,
      lastY: 0,
      downFired: false,
      downAt: 0,
      pendingRelease: false,
      downTimer: null,
      upTimer: null,
    };

    const dispatchMouse = (
      type: "mousemove" | "mousedown" | "mouseup",
      clientX: number,
      clientY: number,
      button: 0 | 2 = 0,
      buttons = 0,
    ) => {
      const el = canvas.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      let clampedX: number;
      let clampedY: number;
      if (isRotatedLandscapeRef.current) {
        const uPhys = Math.max(
          0,
          Math.min(1, (clientX - rect.left) / rect.width),
        );
        const vPhys = Math.max(
          0,
          Math.min(1, (clientY - rect.top) / rect.height),
        );
        const uCanvas = vPhys;
        const vCanvas = 1 - uPhys;
        clampedX = rect.left + uCanvas * Math.max(0, rect.width - 1);
        clampedY = rect.top + vCanvas * Math.max(0, rect.height - 1);
      } else {
        clampedX = Math.max(rect.left, Math.min(rect.right - 1, clientX));
        clampedY = Math.max(rect.top, Math.min(rect.bottom - 1, clientY));
      }
      const scrollX =
        typeof window.scrollX !== "undefined"
          ? window.scrollX
          : window.pageXOffset;
      const scrollY =
        typeof window.scrollY !== "undefined"
          ? window.scrollY
          : window.pageYOffset;
      const pageX = clampedX + scrollX;
      const pageY = clampedY + scrollY;
      const mouseEvent = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: clampedX,
        clientY: clampedY,
        screenX: clampedX,
        screenY: clampedY,
        button,
        buttons,
      });
      // Ensure pageX/pageY match clientX/clientY + scroll on WebKit/iOS Safari
      // where synthetic MouseEvent.pageX/pageY can otherwise default to 0.
      if (mouseEvent.pageX !== pageX) {
        Object.defineProperty(mouseEvent, "pageX", { value: pageX });
      }
      if (mouseEvent.pageY !== pageY) {
        Object.defineProperty(mouseEvent, "pageY", { value: pageY });
      }
      el.dispatchEvent(mouseEvent);
    };

    const scheduleRelease = (delayMs: number) => {
      if (state.upTimer !== null) {
        window.clearTimeout(state.upTimer);
        state.upTimer = null;
      }
      if (delayMs <= 0) {
        if (state.downFired) {
          dispatchMouse("mouseup", state.lastX, state.lastY, state.button, 0);
          state.downFired = false;
        }
        state.activeTouchId = null;
        state.pendingRelease = false;
        return;
      }
      state.upTimer = window.setTimeout(() => {
        state.upTimer = null;
        if (state.downFired) {
          dispatchMouse("mouseup", state.lastX, state.lastY, state.button, 0);
          state.downFired = false;
        }
        state.activeTouchId = null;
        state.pendingRelease = false;
      }, delayMs);
    };

    const scheduleMouseDown = () => {
      if (state.downTimer !== null) {
        window.clearTimeout(state.downTimer);
        state.downTimer = null;
      }
      state.downTimer = window.setTimeout(() => {
        state.downTimer = null;
        const buttonsMask = state.button === 0 ? 1 : 2;
        dispatchMouse(
          "mousedown",
          state.lastX,
          state.lastY,
          state.button,
          buttonsMask,
        );
        state.downFired = true;
        state.downAt = performance.now();
        if (state.pendingRelease) {
          state.pendingRelease = false;
          scheduleRelease(TOUCH_MIN_CLICK_HOLD_MS);
        }
      }, TOUCH_MOVE_TO_DOWN_MS);
    };

    const flushPendingTap = (completeQuickTap: boolean) => {
      if (state.downTimer !== null) {
        window.clearTimeout(state.downTimer);
        state.downTimer = null;
        if (completeQuickTap && state.pendingRelease) {
          const buttonsMask = state.button === 0 ? 1 : 2;
          dispatchMouse(
            "mousedown",
            state.lastX,
            state.lastY,
            state.button,
            buttonsMask,
          );
          dispatchMouse("mouseup", state.lastX, state.lastY, state.button, 0);
        }
      }
      if (state.upTimer !== null) {
        window.clearTimeout(state.upTimer);
        state.upTimer = null;
      }
      if (state.downFired) {
        dispatchMouse("mouseup", state.lastX, state.lastY, state.button, 0);
        state.downFired = false;
      }
      state.activeTouchId = null;
      state.pendingRelease = false;
    };

    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };

    const onTouchStart = (e: TouchEvent) => {
      // Prevent Emscripten SDL's raw touchstart listener and browser synthetic click/zoom
      e.preventDefault();
      e.stopPropagation();

      if (e.target !== canvas.current && state.activeTouchId === null) {
        return;
      }

      if (e.touches.length >= 2) {
        if (state.activeTouchId === null) {
          const first = e.touches[0];
          state.activeTouchId = first.identifier;
          state.button = 2;
          state.startX = state.lastX = first.clientX;
          state.startY = state.lastY = first.clientY;
          state.downFired = false;
          state.downAt = 0;
          state.pendingRelease = false;
          dispatchMouse("mousemove", first.clientX, first.clientY, 0, 0);
          scheduleMouseDown();
          return;
        }

        if (!state.downFired) {
          state.button = 2;
          scheduleMouseDown();
          return;
        }

        const drift = Math.hypot(
          state.lastX - state.startX,
          state.lastY - state.startY,
        );
        if (state.button === 0 && drift <= TOUCH_RIGHT_CLICK_MAX_DRIFT_PX) {
          // Convert early two-finger tap into right click
          dispatchMouse("mouseup", state.lastX, state.lastY, 0, 0);
          state.button = 2;
          dispatchMouse("mousedown", state.lastX, state.lastY, 2, 2);
          state.downFired = true;
          state.downAt = performance.now();
        }
        return;
      }

      // Single-finger tap: flush any unfinished previous tap so double-tap works cleanly
      flushPendingTap(true);

      const touch = e.changedTouches[0] || e.touches[0];
      if (!touch) return;

      state.activeTouchId = touch.identifier;
      state.button = 0;
      state.startX = state.lastX = touch.clientX;
      state.startY = state.lastY = touch.clientY;
      state.downFired = false;
      state.downAt = 0;
      state.pendingRelease = false;

      // Move DOS cursor to the touched coordinate first, then press left mouse button
      dispatchMouse("mousemove", touch.clientX, touch.clientY, 0, 0);
      scheduleMouseDown();
    };

    const onTouchMove = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (state.activeTouchId === null) return;
      const touch =
        findTouch(e.touches, state.activeTouchId) ||
        findTouch(e.changedTouches, state.activeTouchId);
      if (!touch) return;

      state.lastX = touch.clientX;
      state.lastY = touch.clientY;

      if (!state.downFired && state.downTimer !== null) {
        const dist = Math.hypot(
          touch.clientX - state.startX,
          touch.clientY - state.startY,
        );
        if (dist >= TOUCH_DRAG_THRESHOLD_PX) {
          window.clearTimeout(state.downTimer);
          state.downTimer = null;
          const buttonsMask = state.button === 0 ? 1 : 2;
          dispatchMouse(
            "mousedown",
            state.startX,
            state.startY,
            state.button,
            buttonsMask,
          );
          state.downFired = true;
          state.downAt = performance.now();
        }
      }

      const buttonsMask = state.downFired ? (state.button === 0 ? 1 : 2) : 0;
      dispatchMouse("mousemove", touch.clientX, touch.clientY, 0, buttonsMask);
    };

    const onTouchEnd = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (state.activeTouchId === null) return;
      const ended = findTouch(e.changedTouches, state.activeTouchId);
      if (!ended && e.touches.length > 0) return;

      if (ended) {
        state.lastX = ended.clientX;
        state.lastY = ended.clientY;
      }

      if (!state.downFired) {
        if (state.downTimer !== null) {
          state.pendingRelease = true;
        } else {
          state.activeTouchId = null;
        }
        return;
      }

      const elapsed = performance.now() - state.downAt;
      const remaining = Math.max(0, TOUCH_MIN_CLICK_HOLD_MS - elapsed);
      scheduleRelease(remaining);
    };

    const onTouchCancel = (e: TouchEvent) => {
      e.preventDefault();
      e.stopPropagation();
      flushPendingTap(false);
    };

    const opts: AddEventListenerOptions = { capture: true, passive: false };
    container.addEventListener("touchstart", onTouchStart, opts);
    container.addEventListener("touchmove", onTouchMove, opts);
    container.addEventListener("touchend", onTouchEnd, opts);
    container.addEventListener("touchcancel", onTouchCancel, opts);

    return () => {
      container.removeEventListener("touchstart", onTouchStart, true);
      container.removeEventListener("touchmove", onTouchMove, true);
      container.removeEventListener("touchend", onTouchEnd, true);
      container.removeEventListener("touchcancel", onTouchCancel, true);
      flushPendingTap(false);
    };
  }, [mobileInputMode]);

  useEffect(() => {
    handleResize();

    document.addEventListener("fullscreenchange", handleFullScreenChange);
    window.addEventListener("resize", handleResize);
    window.addEventListener("orientationchange", handleResize);
    window.visualViewport?.addEventListener("resize", handleResize);
    window.addEventListener("beforeunload", handleBeforeUnload);

    let disposed = false;
    let watcher: DosFsWatcher | undefined;

    const boot = async () => {
      if (!canvas.current) return;

      blockAddEventListener(document, ["keydown", "keyup", "keypress"]);

      try {
        const { fs, main } = await createDos(canvas.current, {
          cycles: game.cycles,
          autolock: isNativeAutolock,
        });
        if (disposed) return;
        dosFsRef.current = fs;

        await source.mountToDosFs(fs, (progress) => {
          if (!disposed) {
            setMountProgress(progress);
          }
        });
        if (disposed) return;
        setMountProgress(null);
        applyHighRewardFixes(fs, game, { unlockedMouseMode: isTouchPrimary });
        applyPoksoSamFixes(fs, game);

        watcher = watchDosFsDirectoryChanges(
          fs,
          (changedFiles) => {
            pendingSavesCountRef.current += 1;
            saveQueueRef.current = saveQueueRef.current
              .then(async () => {
                try {
                  const savedNames: string[] = [];
                  for (const item of changedFiles) {
                    const res = await source.saveFile(item.relPath, item.bytes);
                    savedNames.push(res.relPath);
                  }
                  if (!disposed && savedNames.length > 0) {
                    setToastMessage(
                      `${source.storageLabel}에 저장됨: ${savedNames.join(", ")}`,
                    );
                    isClearExit.current = true;
                    setTimeout(() => {
                      isClearExit.current = false;
                    }, 5000);
                  }
                } catch (err) {
                  console.error("Save sync error:", err);
                  if (!disposed) {
                    setToastMessage(
                      `${source.storageLabel} 세이브 동기화 중 오류가 발생했습니다.`,
                    );
                  }
                } finally {
                  pendingSavesCountRef.current = Math.max(
                    0,
                    pendingSavesCountRef.current - 1,
                  );
                }
              });
          },
          { debounceMs: source.syncDebounceMs },
        );
        watcherRef.current = watcher;

        const dosEntry = game.entry.replace(/\//g, "\\");
        const entryCmd = dosEntry.toUpperCase().endsWith(".BAT")
          ? `CALL ${dosEntry}`
          : dosEntry;
        const isLogh4 =
          game.id.toLowerCase().includes("logh4") ||
          game.title.includes("은하영웅전설") ||
          /^(EUN(4|388|210)\.BAT|G4X\.EXE)$/i.test(game.entry);
        const launchArgs: string[] = [];
        if (isLogh4) {
          // Reserve low 64KB conventional memory so SYN388/SYNPLAY/G4X don't corrupt DOS MCB chain when FM sound is enabled
          launchArgs.push("-c", "loadfix -64");
        }
        launchArgs.push("-c", entryCmd, "-c", "@ECHO __WEB_DOSBOX_EXIT__");
        const ci = await main(launchArgs);
        ciRef.current = ci;
        if (disposed) {
          ci?.exit?.();
          return;
        }

        let stdoutBuf = "";
        let exitingFromDos = false;
        ci?.listenStdout?.((text: string) => {
          stdoutBuf = (stdoutBuf + text).slice(-512);
          if (
            stdoutBuf.includes("__WEB_DOSBOX_EXIT__") &&
            !disposed &&
            !exitingFromDos
          ) {
            exitingFromDos = true;
            watcherRef.current?.flushNow();
            if (pendingSavesCountRef.current > 0) {
              setToastMessage(
                `${source.storageLabel}에 세이브 동기화를 마무리하는 중...`,
              );
            }
            saveQueueRef.current.finally(() => {
              if (!disposed) {
                isClearExit.current = true;
                onExit();
              }
            });
          }
        });

        keydownHandlers.current = getBlockedHandler(document, "keydown");
        keyupHandlers.current = getBlockedHandler(document, "keyup");
        restoreAddEventListener(document);

        if (document.pointerLockElement === canvas.current) {
          syncDosMouseCapture(true);
        }

        document.addEventListener("keydown", handleDocumentKeyDown);
        document.addEventListener("keyup", handleDocumentKeyUp);
        window.addEventListener("blur", releaseAllPressedKeys);
        window.focus();
      } catch (err) {
        restoreAddEventListener(document);
        setMountProgress(null);
        console.error("Failed to start game:", err);
        setToastMessage(
          err instanceof Error
            ? `구동 오류: ${err.message}`
            : "게임을 시작하는 중 오류가 발생했습니다.",
        );
      }
    };

    boot();

    return () => {
      watcher?.flushNow();
      watcher?.stop();
      watcherRef.current = null;
      disposed = true;
      try {
        ciRef.current?.exit?.();
      } catch {
        // Ignore runtime exit errors
      }
      source.dispose?.();
      document.removeEventListener("keydown", handleDocumentKeyDown);
      document.removeEventListener("keyup", handleDocumentKeyUp);
      window.removeEventListener("blur", releaseAllPressedKeys);
      document.removeEventListener("fullscreenchange", handleFullScreenChange);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("orientationchange", handleResize);
      window.visualViewport?.removeEventListener("resize", handleResize);
      if (isTouchPrimary) {
        releaseMobileLandscape();
      }
    };
  }, [
    game,
    source,
    isTouchPrimary,
    handleResize,
    handleBeforeUnload,
    handleFullScreenChange,
    handleDocumentKeyDown,
    handleDocumentKeyUp,
    releaseAllPressedKeys,
  ]);

  useEffect(() => {
    showSaveHistoryModalRef.current = showSaveHistoryModal;
    if (showSaveHistoryModal) {
      releaseAllPressedKeys();
      if (document.pointerLockElement === canvas.current) {
        document.exitPointerLock?.();
      }
    }
  }, [releaseAllPressedKeys, showSaveHistoryModal]);

  const handleSaveHistoryRolledBack = useCallback(
    (result: RollbackDriveSaveResult) => {
      if (result.gameId === game.id && dosFsRef.current) {
        try {
          const actualRel = writeDosFsFileCaseInsensitive(
            dosFsRef.current,
            result.relPath,
            result.bytes,
          );
          watcherRef.current?.markClean(actualRel, result.bytes);
          source.syncAfterExternalRestore?.(
            result.relPath,
            result.bytes,
            result.updatedMeta,
          );
        } catch (err) {
          console.warn("Failed to apply rolled-back save to live DOS FS:", err);
        }
      }
      setToastMessage(
        `${result.relPath} 롤백 완료 (게임 내 불러오기 또는 재시작으로 반영)`,
      );
    },
    [game.id, source],
  );

  const toggleFns = useCallback(() => {
    setEnabledToggleFns(!enabledToggleFns);
  }, [enabledToggleFns]);

  const toggleFullscreen = useCallback(() => {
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
      if ((navigator as any).keyboard) {
        (navigator as any).keyboard.lock(["Escape"]);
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
      setToastMessage("가로(랜드스케이프) 모드 ON");
    } else {
      unlockOrientation();
      setToastMessage("가로(랜드스케이프) 자동 고정 OFF");
    }
  }, [autoLandscape]);

  const handleExitGame = useCallback(async () => {
    if (confirm("게임을 종료하고 런처 화면으로 돌아가시겠습니까?")) {
      watcherRef.current?.flushNow();
      if (pendingSavesCountRef.current > 0) {
        setToastMessage(
          `${source.storageLabel}에 세이브 동기화를 마무리하는 중...`,
        );
        await saveQueueRef.current;
      }
      isClearExit.current = true;
      onExit();
    }
  }, [onExit, source.storageLabel]);

  const resetGame = useCallback(async () => {
    if (
      !confirm(
        "세이브를 초기 상태로 되돌리면 진행 중인 저장 데이터가 초기화됩니다.\n계속 진행하시겠습니까?",
      )
    ) {
      return;
    }

    try {
      const res = await source.resetSaves();
      setToastMessage(res.message);
    } catch (err) {
      console.error("Reset error:", err);
      setToastMessage(
        err instanceof Error ? err.message : "세이브 초기화에 실패했습니다.",
      );
    }
  }, [source]);

  const downloadSaveFile = useCallback(async () => {
    if (dosFsRef.current) {
      const liveFound = readDosFsFileCaseInsensitive(dosFsRef.current, saveFile);
      if (liveFound) {
        const url = URL.createObjectURL(
          new Blob([liveFound.bytes as unknown as BlobPart], {
            type: "application/octet-stream",
          }),
        );
        saveAs(url, liveFound.relPath.split("/").pop() || saveFile);
        return;
      }
    }

    if (source.readSavedFile) {
      const data = await source.readSavedFile(saveFile);
      if (data) {
        const url = URL.createObjectURL(
          new Blob([data as unknown as BlobPart], {
            type: "application/octet-stream",
          }),
        );
        saveAs(url, saveFile);
        return;
      }
    }

    setToastMessage(`세이브 파일(${saveFile})을 찾을 수 없습니다.`);
  }, [saveFile, source]);

  const uploadSaveFile = useCallback(async () => {
    if (
      !confirm(
        "세이브 파일을 불러오면 현재 진행 중인 세이브가 덮어씌워집니다.\n계속 진행하시겠습니까?",
      )
    ) {
      return;
    }
    const files = await fileDialog();
    if (!files[0]) {
      return;
    }

    const bytes = new Uint8Array(await files[0].arrayBuffer());
    const targetName = game.saveFile || files[0].name || saveFile;

    try {
      if (dosFsRef.current) {
        writeDosFsFileCaseInsensitive(dosFsRef.current, targetName, bytes);
      }

      const res = await source.saveFile(targetName, bytes);
      setToastMessage(
        `${source.storageLabel}(${res.relPath})에 세이브가 복원되었습니다.`,
      );
    } catch (err) {
      console.error("Upload save error:", err);
      setToastMessage("세이브 파일 복원에 실패했습니다.");
    }
  }, [game.saveFile, saveFile, source]);

  const captureCoverImage = useCallback(async () => {
    if (!canvas.current) return;
    try {
      const dataUrl = canvas.current.toDataURL("image/png");
      const res = await fetch(dataUrl);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (source.canSaveCoverDirectly) {
        await source.saveFile("cover.png", bytes);
        setToastMessage(
          `현재 화면이 ${source.storageLabel} 썸네일(cover.png)로 저장되었습니다!`,
        );
      } else {
        saveAs(new Blob([bytes], { type: "image/png" }), `${game.id}-cover.png`);
        setToastMessage("현재 화면 스크린샷이 다운로드되었습니다.");
      }
      setEnabledToggleFns(false);
    } catch (err) {
      console.error("Screenshot error:", err);
      setToastMessage("화면 캡처 중 오류가 발생했습니다.");
    }
  }, [game.id, source]);

  const togglePointerLock = useCallback(() => {
    if (isNativeAutolock) {
      if (document.pointerLockElement === canvas.current) {
        document.exitPointerLock?.();
      } else {
        setAutoLockMouse(true);
        requestCanvasPointerLock();
        setToastMessage("마우스 게임 안 고정 ON (ESC로 해제)");
      }
      return;
    }

    if (autoLockMouse) {
      setAutoLockMouse(false);
      if (document.pointerLockElement === canvas.current) {
        document.exitPointerLock?.();
      }
      setToastMessage("마우스 고정 모드 OFF (자유 커서 모드)");
    } else {
      setAutoLockMouse(true);
      requestCanvasPointerLock();
      setToastMessage("마우스 게임 안 고정 ON (ESC로 해제)");
    }
  }, [autoLockMouse, isNativeAutolock, requestCanvasPointerLock]);

  const cycleMouseSensitivity = useCallback(() => {
    const steps = [0.5, 0.75, 1, 1.5, 2];
    const idx = steps.indexOf(mouseSens);
    const next = steps[(idx + 1) % steps.length];
    setMouseSens(next);
    setToastMessage(`마우스 감도: ${next}x`);
  }, [mouseSens]);

  const toggleKeyboard = useCallback(() => {
    setEnabledToggleKeyboard(!enabledToggleKeyboard);
  }, [enabledToggleKeyboard]);

  const ignoreStopAndPrevent = useCallback((e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  }, []);

  return (
    <div
      class={`game ${isRotatedLandscape ? "game--rotated-landscape" : ""}`}
    >
      <div class="game__header" onMouseDown={(e) => e.preventDefault()}>
        <div class="game__header__nav">
          <div class="game__header__group grow">
            <button
              type="button"
              class="game__header__item bg-red-800/60 hover:bg-red-700 active:bg-red-800"
              title="런처로 돌아가기"
              onClick={handleExitGame}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
                className="size-5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3"
                />
              </svg>
            </button>

            <button
              type="button"
              class="game__header__item"
              title="부가 메뉴"
              onClick={toggleFns}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
                className="size-5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
                />
              </svg>
            </button>
            <span class="game__header__meta text-xs text-gray-400 font-mono px-2 hidden sm:inline landscape:hidden truncate max-w-[180px]">
              {game.title}
            </span>
            <span
              class={`game__header__meta text-[10px] font-mono px-1.5 py-0.5 rounded border hidden sm:inline landscape:hidden shrink-0 ${
                game.sourceType === "google-drive"
                  ? "bg-sky-950/60 text-sky-300 border-sky-700/50"
                  : "bg-gray-900 text-amber-300/90 border-gray-700"
              }`}
              title={`세이브 저장 위치: ${source.storageLabel}`}
            >
              {game.sourceType === "google-drive" ? "☁️ Drive" : `📂 ${source.storageLabel}`}
            </span>
          </div>

          <div class="game__header__group">
            {isTouchPrimary && (
              <button
                type="button"
                class={`game__header__item px-2 text-[11px] font-mono ${
                  autoLandscape
                    ? "text-emerald-300 bg-emerald-500/20"
                    : "game__header__item--disabled"
                }`}
                title={
                  autoLandscape
                    ? "자동 가로(랜드스케이프) 모드 ON (누르면 해제)"
                    : "자동 가로(랜드스케이프) 모드 OFF (누르면 가로 고정)"
                }
                onClick={toggleAutoLandscape}
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="size-5"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3.75 7.5A2.25 2.25 0 0 1 6 5.25h12A2.25 2.25 0 0 1 20.25 7.5v9A2.25 2.25 0 0 1 18 18.75H6A2.25 2.25 0 0 1 3.75 16.5v-9ZM16.5 12h.008v.008H16.5V12Z"
                  />
                </svg>
              </button>
            )}
            {isTouchPrimary ? (
              <button
                type="button"
                class={`game__header__item px-2 text-[11px] font-mono ${
                  mobileInputMode === "mouse"
                    ? "text-sky-300 bg-sky-500/20"
                    : "text-amber-300 bg-amber-500/20"
                }`}
                title={
                  mobileInputMode === "mouse"
                    ? "터치 마우스 모드 (탭=좌클릭 · 두 손가락 탭=우클릭 · 누르면 조이스틱 전환)"
                    : "가상 조이스틱 모드 (누르면 터치 마우스 모드로 전환)"
                }
                onClick={() => {
                  const next =
                    mobileInputMode === "mouse" ? "joystick" : "mouse";
                  setMobileInputMode(next);
                  setToastMessage(
                    next === "mouse"
                      ? "👆 터치 마우스 모드 (탭=좌클릭 · 두 손가락 탭=우클릭)"
                      : "🕹️ 가상 조이스틱 모드 (드래그로 8방향 이동)",
                  );
                }}
              >
                {mobileInputMode === "mouse" ? "👆" : "🕹️"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  class={`game__header__item px-2 text-[11px] font-mono ${
                    isPointerLocked
                      ? "text-emerald-300 bg-emerald-500/20"
                      : autoLockMouse
                        ? "text-amber-300 bg-amber-500/15"
                        : "text-gray-400"
                  }`}
                  title={
                    isNativeAutolock
                      ? "마우스 게임 안 고정 (게임 화면 클릭 또는 이 버튼 클릭 시 고정 · ESC로 해제)"
                      : autoLockMouse
                        ? "마우스 게임 안 고정 ON (화면 클릭 시 고정·ESC 해제 / 누르면 자유 커서 모드)"
                        : "마우스 게임 안 고정 OFF (누르면 켜지고 게임 안에서만 커서 이동)"
                  }
                  onClick={togglePointerLock}
                >
                  {isPointerLocked ? "🔒" : "🖱️"}
                </button>
                <button
                  type="button"
                  class="game__header__item px-1.5 text-[11px] font-mono text-sky-300"
                  title="마우스/터치패드 감도 변경 (0.5x ~ 2x)"
                  onClick={cycleMouseSensitivity}
                >
                  {mouseSens}x
                </button>
              </>
            )}
            <button
              type="button"
              class={`game__header__item px-2 text-[11px] font-mono ${enabledTenkeyless ? "text-amber-300" : "game__header__item--disabled"}`}
              title="텐키리스 넘패드 매핑 (UIO/JKL/M,. → 키패드 8방향) 켜기/끄기"
              onClick={() => {
                const next = !enabledTenkeyless;
                setEnabledTenkeyless(next);
                setToastMessage(
                  next
                    ? "텐키리스 넘패드 매핑 ON (UIO/JKL/M,. → 키패드)"
                    : "표준 도스 키보드 모드 (알파벳 원래 키 입력)",
                );
              }}
            >
              NUM
            </button>
            <button
              type="button"
              class="game__header__item"
              title="전체화면"
              onClick={toggleFullscreen}
            >
              {enabledToggleFullscreen ? (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="size-5"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9 9V4.5M9 9H4.5M9 9 3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5 5.25 5.25"
                  />
                </svg>
              ) : (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  className="size-5"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"
                  />
                </svg>
              )}
            </button>
            <button
              type="button"
              class={`game__header__item ${enabledToggleKeyboard ? "" : "game__header__item--disabled"}`}
              title="가상 키패드"
              onClick={toggleKeyboard}
            >
              <svg version="1.1" viewBox="0 0 128 128" className="size-5 fill-current">
                <path d="M125.5,28.1c-1.667,-1.667 -3.679,-2.501 -6.034,-2.501l-110.933,0c-2.355,0 -4.366,0.834 -6.033,2.501c-1.666,1.667 -2.5,3.678 -2.5,6.033l0,59.733c0,2.356 0.834,4.366 2.5,6.033c1.667,1.667 3.678,2.502 6.033,2.502l110.933,0c2.355,0 4.367,-0.835 6.034,-2.502c1.666,-1.667 2.5,-3.677 2.5,-6.033l0,-59.733c0,-2.355 -0.834,-4.366 -2.5,-6.033Zm-6.034,65.766l-110.933,0l0,-59.733l110.933,0l0,59.733Z" />
                <path d="M18.133,85.332l6.4,0c0.711,0 1.067,-0.356 1.067,-1.067l0,-6.399c0,-0.71 -0.355,-1.067 -1.067,-1.067l-6.4,0c-0.711,0 -1.067,0.357 -1.067,1.067l0,6.399c0,0.711 0.356,1.067 1.067,1.067Z" />
                <path d="M18.133,68.267l14.933,0c0.711,0 1.068,-0.357 1.068,-1.068l0,-6.4c0,-0.711 -0.357,-1.066 -1.068,-1.066l-14.933,0c-0.711,0 -1.067,0.355 -1.067,1.066l0,6.4c0,0.711 0.356,1.068 1.067,1.068Z" />
                <path d="M18.133,51.199l6.4,0c0.711,0 1.067,-0.356 1.067,-1.067l0,-6.399c0,-0.711 -0.355,-1.066 -1.067,-1.067l-6.4,0c-0.711,0 -1.067,0.356 -1.067,1.067l0,6.399c0,0.711 0.356,1.067 1.067,1.067Z" />
                <path d="M92.801,76.799l-57.6,0c-0.712,0 -1.067,0.357 -1.067,1.068l0,6.399c0,0.709 0.355,1.067 1.067,1.067l57.597,0c0.712,0 1.068,-0.356 1.068,-1.067l0,-6.399c0,-0.711 -0.356,-1.068 -1.065,-1.068Z" />
                <path d="M42.667,67.199c0,0.711 0.355,1.068 1.066,1.068l6.4,0c0.711,0 1.066,-0.357 1.066,-1.068l0,-6.4c0,-0.711 -0.354,-1.066 -1.066,-1.066l-6.4,0c-0.711,0 -1.066,0.355 -1.066,1.066l0,6.4Z" />
                <path d="M35.201,51.199l6.399,0c0.711,0 1.067,-0.356 1.067,-1.067l0,-6.399c0,-0.711 -0.356,-1.066 -1.067,-1.067l-6.399,0c-0.712,0 -1.067,0.356 -1.067,1.067l0,6.399c0,0.711 0.356,1.067 1.067,1.067Z" />
                <path d="M59.733,67.199c0,0.711 0.356,1.068 1.066,1.068l6.4,0c0.711,0 1.068,-0.357 1.068,-1.068l0,-6.4c0,-0.711 -0.357,-1.066 -1.068,-1.066l-6.4,0c-0.71,0 -1.066,0.355 -1.066,1.066l0,6.4Z" />
                <path d="M52.266,51.199l6.4,0c0.711,0 1.067,-0.356 1.067,-1.067l0,-6.399c0,-0.711 -0.355,-1.066 -1.067,-1.067l-6.4,0c-0.711,0 -1.067,0.356 -1.067,1.067l0,6.399c0,0.711 0.356,1.067 1.067,1.067Z" />
                <path d="M76.8,67.199c0,0.711 0.356,1.068 1.065,1.068l6.401,0c0.711,0 1.066,-0.357 1.066,-1.068l0,-6.4c0,-0.711 -0.355,-1.066 -1.066,-1.066l-6.401,0c-0.709,0 -1.065,0.355 -1.065,1.066l0,6.4Z" />
                <path d="M109.866,76.799l-6.399,0c-0.712,0 -1.068,0.357 -1.068,1.068l0,6.399c0,0.709 0.356,1.067 1.068,1.067l6.399,0c0.711,0 1.067,-0.356 1.067,-1.067l0,-6.399c0,-0.711 -0.355,-1.068 -1.067,-1.068Z" />
                <path d="M69.333,51.199l6.401,0c0.711,0 1.066,-0.356 1.066,-1.067l0,-6.399c0,-0.711 -0.355,-1.066 -1.066,-1.067l-6.401,0c-0.711,0 -1.066,0.356 -1.066,1.067l0,6.399c0,0.711 0.356,1.067 1.066,1.067Z" />
                <path d="M86.4,51.199l6.399,0c0.711,0 1.067,-0.356 1.067,-1.067l0,-6.399c0,-0.711 -0.356,-1.066 -1.067,-1.067l-6.399,0c-0.711,0 -1.068,0.356 -1.068,1.067l0,6.399c0,0.711 0.357,1.067 1.068,1.067Z" />
                <path d="M93.866,67.199c0,0.711 0.355,1.068 1.066,1.068l14.933,0c0.712,0 1.068,-0.357 1.068,-1.068l0,-23.466c0,-0.711 -0.355,-1.066 -1.068,-1.067l-6.399,0c-0.711,0 -1.067,0.356 -1.067,1.067l0,16l-7.467,0c-0.711,0 -1.066,0.355 -1.066,1.066l0,6.4l0,0Z" />
              </svg>
            </button>
          </div>
        </div>

        <div
          class={`game__header__fns ${enabledToggleFns ? "game__header__fns--toggled" : ""}`}
        >
          <button
            type="button"
            class="game__header__fns__item"
            onClick={resetGame}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="size-5"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
              />
            </svg>
            <span>세이브 초기화</span>
          </button>
          <button
            type="button"
            class="game__header__fns__item"
            onClick={downloadSaveFile}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="size-5"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3"
              />
            </svg>
            <span>세이브 파일 백업 (다운로드)</span>
          </button>

          <button
            type="button"
            class="game__header__fns__item"
            onClick={uploadSaveFile}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="size-5"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3.75 9.776c.112-.017.227-.026.344-.026h15.812c.117 0 .232.009.344.026m-16.5 0a2.25 2.25 0 0 0-1.883 2.542l.857 6a2.25 2.25 0 0 0 2.227 1.932H19.05a2.25 2.25 0 0 0 2.227-1.932l.857-6a2.25 2.25 0 0 0-1.883-2.542m-16.5 0V6A2.25 2.25 0 0 1 6 3.75h3.879a1.5 1.5 0 0 1 1.06.44l2.122 2.12a1.5 1.5 0 0 0 1.06.44H18A2.25 2.25 0 0 1 20.25 9v.776"
              />
            </svg>
            <span>세이브 파일 복원 (가져오기)</span>
          </button>
          {game.sourceType === "google-drive" && (
            <button
              type="button"
              class="game__header__fns__item"
              onClick={() => {
                setEnabledToggleFns(false);
                setShowSaveHistoryModal(true);
              }}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
                className="size-5"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"
                />
              </svg>
              <span>세이브 업로드 이력 / 롤백</span>
            </button>
          )}
          <button
            type="button"
            class="game__header__fns__item"
            onClick={captureCoverImage}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="size-5"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.774 48.774 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM18.75 10.5h.008v.008h-.008V10.5Z"
              />
            </svg>
            <span>현재 화면을 썸네일(cover.png)로 저장</span>
          </button>
        </div>
      </div>

      <div
        class="game__screen"
        style={{
          "--screen-width": `${width}px`,
          "--screen-height": `${height}px`,
        }}
        onContextMenu={(e) => e.preventDefault()}
        ref={screen}
      >
        <div
          class="game__canvas"
          ref={canvasContainer}
          onMouseDownCapture={(e) => {
            if (
              e.isTrusted &&
              !isTouchPrimary &&
              autoLockMouse &&
              !isPointerLocked &&
              e.button === 0 &&
              typeof canvas.current?.requestPointerLock === "function"
            ) {
              e.stopPropagation();
              e.preventDefault();
              requestCanvasPointerLock();
            }
          }}
        >
          <canvas ref={canvas} />
        </div>

        {mountProgress && (
          <div class="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-gray-950/75 backdrop-blur-sm">
            <div class="px-4 py-3 rounded-xl bg-gray-900 border border-amber-500/40 text-xs text-amber-200 font-mono shadow-xl text-center space-y-1">
              <div>
                {mountProgress.message ||
                  (mountProgress.phase === "downloading"
                    ? "게임 파일을 다운로드하는 중..."
                    : mountProgress.phase === "restoring-saves"
                      ? "세이브 데이터를 복원하는 중..."
                      : "DOS 디스크에 파일을 준비하는 중...")}
              </div>
              {mountProgress.total ? (
                <div class="text-[11px] text-amber-400">
                  {mountProgress.loaded ?? 0} / {mountProgress.total}
                </div>
              ) : null}
            </div>
          </div>
        )}

        {!isTouchPrimary && autoLockMouse && !isPointerLocked && (
          <div class="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full bg-gray-950/85 border border-amber-500/40 text-[11px] text-amber-200 shadow-lg backdrop-blur-sm whitespace-nowrap">
            🖱️ 게임 화면 클릭 → 마우스 게임 안 고정 ·{" "}
            <span class="font-mono font-bold text-amber-400">ESC</span>로 해제
          </div>
        )}

        <div
          class={`game__event-blocker ${mobileInputMode === "joystick" ? "game__event-blocker--active" : ""}`}
          ref={mobileController}
          onTouchStart={
            mobileInputMode === "joystick" ? ignoreStopAndPrevent : undefined
          }
          onTouchEnd={
            mobileInputMode === "joystick" ? ignoreStopAndPrevent : undefined
          }
          onTouchMove={
            mobileInputMode === "joystick" ? ignoreStopAndPrevent : undefined
          }
        />
        {enabledToggleKeyboard && (
          <VirtualKeyboard onKeyDown={handleKeyDown} onKeyUp={handleKeyUp} />
        )}
      </div>

      <div class={`toast ${toastMessage ? "toast--active" : ""}`}>
        {innerToastMessage}
      </div>

      {showSaveHistoryModal && (
        <SaveHistoryModal
          initialGameId={game.id}
          currentGameTitle={game.title}
          onClose={() => setShowSaveHistoryModal(false)}
          onRolledBack={handleSaveHistoryRolledBack}
        />
      )}
    </div>
  );
}

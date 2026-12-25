/* eslint-disable @typescript-eslint/no-explicit-any */

export function detectTouchPrimaryDevice(): boolean {
  if (typeof window === "undefined") return false;
  const coarseOnly =
    window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches ??
    false;
  if (coarseOnly) return true;
  const hasTouch =
    "ontouchstart" in window || (navigator?.maxTouchPoints ?? 0) > 0;
  const finePointer =
    window.matchMedia?.("(pointer: fine)")?.matches ?? false;
  return hasTouch && !finePointer;
}

export function isPortraitViewport(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerHeight > window.innerWidth;
}

export async function lockLandscapeOrientation(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const orientation = window.screen?.orientation as any;
  if (!orientation || typeof orientation.lock !== "function") {
    return false;
  }
  try {
    await orientation.lock("landscape");
    return true;
  } catch {
    return false;
  }
}

export function unlockOrientation(): void {
  if (typeof window === "undefined") return;
  const orientation = window.screen?.orientation as any;
  if (!orientation || typeof orientation.unlock !== "function") {
    return;
  }
  try {
    orientation.unlock();
  } catch {
    // Ignore unsupported unlock errors
  }
}

/**
 * Request fullscreen + native landscape orientation lock on mobile devices.
 * Must be invoked directly inside a user gesture (e.g. tap/click) so mobile
 * browsers (Android Chrome/Edge/Firefox) grant fullscreen and orientation lock.
 * Falls back gracefully on browsers that don't support these APIs (e.g. iOS Safari).
 */
export async function requestMobileLandscape(): Promise<boolean> {
  if (typeof window === "undefined" || !detectTouchPrimaryDevice()) {
    return false;
  }

  const doc = window.document;
  const docEl = doc.documentElement as any;

  if (!doc.fullscreenElement && !(doc as any).webkitFullscreenElement) {
    try {
      const req =
        typeof docEl.requestFullscreen === "function"
          ? docEl.requestFullscreen({ navigationUI: "hide" })
          : typeof docEl.webkitRequestFullscreen === "function"
            ? docEl.webkitRequestFullscreen()
            : null;
      if (req && typeof req.then === "function") {
        await req;
      }
    } catch {
      // Ignore fullscreen rejection; still attempt orientation lock (e.g. installed PWA)
    }
  }

  return await lockLandscapeOrientation();
}

export function releaseMobileLandscape(): void {
  if (typeof window === "undefined") return;
  unlockOrientation();
  const doc = window.document as any;
  try {
    if (doc.fullscreenElement && typeof doc.exitFullscreen === "function") {
      Promise.resolve(doc.exitFullscreen()).catch(() => {
        // Ignore fullscreen exit errors
      });
    } else if (
      doc.webkitFullscreenElement &&
      typeof doc.webkitExitFullscreen === "function"
    ) {
      doc.webkitExitFullscreen();
    }
  } catch {
    // Ignore fullscreen exit errors
  }
}

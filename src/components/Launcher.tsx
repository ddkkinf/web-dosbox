import fileDialog from "file-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  DRIVE_SAVE_HISTORY_CHANGED_EVENT,
  DriveUploadProgress,
  GOOGLE_DRIVE_ROOT_FOLDER_NAME,
  GameConfig,
  GoogleUserProfile,
  LaunchGameSession,
  clearAllDriveCache,
  clearCachedBrowserSession,
  clearCachedGoogleDriveSession,
  clearPersistedDriveMirrorHandle,
  clearPersistedRootDirHandle,
  connectGoogleDriveAccount,
  createCustomZipLaunchSession,
  disconnectGoogleDriveAccount,
  fetchLocalServerGames,
  getActiveDriveMirrorHandle,
  getBuiltInGoogleClientId,
  getCachedBrowserSession,
  getCachedGoogleDriveSession,
  getConfiguredGoogleClientId,
  getDriveSaveHistoryCount,
  getGoogleAuthSession,
  getGoogleUserProfile,
  getLastSignedInGoogleUser,
  getSavedGoogleLoginHint,
  hasCustomGoogleClientId,
  hasFileSystemAccessApi,
  loadGoogleIdentityServices,
  loadPersistedDriveMirrorHandle,
  loadPersistedGoogleDriveCatalog,
  loadPersistedRootDirHandle,
  resolveRuntimeSource,
  savePersistedDriveMirrorHandle,
  scanDirectoryHandleForGames,
  scanFileListForGames,
  scanGoogleDriveGames,
  setActiveDriveMirrorHandle,
  setCustomGoogleClientId,
  trySilentGoogleReconnect,
  uploadDirectoryHandleToGoogleDrive,
  uploadFileListToGoogleDrive,
} from "../sources";
import {
  DEFAULT_DOS_CORE_ID,
  DosCoreId,
  hasDosCore,
  listDosCores,
} from "../cores";
import { SaveHistoryModal } from "./SaveHistoryModal";

type StorageMode = "local" | "google-drive";

const STORAGE_MODE_KEY = "web-dosbox-storage-mode";
const SELECTED_VARIANTS_KEY = "web-dosbox-selected-variants";
const ENTRY_OVERRIDES_KEY = "web-dosbox-entry-overrides";
const CORE_OVERRIDES_KEY = "web-dosbox-core-overrides";
let lastActiveStorageMode: StorageMode | null = null;

function normalizeGameSelectionId(id: string): string {
  return id.replace(/^gdrive:/, "").normalize("NFC");
}

function loadJsonRecord(
  key: string,
  normalizeKeys = false,
): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    if (!normalizeKeys) return parsed as Record<string, string>;
    const normalized: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") {
        normalized[k.normalize("NFC")] = v.normalize("NFC");
      }
    }
    return normalized;
  } catch {
    return {};
  }
}

function saveJsonRecord(key: string, record: Record<string, string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // Ignore storage errors
  }
}

function resolveInitialStorageMode(): StorageMode {
  if (lastActiveStorageMode) return lastActiveStorageMode;
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(STORAGE_MODE_KEY);
      if (saved === "local" || saved === "google-drive") {
        lastActiveStorageMode = saved;
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
  }
  lastActiveStorageMode = "google-drive";
  return "google-drive";
}

function persistStorageMode(mode: StorageMode): void {
  lastActiveStorageMode = mode;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_MODE_KEY, mode);
    } catch {
      // Ignore storage errors
    }
  }
}

export interface LauncherProps {
  onSelectGame: (session: LaunchGameSession) => void;
}

export function Launcher({ onSelectGame }: LauncherProps) {
  const initialLocalSession = getCachedBrowserSession();
  const initialDriveSession = getCachedGoogleDriveSession();
  const initialMode: StorageMode = resolveInitialStorageMode();

  const [storageMode, setStorageMode] = useState<StorageMode>(initialMode);
  const [games, setGames] = useState<GameConfig[]>(
    initialMode === "google-drive"
      ? (initialDriveSession?.games ?? [])
      : (initialLocalSession?.games ?? []),
  );
  const [displayDir, setDisplayDir] = useState<string>(
    initialMode === "google-drive"
      ? (initialDriveSession?.displayDir ??
          `Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}`)
      : initialLocalSession
        ? `로컬 폴더: ${initialLocalSession.displayDir}`
        : "~/games/dos-box",
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    initialMode === "google-drive" ? false : !initialLocalSession,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [entryOverrides, setEntryOverrides] = useState<Record<string, string>>(
    () => loadJsonRecord(ENTRY_OVERRIDES_KEY, true),
  );
  const [coreOverrides, setCoreOverrides] = useState<Record<string, string>>(
    () => loadJsonRecord(CORE_OVERRIDES_KEY, true),
  );
  const availableCores = useMemo(() => listDosCores(), []);
  const [selectedVariantIds, setSelectedVariantIds] = useState<
    Record<string, string>
  >(() => loadJsonRecord(SELECTED_VARIANTS_KEY, true));
  const [groupVariants, setGroupVariants] = useState<boolean>(true);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");

  const [customFile, setCustomFile] = useState<File | null>(null);
  const [customEntry, setCustomEntry] = useState("KOEI.COM");
  const [customTitle, setCustomTitle] = useState("");
  const [customCoreId, setCustomCoreId] = useState<DosCoreId>(DEFAULT_DOS_CORE_ID);
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [showDriveConfigModal, setShowDriveConfigModal] = useState(false);
  const [showSaveHistoryModal, setShowSaveHistoryModal] = useState(false);
  const [saveHistoryCount, setSaveHistoryCount] = useState<number>(0);
  const [clientIdInput, setClientIdInput] = useState<string>(() =>
    getConfiguredGoogleClientId(),
  );
  const [copiedOrigin, setCopiedOrigin] = useState(false);

  const [activeRootHandle, setActiveRootHandle] = useState<any | null>(
    initialLocalSession?.rootHandle ?? null,
  );
  const [pendingReconnectHandle, setPendingReconnectHandle] = useState<any | null>(
    null,
  );
  const [isUsingBrowserDir, setIsUsingBrowserDir] = useState<boolean>(
    Boolean(initialLocalSession),
  );
  const [isStaticHost, setIsStaticHost] = useState<boolean>(false);

  const [googleUser, setGoogleUser] = useState<GoogleUserProfile | null>(
    () => getGoogleUserProfile() ?? initialDriveSession?.user ?? null,
  );
  const [isDriveConnected, setIsDriveConnected] = useState<boolean>(() =>
    Boolean(
      getGoogleAuthSession() ||
        initialDriveSession ||
        getLastSignedInGoogleUser(),
    ),
  );
  const [pendingDriveReconnect, setPendingDriveReconnect] = useState<boolean>(
    () => Boolean(!getGoogleAuthSession() && getLastSignedInGoogleUser()),
  );
  const [driveMirrorHandle, setDriveMirrorHandle] = useState<any | null>(() =>
    getActiveDriveMirrorHandle(),
  );
  const [driveUploadProgress, setDriveUploadProgress] =
    useState<DriveUploadProgress | null>(null);

  const dirInputRef = useRef<HTMLInputElement>(null);
  const driveUploadInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const refreshCount = () => {
      getDriveSaveHistoryCount().then((count) => {
        if (active) setSaveHistoryCount(count);
      });
    };
    refreshCount();
    window.addEventListener(DRIVE_SAVE_HISTORY_CHANGED_EVENT, refreshCount);
    return () => {
      active = false;
      window.removeEventListener(
        DRIVE_SAVE_HISTORY_CHANGED_EVENT,
        refreshCount,
      );
    };
  }, []);

  const scanHandleAndApply = useCallback(async (handle: any) => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const scanned = await scanDirectoryHandleForGames(handle);
      if (!mountedRef.current) return;
      setActiveRootHandle(handle);
      setPendingReconnectHandle(null);
      setGames(scanned.games);
      setDisplayDir(`로컬 폴더: ${scanned.displayDir}`);
      setIsUsingBrowserDir(true);
      if (scanned.games.length === 0) {
        setLoadError(
          `선택한 '${handle.name}' 폴더 안에서 DOS 실행 파일(.EXE/.COM/.BAT)을 찾지 못했습니다.`,
        );
      }
    } catch (err: any) {
      if (err?.name === "NotFoundError") {
        await clearPersistedRootDirHandle();
      }
      if (!mountedRef.current) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : "로컬 폴더를 스캔하는 중 오류가 발생했습니다.",
      );
    } finally {
      if (mountedRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  const loadGoogleDriveGames = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    setStatusMessage(null);
    try {
      const scanned = await scanGoogleDriveGames();
      if (!mountedRef.current) return;
      setGames(scanned.games);
      setDisplayDir(scanned.displayDir);
      setGoogleUser(scanned.user);
      setIsDriveConnected(true);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : "Google Drive 폴더를 스캔하는 중 오류가 발생했습니다.",
      );
    } finally {
      if (mountedRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  const loadGames = useCallback(async () => {
    if (storageMode === "google-drive") {
      if (isDriveConnected || getGoogleAuthSession()) {
        await loadGoogleDriveGames();
      }
      return;
    }

    if (activeRootHandle) {
      await scanHandleAndApply(activeRootHandle);
      return;
    }
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await fetchLocalServerGames();
      setGames(data.games);
      setDisplayDir(data.displayDir || "~/games/dos-box");
      setIsStaticHost(Boolean(data.isStaticHost));
      setIsUsingBrowserDir(false);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : "로컬 게임 디렉터리를 읽는 중 오류가 발생했습니다.",
      );
    } finally {
      setIsLoading(false);
    }
  }, [
    activeRootHandle,
    isDriveConnected,
    loadGoogleDriveGames,
    scanHandleAndApply,
    storageMode,
  ]);

  const handleGoogleSignIn = useCallback(async () => {
    setLoadError(null);
    setStatusMessage(null);
    if (!getConfiguredGoogleClientId()) {
      setClientIdInput(getConfiguredGoogleClientId());
      setShowDriveConfigModal(true);
      return;
    }
    setIsLoading(true);
    try {
      const session = await connectGoogleDriveAccount({
        prompt: getSavedGoogleLoginHint() ? "" : "select_account",
      });
      if (!mountedRef.current) return;
      setGoogleUser(session.user);
      setIsDriveConnected(true);
      setPendingDriveReconnect(false);
      persistStorageMode("google-drive");
      setStorageMode("google-drive");
      const scanned = await scanGoogleDriveGames();
      if (!mountedRef.current) return;
      setGames(scanned.games);
      setDisplayDir(scanned.displayDir);
      setGoogleUser(scanned.user ?? session.user);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : "Google 로그인 중 오류가 발생했습니다.",
      );
    } finally {
      if (mountedRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  const handleGoogleSignOut = useCallback(async () => {
    setLoadError(null);
    setStatusMessage(null);
    await disconnectGoogleDriveAccount();
    if (!mountedRef.current) return;
    setGoogleUser(null);
    setIsDriveConnected(false);
    setPendingDriveReconnect(false);
    if (storageMode === "google-drive") {
      setGames([]);
      setDisplayDir(`Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}`);
    }
  }, [storageMode]);

  const handleSwitchStorageMode = useCallback(
    async (nextMode: StorageMode) => {
      if (nextMode === storageMode) return;
      persistStorageMode(nextMode);
      setStorageMode(nextMode);
      setLoadError(null);
      setStatusMessage(null);

      if (nextMode === "google-drive") {
        const cachedDrive = getCachedGoogleDriveSession();
        if (cachedDrive) {
          setGames(cachedDrive.games);
          setDisplayDir(cachedDrive.displayDir);
          setGoogleUser(cachedDrive.user ?? getGoogleUserProfile());
          setIsDriveConnected(true);
          setPendingDriveReconnect(!getGoogleAuthSession());
          return;
        }
        const persistedCatalog = await loadPersistedGoogleDriveCatalog();
        if (persistedCatalog && mountedRef.current) {
          setGames(persistedCatalog.games);
          setDisplayDir(persistedCatalog.displayDir);
          setGoogleUser(persistedCatalog.user ?? getGoogleUserProfile());
          setIsDriveConnected(true);
        }
        if (getGoogleAuthSession()) {
          setPendingDriveReconnect(false);
          const catalogFresh =
            Boolean(persistedCatalog?.games.length) &&
            Boolean(persistedCatalog?.scannedAt) &&
            Date.now() - (persistedCatalog?.scannedAt ?? 0) < 10 * 60_000;
          if (!catalogFresh) {
            await loadGoogleDriveGames();
          }
          return;
        }
        if (getLastSignedInGoogleUser()) {
          setIsDriveConnected(true);
          setPendingDriveReconnect(true);
          return;
        }
        setGames([]);
        setDisplayDir(`Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}`);
        return;
      }

      // Switch back to local folder mode
      const cachedLocal = getCachedBrowserSession();
      if (cachedLocal) {
        setGames(cachedLocal.games);
        setDisplayDir(`로컬 폴더: ${cachedLocal.displayDir}`);
        setActiveRootHandle(cachedLocal.rootHandle);
        setIsUsingBrowserDir(true);
        return;
      }

      if (hasFileSystemAccessApi()) {
        const persisted = await loadPersistedRootDirHandle();
        if (persisted && mountedRef.current) {
          try {
            const rwPerm = await persisted.queryPermission?.({
              mode: "readwrite",
            });
            const rPerm =
              rwPerm === "granted"
                ? "granted"
                : await persisted.queryPermission?.({ mode: "read" });
            if (rwPerm === "granted" || rPerm === "granted") {
              await scanHandleAndApply(persisted);
              return;
            }
            if (
              rwPerm !== "denied" &&
              typeof persisted.requestPermission === "function"
            ) {
              const requested = await persisted.requestPermission({
                mode: "readwrite",
              });
              if (requested === "granted" && mountedRef.current) {
                await scanHandleAndApply(persisted);
                return;
              }
            }
          } catch {
            // Fall through to default local server / empty static host state
          }
        }
      }

      setIsLoading(true);
      try {
        const data = await fetchLocalServerGames();
        if (!mountedRef.current) return;
        setGames(data.games);
        setDisplayDir(data.displayDir || "~/games/dos-box");
        setIsStaticHost(Boolean(data.isStaticHost));
        setIsUsingBrowserDir(false);
      } finally {
        if (mountedRef.current) {
          setIsLoading(false);
        }
      }
    },
    [loadGoogleDriveGames, scanHandleAndApply, storageMode],
  );

  const handleUploadFolderToDrive = useCallback(async () => {
    setLoadError(null);
    setStatusMessage(null);
    if (!isDriveConnected && !getGoogleAuthSession()) {
      await handleGoogleSignIn();
      return;
    }

    if (hasFileSystemAccessApi()) {
      try {
        const handle = await (window as any).showDirectoryPicker({
          id: "dosbox-drive-upload",
          mode: "read",
        });
        setDriveUploadProgress({
          uploaded: 0,
          skipped: 0,
          total: 0,
          currentFile: `${handle.name} 폴더 분석 중...`,
        });
        const result = await uploadDirectoryHandleToGoogleDrive(handle, (p) => {
          if (mountedRef.current) setDriveUploadProgress(p);
        });
        if (!mountedRef.current) return;
        setDriveUploadProgress(null);
        clearCachedGoogleDriveSession();
        await loadGoogleDriveGames();
        setStatusMessage(
          `'${handle.name}' 업로드 완료 (신규/갱신 ${result.uploaded}개, 건너뜀 ${result.skipped}개)`,
        );
      } catch (err: any) {
        if (mountedRef.current) setDriveUploadProgress(null);
        if (err?.name !== "AbortError" && mountedRef.current) {
          setLoadError(
            err instanceof Error
              ? err.message
              : "Google Drive 업로드 중 오류가 발생했습니다.",
          );
        }
      }
    } else {
      driveUploadInputRef.current?.click();
    }
  }, [handleGoogleSignIn, isDriveConnected, loadGoogleDriveGames]);

  const handleDriveUploadInput = useCallback(
    async (e: Event) => {
      const input = e.target as HTMLInputElement;
      if (!input.files || input.files.length === 0) return;
      setLoadError(null);
      setStatusMessage(null);
      try {
        setDriveUploadProgress({
          uploaded: 0,
          skipped: 0,
          total: input.files.length,
          currentFile: "업로드 준비 중...",
        });
        const result = await uploadFileListToGoogleDrive(input.files, (p) => {
          if (mountedRef.current) setDriveUploadProgress(p);
        });
        if (!mountedRef.current) return;
        setDriveUploadProgress(null);
        clearCachedGoogleDriveSession();
        await loadGoogleDriveGames();
        setStatusMessage(
          `Google Drive 업로드 완료 (신규/갱신 ${result.uploaded}개, 건너뜀 ${result.skipped}개)`,
        );
      } catch (err) {
        if (mountedRef.current) {
          setDriveUploadProgress(null);
          setLoadError(
            err instanceof Error
              ? err.message
              : "Google Drive 업로드 중 오류가 발생했습니다.",
          );
        }
      } finally {
        input.value = "";
      }
    },
    [loadGoogleDriveGames],
  );

  const handlePickDriveMirrorFolder = useCallback(async () => {
    setLoadError(null);
    setStatusMessage(null);
    if (!hasFileSystemAccessApi()) {
      setLoadError(
        "현재 브라우저는 로컬 폴더 직접 캐시(File System Access API)를 지원하지 않습니다. Chrome 또는 Edge를 이용해 주세요.",
      );
      return;
    }
    try {
      const handle = await (window as any).showDirectoryPicker({
        id: "dosbox-drive-mirror",
        mode: "readwrite",
      });
      await savePersistedDriveMirrorHandle(handle);
      if (!mountedRef.current) return;
      setDriveMirrorHandle(handle);
      setStatusMessage(
        `Google Drive 로컬 캐시 폴더로 '${handle.name}'을(를) 지정했습니다. 이제 실행 시 이 폴더와 양방향 비교·동기화되고, 세이브도 로컬 폴더와 Google Drive 양쪽에 함께 저장됩니다.`,
      );
    } catch (err: any) {
      if (err?.name !== "AbortError" && mountedRef.current) {
        setLoadError(
          err instanceof Error
            ? err.message
            : "로컬 캐시 폴더를 지정하는 중 오류가 발생했습니다.",
        );
      }
    }
  }, []);

  const handleClearDriveMirrorFolder = useCallback(async () => {
    await clearPersistedDriveMirrorHandle();
    if (!mountedRef.current) return;
    setDriveMirrorHandle(null);
    setStatusMessage(
      "로컬 캐시 폴더 연결을 해제했습니다. 이제 브라우저 내부 캐시(IndexedDB)를 사용합니다.",
    );
  }, []);

  const handleClearDriveCache = useCallback(async () => {
    await clearAllDriveCache();
    setStatusMessage(
      "브라우저 로컬 캐시를 비웠습니다. 다음 실행 시 Google Drive에서 최신 파일을 다시 내려받습니다.",
    );
  }, []);

  const handleSaveClientId = useCallback(async () => {
    setCustomGoogleClientId(clientIdInput);
    setShowDriveConfigModal(false);
    if (clientIdInput.trim()) {
      await handleGoogleSignIn();
    }
  }, [clientIdInput, handleGoogleSignIn]);

  // Unified initial boot: preload GIS script and restore active Google Drive or local folder session
  useEffect(() => {
    let mounted = true;
    loadGoogleIdentityServices().catch(() => {
      // Ignore preload errors (will retry on explicit sign-in)
    });

    if (hasFileSystemAccessApi() && !getActiveDriveMirrorHandle()) {
      loadPersistedDriveMirrorHandle()
        .then((persistedMirror) => {
          if (persistedMirror && mounted) {
            setActiveDriveMirrorHandle(persistedMirror);
            setDriveMirrorHandle(persistedMirror);
          }
        })
        .catch(() => {
          // Ignore mirror handle restore errors
        });
    }

    (async () => {
      if (storageMode === "google-drive") {
        const probe = await fetchLocalServerGames();
        if (mounted) setIsStaticHost(Boolean(probe.isStaticHost));

        const cachedMem = getCachedGoogleDriveSession();
        let activeCatalog = cachedMem;
        if (!activeCatalog) {
          const persistedCatalog = await loadPersistedGoogleDriveCatalog();
          if (persistedCatalog && mounted) {
            activeCatalog = persistedCatalog;
            setGames(persistedCatalog.games);
            setDisplayDir(persistedCatalog.displayDir);
            setGoogleUser(persistedCatalog.user ?? getGoogleUserProfile());
            setIsDriveConnected(true);
          }
        }

        if (getGoogleAuthSession()) {
          if (mounted) setPendingDriveReconnect(false);
          const catalogFresh =
            Boolean(activeCatalog?.games.length) &&
            Boolean(activeCatalog?.scannedAt) &&
            Date.now() - (activeCatalog?.scannedAt ?? 0) < 10 * 60_000;
          if (!catalogFresh) {
            await loadGoogleDriveGames();
          }
        } else if (getLastSignedInGoogleUser()) {
          // Access token expired after 1 hour -> arm silent refresh on first user gesture
          if (mounted) {
            setIsDriveConnected(true);
            setPendingDriveReconnect(true);
          }
        }
        return;
      }

      const cached = getCachedBrowserSession();
      if (cached) {
        // Still detect whether we are on a static host in background
        const probe = await fetchLocalServerGames();
        if (mounted) setIsStaticHost(Boolean(probe.isStaticHost));
        return;
      }

      if (hasFileSystemAccessApi()) {
        const persisted = await loadPersistedRootDirHandle();
        if (persisted && mounted) {
          try {
            const rwPerm = await persisted.queryPermission?.({
              mode: "readwrite",
            });
            const rPerm =
              rwPerm === "granted"
                ? "granted"
                : await persisted.queryPermission?.({ mode: "read" });
            if (rwPerm === "granted" || rPerm === "granted") {
              const probe = await fetchLocalServerGames();
              if (mounted) setIsStaticHost(Boolean(probe.isStaticHost));
              await scanHandleAndApply(persisted);
              return;
            }

            if (
              rwPerm !== "denied" &&
              typeof persisted.requestPermission === "function"
            ) {
              try {
                const requested = await persisted.requestPermission({
                  mode: "readwrite",
                });
                if (requested === "granted" && mounted) {
                  const probe = await fetchLocalServerGames();
                  if (mounted) setIsStaticHost(Boolean(probe.isStaticHost));
                  await scanHandleAndApply(persisted);
                  return;
                }
              } catch (err: any) {
                if (
                  mounted &&
                  (err?.name === "SecurityError" ||
                    err?.name === "NotAllowedError")
                ) {
                  setPendingReconnectHandle(persisted);
                }
              }
            }
          } catch {
            // Ignore permission check errors
          }
        }
      }

      if (!mounted) return;
      await loadGames();
    })();
    return () => {
      mounted = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When Google access token expired (>1h) for a previously signed-in user,
  // silently refresh the token on the very first click/key gesture so login feels persistent.
  useEffect(() => {
    if (storageMode !== "google-drive" || !pendingDriveReconnect) return;
    let active = true;

    const cleanup = () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };

    const triggerSilentRefresh = () => {
      if (!active) return;
      active = false;
      cleanup();
      setPendingDriveReconnect(false);

      // GIS script is preloaded, so requestAccessToken runs inside the user gesture
      trySilentGoogleReconnect()
        .then(async (session) => {
          if (!mountedRef.current) return;
          if (session) {
            setGoogleUser(session.user ?? getGoogleUserProfile());
            setIsDriveConnected(true);
            await loadGoogleDriveGames();
          } else {
            // Token couldn't refresh silently (e.g. Google session signed out) -> show login prompt
            setIsDriveConnected(false);
          }
        })
        .catch(() => {
          if (mountedRef.current) {
            setIsDriveConnected(false);
          }
        });
    };

    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-skip-auto-reconnect]")) {
        return;
      }
      triggerSilentRefresh();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Shift" ||
        e.key === "Control" ||
        e.key === "Alt" ||
        e.key === "Meta" ||
        e.key === "Tab" ||
        e.key === "Escape"
      ) {
        return;
      }
      triggerSilentRefresh();
    };

    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      active = false;
      cleanup();
    };
  }, [loadGoogleDriveGames, pendingDriveReconnect, storageMode]);

  // Periodically check if the 1-hour Google access token is about to expire while the tab stays open
  useEffect(() => {
    if (storageMode !== "google-drive" || !isDriveConnected) return;
    const checkExpiry = () => {
      const session = getGoogleAuthSession();
      if (!session || session.expiresAt - Date.now() < 3 * 60_000) {
        if (getLastSignedInGoogleUser()) {
          setPendingDriveReconnect(true);
        }
      }
    };
    const intervalId = window.setInterval(checkExpiry, 60_000);
    const onVisChange = () => {
      if (document.visibilityState === "visible") {
        checkExpiry();
      }
    };
    document.addEventListener("visibilitychange", onVisChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisChange);
    };
  }, [isDriveConnected, storageMode]);

  // If browser requires a user gesture before showing the permission prompt,
  // automatically retry connecting on the very first click/key press anywhere.
  useEffect(() => {
    if (storageMode !== "local" || !pendingReconnectHandle) return;
    let active = true;

    const cleanup = () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };

    const triggerReconnect = () => {
      if (!active) return;
      active = false;
      cleanup();
      const handle = pendingReconnectHandle;
      setPendingReconnectHandle(null);

      // Call requestPermission synchronously within the user gesture handler
      Promise.resolve(handle.requestPermission?.({ mode: "readwrite" }))
        .then(async (perm) => {
          if (perm === "granted" && mountedRef.current) {
            await scanHandleAndApply(handle);
          }
        })
        .catch(() => {
          // Ignore permission request failure
        });
    };

    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest?.("[data-skip-auto-reconnect]")) {
        return;
      }
      triggerReconnect();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Shift" ||
        e.key === "Control" ||
        e.key === "Alt" ||
        e.key === "Meta" ||
        e.key === "Tab" ||
        e.key === "Escape"
      ) {
        return;
      }
      triggerReconnect();
    };

    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      active = false;
      cleanup();
    };
  }, [pendingReconnectHandle, scanHandleAndApply, storageMode]);

  const handlePickLocalFolder = useCallback(async () => {
    setLoadError(null);
    if (hasFileSystemAccessApi()) {
      try {
        const handle = await (window as any).showDirectoryPicker({
          id: "dosbox-games",
          mode: "readwrite",
        });
        await scanHandleAndApply(handle);
      } catch (err: any) {
        if (err?.name !== "AbortError") {
          setLoadError(
            err instanceof Error
              ? err.message
              : "로컬 폴더를 여는 중 오류가 발생했습니다.",
          );
        }
      }
    } else {
      dirInputRef.current?.click();
    }
  }, [scanHandleAndApply]);

  const handleResetToDefaultCatalog = useCallback(async () => {
    clearCachedBrowserSession();
    await clearPersistedRootDirHandle();
    setActiveRootHandle(null);
    setPendingReconnectHandle(null);
    setIsUsingBrowserDir(false);
    setIsLoading(true);
    try {
      const data = await fetchLocalServerGames();
      setGames(data.games);
      setDisplayDir(data.displayDir || "~/games/dos-box");
      setIsStaticHost(Boolean(data.isStaticHost));
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleFallbackDirInput = useCallback(
    async (e: Event) => {
      const input = e.target as HTMLInputElement;
      if (!input.files || input.files.length === 0) return;
      setIsLoading(true);
      setLoadError(null);
      try {
        const scanned = await scanFileListForGames(input.files);
        setGames(scanned.games);
        setDisplayDir(`로컬 폴더: ${scanned.displayDir}`);
        setIsUsingBrowserDir(true);
        if (scanned.games.length === 0) {
          setLoadError(
            "선택한 폴더 안에서 DOS 실행 파일(.EXE/.COM/.BAT)을 찾지 못했습니다.",
          );
        }
      } catch (err) {
        setLoadError(
          err instanceof Error
            ? err.message
            : "폴더를 읽는 중 오류가 발생했습니다.",
        );
      } finally {
        setIsLoading(false);
        input.value = "";
      }
    },
    [],
  );

  const hasOtherGames = useMemo(
    () =>
      games.some(
        (g) => g.category !== "original" && g.category !== "mods",
      ),
    [games],
  );

  // Filtered games
  const filteredGames = useMemo(() => {
    return games.filter((game) => {
      const q = searchQuery.toLowerCase();
      const matchesSearch =
        !q ||
        game.title.toLowerCase().includes(q) ||
        game.id.toLowerCase().includes(q) ||
        (game.originalTitle && game.originalTitle.toLowerCase().includes(q)) ||
        (game.description && game.description.toLowerCase().includes(q));

      if (!matchesSearch) return false;

      if (selectedCategory === "all") return true;
      if (selectedCategory === "original") {
        return game.category === "original";
      }
      if (selectedCategory === "mods") {
        return game.category === "mods";
      }
      if (selectedCategory === "other") {
        return game.category !== "original" && game.category !== "mods";
      }
      return true;
    });
  }, [games, searchQuery, selectedCategory]);

  // Group games strictly by parent folder group (or explicit `game.json` group field).
  // No fragile folder-prefix or title guessing -> zero false positives.
  const displayGroups = useMemo(() => {
    if (!groupVariants) {
      return filteredGames.map((g) => ({
        groupKey: g.id,
        variants: [g],
      }));
    }

    const groups: Array<{ groupKey: string; variants: GameConfig[] }> = [];
    const groupMap = new Map<string, GameConfig[]>();

    for (const game of filteredGames) {
      const key =
        game.group && game.group.trim()
          ? `group:${game.group.trim().normalize("NFC").toLowerCase()}`
          : normalizeGameSelectionId(game.id);
      let list = groupMap.get(key);
      if (!list) {
        list = [];
        groupMap.set(key, list);
        groups.push({ groupKey: key, variants: list });
      }
      list.push(game);
    }

    return groups;
  }, [filteredGames, groupVariants]);

  const handleSelectVariant = useCallback(
    (groupKey: string, variantId: string) => {
      setSelectedVariantIds((prev) => {
        const next = {
          ...prev,
          [groupKey]: normalizeGameSelectionId(variantId),
        };
        saveJsonRecord(SELECTED_VARIANTS_KEY, next);
        return next;
      });
    },
    [],
  );

  const handleSelectEntry = useCallback((gameId: string, entry: string) => {
    setEntryOverrides((prev) => {
      const next = {
        ...prev,
        [normalizeGameSelectionId(gameId)]: entry,
      };
      saveJsonRecord(ENTRY_OVERRIDES_KEY, next);
      return next;
    });
  }, []);

  const resolveGameCoreId = useCallback(
    (gameId: string): DosCoreId => {
      const normalizedId = normalizeGameSelectionId(gameId);
      const saved = coreOverrides[normalizedId] || coreOverrides[gameId];
      return hasDosCore(saved) ? saved : DEFAULT_DOS_CORE_ID;
    },
    [coreOverrides],
  );

  const handleCoreChange = useCallback((gameId: string, coreId: DosCoreId) => {
    setCoreOverrides((prev) => {
      const next = {
        ...prev,
        [normalizeGameSelectionId(gameId)]: coreId,
      };
      saveJsonRecord(CORE_OVERRIDES_KEY, next);
      return next;
    });
  }, []);

  const handleLaunchGame = (game: GameConfig) => {
    const normalizedId = normalizeGameSelectionId(game.id);
    const chosenEntry =
      entryOverrides[normalizedId] || entryOverrides[game.id] || game.entry;
    const chosenCoreId = resolveGameCoreId(game.id);
    const resolvedGame: GameConfig = {
      ...game,
      entry: chosenEntry,
    };
    onSelectGame({
      game: resolvedGame,
      source: resolveRuntimeSource(resolvedGame),
      coreId: chosenCoreId,
    });
  };

  const handlePickCustomZip = async () => {
    const files = await fileDialog({ accept: ".zip" });
    if (files && files[0]) {
      const file = files[0];
      setCustomFile(file);
      setCustomTitle(file.name.replace(/\.zip$/i, ""));
      setShowCustomModal(true);
    }
  };

  const handleLaunchCustom = () => {
    if (!customFile) return;
    const session = createCustomZipLaunchSession(
      customFile,
      customTitle,
      customEntry,
    );
    onSelectGame({
      ...session,
      coreId: customCoreId,
    });
  };

  return (
    <div class="launcher-container">
      {/* Top Header */}
      <header class="launcher-header">
        <div class="flex items-center gap-3.5">
          <div class="launcher-logo-icon">
            <span>DOS</span>
          </div>
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <h1 class="text-xl font-black tracking-wider text-amber-400 font-mono">
                WEB DOSBOX
              </h1>
              <span class="px-1.5 py-0.5 text-[10px] font-mono uppercase rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                Player v1.0
              </span>
              {/* Source Mode Switcher */}
              <div
                data-skip-auto-reconnect="true"
                class="inline-flex items-center p-0.5 rounded-lg bg-gray-900 border border-gray-800"
              >
                <button
                  type="button"
                  onClick={() => handleSwitchStorageMode("google-drive")}
                  class={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors flex items-center gap-1 ${
                    storageMode === "google-drive"
                      ? "bg-sky-500 text-gray-950 font-bold"
                      : "text-gray-400 hover:text-gray-200"
                  }`}
                >
                  <span>☁️ Google Drive</span>
                  {isDriveConnected && (
                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchStorageMode("local")}
                  class={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors ${
                    storageMode === "local"
                      ? "bg-amber-500 text-gray-950 font-bold"
                      : "text-gray-400 hover:text-gray-200"
                  }`}
                >
                  📂 로컬 폴더
                </button>
              </div>

              {storageMode === "local" ? (
                <>
                  <button
                    type="button"
                    data-skip-auto-reconnect="true"
                    onClick={handlePickLocalFolder}
                    class="px-2 py-0.5 text-[11px] font-mono rounded bg-gray-900 hover:bg-gray-800 text-emerald-300 border border-emerald-500/40 cursor-pointer transition-colors"
                    title="클릭하여 내 컴퓨터의 로컬 DOS 게임 폴더를 직접 선택합니다"
                  >
                    📂 {displayDir} ({games.length}) ▾
                  </button>
                  {isUsingBrowserDir && (
                    <button
                      type="button"
                      data-skip-auto-reconnect="true"
                      onClick={handleResetToDefaultCatalog}
                      class="px-2 py-0.5 text-[10px] font-mono rounded bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700"
                      title={isStaticHost ? "현재 연결된 로컬 폴더 해제" : "기본 게임 목록으로 돌아가기"}
                    >
                      {isStaticHost ? "연결 해제" : "기본 목록으로 복귀"}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <span class="px-2 py-0.5 text-[11px] font-mono rounded bg-gray-900 text-sky-300 border border-sky-500/40">
                    ☁️ {displayDir} ({games.length})
                  </span>
                  {isDriveConnected && googleUser && (
                    <span class="px-2 py-0.5 text-[10px] font-mono rounded bg-sky-950/60 text-sky-200 border border-sky-700/40">
                      {googleUser.email}
                    </span>
                  )}
                  {driveMirrorHandle && (
                    <span class="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono rounded bg-emerald-950/60 text-emerald-300 border border-emerald-600/40">
                      <span>📁 로컬 캐시: {driveMirrorHandle.name}</span>
                      <button
                        type="button"
                        data-skip-auto-reconnect="true"
                        onClick={handleClearDriveMirrorFolder}
                        class="text-emerald-400 hover:text-white ml-0.5"
                        title="로컬 캐시 폴더 연결 해제 (브라우저 내부 캐시로 전환)"
                      >
                        ✕
                      </button>
                    </span>
                  )}
                </>
              )}
            </div>
            <p class="text-xs text-gray-400">
              {storageMode === "google-drive" ? (
                driveMirrorHandle ? (
                  <>
                    본인 Google Drive{" "}
                    <code class="text-sky-300/90 font-mono">
                      {GOOGLE_DRIVE_ROOT_FOLDER_NAME}
                    </code>
                    와 로컬{" "}
                    <code class="text-emerald-300/90 font-mono">
                      {driveMirrorHandle.name}
                    </code>{" "}
                    폴더를 양방향 캐시 동기화하며, 세이브 시 양쪽에 동시 저장합니다
                  </>
                ) : (
                  <>
                    본인 Google Drive{" "}
                    <code class="text-sky-300/90 font-mono">
                      {GOOGLE_DRIVE_ROOT_FOLDER_NAME}
                    </code>{" "}
                    폴더에서 로컬 캐시로 내려받아 실행하고, 변경된 세이브를 자동 업로드합니다
                  </>
                )
              ) : (
                <>
                  로컬 <code class="text-amber-300/90 font-mono">{displayDir}</code> 폴더의 DOS 게임을 브라우저에서 바로 실행하고 세이브를 직접 동기화합니다
                </>
              )}
            </p>
          </div>
        </div>

        <input
          ref={dirInputRef}
          type="file"
          class="hidden"
          onChange={handleFallbackDirInput}
          {...({ webkitdirectory: "", directory: "", multiple: true } as any)}
        />
        <input
          ref={driveUploadInputRef}
          type="file"
          class="hidden"
          onChange={handleDriveUploadInput}
          {...({ webkitdirectory: "", directory: "", multiple: true } as any)}
        />

        <div class="flex items-center gap-2 flex-wrap">
          {storageMode === "local" ? (
            <button
              type="button"
              data-skip-auto-reconnect="true"
              class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs font-semibold transition-all shadow-sm"
              onClick={handlePickLocalFolder}
              title="내 컴퓨터의 로컬 게임 폴더(예: ~/games/dos-box)를 직접 선택하여 연결합니다"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.5}
                stroke="currentColor"
                className="size-4 text-amber-400"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z"
                />
              </svg>
              <span>로컬 게임 폴더 선택</span>
            </button>
          ) : isDriveConnected ? (
            <>
              <button
                type="button"
                data-skip-auto-reconnect="true"
                disabled={Boolean(driveUploadProgress)}
                class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-500/50 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 text-xs font-semibold transition-all shadow-sm disabled:opacity-50"
                onClick={handleUploadFolderToDrive}
                title="내 컴퓨터의 DOS 게임 폴더를 내 Google Drive(Web-DOSBox)로 업로드합니다"
              >
                <span>⬆️ 드라이브에 게임 폴더 올리기</span>
              </button>
              {hasFileSystemAccessApi() && (
                <button
                  type="button"
                  data-skip-auto-reconnect="true"
                  class={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-all ${
                    driveMirrorHandle
                      ? "border-emerald-500/50 bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-300"
                      : "border-gray-700 bg-gray-900/80 hover:bg-gray-800 text-gray-200"
                  }`}
                  onClick={handlePickDriveMirrorFolder}
                  title="Google Drive 캐시 및 세이브 미러링에 사용할 내 컴퓨터 로컬 폴더(예: ~/games/dos-box)를 지정합니다"
                >
                  <span>
                    {driveMirrorHandle
                      ? `📁 캐시 폴더: ${driveMirrorHandle.name}`
                      : "📁 로컬 캐시 폴더 지정"}
                  </span>
                </button>
              )}
              <button
                type="button"
                data-skip-auto-reconnect="true"
                class="launcher-btn-secondary"
                onClick={() => setShowSaveHistoryModal(true)}
                title="로컬에 보관된 Google Drive 세이브 업로드 이력(최근 50건) 조회 및 롤백"
              >
                <span>
                  🕒 세이브 이력
                  {saveHistoryCount > 0 ? ` (${saveHistoryCount})` : ""}
                </span>
              </button>
              {!driveMirrorHandle && (
                <button
                  type="button"
                  data-skip-auto-reconnect="true"
                  class="launcher-btn-secondary"
                  onClick={handleClearDriveCache}
                  title="브라우저에 내려받은 Google Drive 로컬 캐시 초기화"
                >
                  <span>캐시 비우기</span>
                </button>
              )}
              <button
                type="button"
                data-skip-auto-reconnect="true"
                class="launcher-btn-secondary"
                onClick={handleGoogleSignOut}
                title="Google 계정 로그아웃"
              >
                <span>로그아웃</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              data-skip-auto-reconnect="true"
              class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-500/50 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 text-xs font-semibold transition-all shadow-sm"
              onClick={handleGoogleSignIn}
              title="내 Google 계정으로 로그인해 본인 Google Drive에 연결합니다"
            >
              <span>☁️ Google 로그인</span>
            </button>
          )}

          {storageMode === "google-drive" && (
            <button
              type="button"
              data-skip-auto-reconnect="true"
              class="launcher-btn-secondary"
              onClick={() => {
                setClientIdInput(getConfiguredGoogleClientId());
                setShowDriveConfigModal(true);
              }}
              title="Google OAuth Client ID 설정"
            >
              <span>⚙️ Client ID</span>
            </button>
          )}

          <button
            type="button"
            class="launcher-btn-secondary"
            onClick={loadGames}
            disabled={isLoading}
            title={`${displayDir} 폴더 다시 스캔`}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className={`size-4 text-amber-400 ${isLoading ? "animate-spin" : ""}`}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99"
              />
            </svg>
            <span>목록 새로고침</span>
          </button>

          <button
            type="button"
            class="launcher-btn-secondary"
            onClick={() => setShowGuideModal(true)}
            title="새 게임을 로컬 폴더에 추가하는 방법 안내"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="size-4 text-sky-400"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.879 7.519c1.171-1.025 3.071-1.025 4.242 0 1.172 1.025 1.172 2.687 0 3.712-.203.179-.43.326-.67.442-.745.361-1.45.999-1.45 1.827v.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 5.25h.008v.008H12v-.008Z"
              />
            </svg>
            <span>게임 추가 방법</span>
          </button>

          <button
            type="button"
            data-skip-auto-reconnect="true"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/40 hover:bg-emerald-900/60 text-emerald-300 text-xs font-medium transition-all shadow-sm shadow-emerald-950"
            onClick={handlePickCustomZip}
            title="소장 중인 .zip 게임 파일을 직접 올려서 실행"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="size-4"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v6m3-3H9m12 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"
              />
            </svg>
            <span>내 .zip 게임 실행</span>
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main class="launcher-main">
        {/* Controls Bar: Search & Category Tabs */}
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 mb-6">
          <div class="flex items-center gap-1.5 p-1 bg-gray-900 border border-gray-800 rounded-lg flex-wrap">
            <button
              type="button"
              class={`px-3 py-1 text-xs rounded font-medium transition-all ${
                selectedCategory === "all"
                  ? "bg-amber-500 text-gray-950 font-bold shadow-sm"
                  : "text-gray-400 hover:text-gray-200"
              }`}
              onClick={() => setSelectedCategory("all")}
            >
              전체 ({games.length})
            </button>
            <button
              type="button"
              class={`px-3 py-1 text-xs rounded font-medium transition-all ${
                selectedCategory === "original"
                  ? "bg-amber-500 text-gray-950 font-bold shadow-sm"
                  : "text-gray-400 hover:text-gray-200"
              }`}
              onClick={() => setSelectedCategory("original")}
            >
              원본 & 교정판
            </button>
            <button
              type="button"
              class={`px-3 py-1 text-xs rounded font-medium transition-all ${
                selectedCategory === "mods"
                  ? "bg-amber-500 text-gray-950 font-bold shadow-sm"
                  : "text-gray-400 hover:text-gray-200"
              }`}
              onClick={() => setSelectedCategory("mods")}
            >
              외전 & 확장 모드
            </button>
            {hasOtherGames && (
              <button
                type="button"
                class={`px-3 py-1 text-xs rounded font-medium transition-all ${
                  selectedCategory === "other"
                    ? "bg-amber-500 text-gray-950 font-bold shadow-sm"
                    : "text-gray-400 hover:text-gray-200"
                }`}
                onClick={() => setSelectedCategory("other")}
              >
                기타 로컬 게임
              </button>
            )}
            <div class="h-4 w-px bg-gray-800 mx-1 hidden sm:block" />
            <button
              type="button"
              class={`px-2.5 py-1 text-xs rounded font-medium transition-all flex items-center gap-1 ${
                groupVariants
                  ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                  : "text-gray-400 hover:text-gray-200"
              }`}
              onClick={() => setGroupVariants(!groupVariants)}
              title="대항해시대2 등 패치/모드 버전을 하나의 카드로 묶거나 펼쳐서 봅니다"
            >
              <span>{groupVariants ? "🗂️ 폴더별 묶어보기 중" : "📑 개별 카드로 보기 중"}</span>
            </button>
          </div>

          <div class="relative w-full sm:w-64">
            <input
              type="text"
              value={searchQuery}
              onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
              placeholder="게임 검색 (제목, 폴더명 등)..."
              class="w-full px-3 py-1.5 pl-8 bg-gray-900 border border-gray-800 rounded-lg text-xs text-gray-200 placeholder-gray-500 focus:outline-none focus:border-amber-500/60"
            />
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              className="size-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"
              />
            </svg>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                class="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300 text-xs"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {/* Silent Google Session Refresh Banner */}
        {storageMode === "google-drive" && pendingDriveReconnect && (
          <div class="mb-4 px-4 py-2.5 rounded-xl border border-sky-700/50 bg-sky-950/30 text-xs text-sky-200 flex items-center justify-between gap-3 flex-wrap">
            <span>
              🔄 Google 로그인 세션 갱신 대기 중 ({googleUser?.email || "이전 계정"}) — 화면을 클릭하거나 게임을 실행하면 자동으로 재연결됩니다.
            </span>
            <button
              type="button"
              data-skip-auto-reconnect="true"
              onClick={handleGoogleSignIn}
              class="px-2.5 py-1 rounded bg-sky-500 hover:bg-sky-400 text-gray-950 font-bold text-[11px] shrink-0"
            >
              지금 재연결
            </button>
          </div>
        )}

        {/* Drive Upload Progress Banner */}
        {driveUploadProgress && (
          <div class="mb-6 p-4 rounded-xl border border-sky-700/60 bg-sky-950/30 text-xs text-sky-200 space-y-2">
            <div class="flex items-center justify-between gap-4">
              <span class="font-bold">
                ☁️ 내 Google Drive({GOOGLE_DRIVE_ROOT_FOLDER_NAME})로 업로드 중...
              </span>
              <span class="font-mono text-sky-300">
                {driveUploadProgress.uploaded + driveUploadProgress.skipped} /{" "}
                {driveUploadProgress.total || "?"}
              </span>
            </div>
            {driveUploadProgress.total > 0 && (
              <div class="w-full h-1.5 bg-gray-900 rounded-full overflow-hidden">
                <div
                  class="h-full bg-sky-400 transition-all"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        ((driveUploadProgress.uploaded +
                          driveUploadProgress.skipped) /
                          driveUploadProgress.total) *
                          100,
                      ),
                    )}%`,
                  }}
                />
              </div>
            )}
            <div class="text-[11px] text-sky-400/90 font-mono truncate">
              {driveUploadProgress.currentFile}
            </div>
          </div>
        )}

        {/* Status Banner */}
        {statusMessage && (
          <div class="mb-6 p-3.5 rounded-xl border border-emerald-700/50 bg-emerald-950/30 text-xs text-emerald-200 flex items-center justify-between gap-4">
            <span>{statusMessage}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              class="text-emerald-400 hover:text-emerald-200 font-bold"
            >
              ✕
            </button>
          </div>
        )}

        {/* Loading / Error State */}
        {loadError && (
          <div class="mb-6 p-4 rounded-xl border border-red-800/60 bg-red-950/30 text-xs text-red-300 flex items-center justify-between gap-4">
            <div>
              <div class="font-bold mb-0.5">
                {storageMode === "google-drive"
                  ? "Google Drive 연결 오류"
                  : "로컬 게임 폴더 연결 오류"}
              </div>
              <div class="text-red-400">{loadError}</div>
            </div>
            <button
              type="button"
              onClick={
                storageMode === "google-drive" && !isDriveConnected
                  ? handleGoogleSignIn
                  : loadGames
              }
              class="px-3 py-1.5 bg-red-900/60 hover:bg-red-800 rounded text-white font-medium shrink-0"
            >
              다시 시도
            </button>
          </div>
        )}

        {isLoading && games.length === 0 ? (
          <div class="text-center py-20 border border-dashed border-gray-800 rounded-xl text-gray-400 text-sm font-mono">
            {displayDir} 디렉터리를 스캔하는 중...
          </div>
        ) : (
          <>
            {/* Game Cards Grid */}
            <div class="game-grid">
              {displayGroups.map(({ groupKey, variants }) => {
                const selectedVariantId = selectedVariantIds[groupKey];
                const normalizedSelectedVariantId = selectedVariantId
                  ? normalizeGameSelectionId(selectedVariantId)
                  : undefined;
                const game =
                  (normalizedSelectedVariantId &&
                    variants.find(
                      (v) =>
                        v.id === selectedVariantId ||
                        normalizeGameSelectionId(v.id) ===
                          normalizedSelectedVariantId,
                    )) ||
                  variants[0];
                const isGrouped = variants.length > 1;
                const normalizedGameId = normalizeGameSelectionId(game.id);
                const activeEntry =
                  entryOverrides[normalizedGameId] ||
                  entryOverrides[game.id] ||
                  game.entry;
                const execList = game.executables && game.executables.length > 0
                  ? game.executables
                  : [game.entry];

                return (
                  <div key={groupKey} class="game-card group">
                    {/* Game Thumbnail / Cover */}
                    <div class="game-card__media">
                      {game.coverImage ? (
                        <img
                          src={game.coverImage}
                          alt={game.title}
                          class="game-card__img"
                        />
                      ) : (
                        <div class="game-card__placeholder">
                          <span class="font-mono text-4xl text-gray-600 font-bold">
                            {game.title.slice(0, 2).toUpperCase()}
                          </span>
                        </div>
                      )}

                      {/* Badge Overlay */}
                      <div class="absolute top-2.5 left-2.5 z-10 flex items-center gap-1.5">
                        {isGrouped && (
                          <span class="px-2 py-0.5 text-[10px] font-bold rounded bg-emerald-500/95 text-gray-950 shadow-md">
                            📂 {game.group ? `${game.group} · ` : ""}{variants.length}종
                          </span>
                        )}
                        {game.badge && (
                          <span class="px-2 py-0.5 text-[10px] font-semibold rounded bg-amber-500/90 text-gray-950 shadow-md">
                            {game.badge}
                          </span>
                        )}
                      </div>

                      {game.version && (
                        <div class="absolute top-2.5 right-2.5 z-10">
                          <span class="px-2 py-0.5 text-[10px] font-mono rounded bg-gray-900/80 text-gray-300 border border-gray-700/50 backdrop-blur-sm">
                            {game.version}
                          </span>
                        </div>
                      )}

                      {/* Hover Play Button */}
                      <div class="game-card__overlay">
                        <button
                          type="button"
                          class="game-card__play-btn"
                          onClick={() => handleLaunchGame(game)}
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="currentColor"
                            className="size-7"
                          >
                            <path
                              fillRule="evenodd"
                              d="M4.5 5.653c0-1.427 1.529-2.33 2.779-1.643l11.54 6.347c1.295.712 1.295 2.573 0 3.286L7.28 19.99c-1.25.687-2.779-.217-2.779-1.643V5.653Z"
                              clipRule="evenodd"
                            />
                          </svg>
                          <span>게임 시작</span>
                        </button>
                      </div>
                    </div>

                    {/* Game Info */}
                    <div class="game-card__body">
                      <div class="flex items-start justify-between gap-2 mb-1">
                        <div>
                          <h2 class="game-card__title">{game.title}</h2>
                          {game.originalTitle && (
                            <p class="game-card__subtitle">{game.originalTitle}</p>
                          )}
                        </div>
                        {game.releaseYear && (
                          <span class="game-card__year">{game.releaseYear}</span>
                        )}
                      </div>

                      {isGrouped && (
                        <div class="my-2 p-2 rounded-lg bg-gray-950/80 border border-amber-500/30">
                          <label class="block text-[10px] font-mono text-amber-300/90 mb-1">
                            시리즈 / 버전 선택 ({variants.length}종)
                          </label>
                          <select
                            value={game.id}
                            ref={(el) => {
                              if (el && el.value !== game.id) {
                                el.value = game.id;
                              }
                            }}
                            onChange={(e) =>
                              handleSelectVariant(
                                groupKey,
                                (e.target as HTMLSelectElement).value,
                              )
                            }
                            class="w-full px-2.5 py-1.5 rounded bg-gray-900 hover:bg-gray-800 text-xs text-amber-200 font-medium border border-gray-700 cursor-pointer focus:outline-none focus:border-amber-400"
                          >
                            {variants.map((v) => (
                              <option
                                key={v.id}
                                value={v.id}
                                selected={v.id === game.id}
                              >
                                {v.title} {v.version ? `(${v.version})` : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div class="flex flex-wrap items-center gap-1.5 my-2">
                        {game.developer && (
                          <span class="game-tag bg-blue-950/60 text-blue-300 border border-blue-800/40">
                            {game.developer}
                          </span>
                        )}
                        {game.genre && (
                          <span class="game-tag bg-amber-950/60 text-amber-300 border border-amber-800/40">
                            {game.genre}
                          </span>
                        )}

                        {execList.length > 1 ? (
                          <select
                            value={activeEntry}
                            ref={(el) => {
                              if (el && el.value !== activeEntry) {
                                el.value = activeEntry;
                              }
                            }}
                            onChange={(e) =>
                              handleSelectEntry(
                                game.id,
                                (e.target as HTMLSelectElement).value,
                              )
                            }
                            title="실행할 DOS 프로그램(.COM/.EXE/.BAT) 선택"
                            class="game-tag bg-gray-800 hover:bg-gray-700 text-gray-200 font-mono border border-gray-700 cursor-pointer focus:outline-none focus:border-amber-400"
                          >
                            {execList.map((exe) => (
                              <option
                                key={exe}
                                value={exe}
                                selected={exe === activeEntry}
                              >
                                {exe}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span class="game-tag bg-gray-800 text-gray-400 font-mono">
                            {activeEntry}
                          </span>
                        )}
                      </div>

                      {game.description && (
                        <p class="game-card__desc">{game.description}</p>
                      )}

                      <div class="mt-4 pt-3 border-t border-gray-800/80 flex items-center justify-between gap-2">
                        <div
                          class="text-[11px] text-gray-500 font-mono flex items-center gap-1.5 truncate min-w-0"
                          title={game.localPath || ""}
                        >
                          <span class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0"></span>
                          <span class="truncate">
                            {game.localPath || `저장: ${game.saveFile || "자동"}`}
                          </span>
                        </div>

                        <div class="flex items-center gap-1.5 shrink-0">
                          {availableCores.length > 1 && (
                            <select
                              value={resolveGameCoreId(game.id)}
                              onChange={(e) =>
                                handleCoreChange(
                                  game.id,
                                  (e.target as HTMLSelectElement).value,
                                )
                              }
                              onClick={(e) => e.stopPropagation()}
                              data-testid={`core-select-${game.id}`}
                              title="실행 에뮬레이터 코어 선택"
                              class="px-1.5 py-1 text-[11px] rounded bg-gray-900 text-gray-200 border border-gray-700 hover:border-violet-500/60 focus:outline-none focus:border-violet-400 cursor-pointer"
                            >
                              {availableCores.map((core) => (
                                <option
                                  key={core.id}
                                  value={core.id}
                                  selected={resolveGameCoreId(game.id) === core.id}
                                >
                                  {core.supportsSnapshot
                                    ? `📸 ${core.shortLabel}`
                                    : core.shortLabel}
                                </option>
                              ))}
                            </select>
                          )}

                          <button
                            type="button"
                            class="game-card__quick-play shrink-0"
                            data-testid={`play-btn-${game.id}`}
                            onClick={() => handleLaunchGame(game)}
                          >
                            플레이 ▶
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {filteredGames.length === 0 && (
              <div
                class={`text-center py-16 px-6 border border-dashed border-gray-800 rounded-xl bg-gray-900/30 ${
                  pendingReconnectHandle && games.length === 0 && isStaticHost && !isUsingBrowserDir
                    ? "cursor-pointer hover:border-amber-500/50 transition-colors"
                    : ""
                }`}
              >
                {games.length === 0 ? (
                  <div class="max-w-md mx-auto space-y-4">
                    {storageMode === "google-drive" ? (
                      !isDriveConnected ? (
                        <>
                          <div class="text-4xl">☁️</div>
                          <p class="text-gray-200 text-base font-bold">
                            본인 Google Drive에 연결해 어디서나 플레이하세요
                          </p>
                          <p class="text-gray-400 text-xs leading-relaxed">
                            로그인하면 <strong>내 Google Drive</strong> 안에{" "}
                            <code class="text-sky-300 font-mono">
                              {GOOGLE_DRIVE_ROOT_FOLDER_NAME}
                            </code>{" "}
                            전용 폴더가 생성됩니다. 실행 시 브라우저 로컬 캐시로 내려받아
                            빠르게 구동하고, 세이브가 바뀌면 내 드라이브로 자동 동기화합니다.
                          </p>
                          <div class="flex items-center justify-center gap-2.5 flex-wrap pt-2">
                            <button
                              type="button"
                              data-skip-auto-reconnect="true"
                              onClick={handleGoogleSignIn}
                              class="px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-gray-950 text-xs font-bold transition-colors shadow-lg shadow-sky-950/50"
                            >
                              ☁️ 내 Google 계정으로 로그인
                            </button>
                            {!getBuiltInGoogleClientId() && (
                              <button
                                type="button"
                                data-skip-auto-reconnect="true"
                                onClick={() => {
                                  setClientIdInput(getConfiguredGoogleClientId());
                                  setShowDriveConfigModal(true);
                                }}
                                class="px-4 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 text-xs font-semibold transition-colors"
                              >
                                ⚙️ OAuth Client ID 설정
                              </button>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          <div class="text-4xl">☁️</div>
                          <p class="text-gray-200 text-base font-bold">
                            내 Google Drive의{" "}
                            <code class="text-sky-300 font-mono">
                              {GOOGLE_DRIVE_ROOT_FOLDER_NAME}
                            </code>{" "}
                            폴더가 비어 있습니다
                          </p>
                          <p class="text-gray-400 text-xs leading-relaxed">
                            PC에 있는 DOS 게임 폴더를 한 번 업로드해 두면, 이후 다른 PC나
                            모바일 브라우저에서도 로그인만으로 바로 이어서 플레이할 수 있습니다.
                          </p>
                          <div class="flex items-center justify-center gap-2.5 flex-wrap pt-2">
                            <button
                              type="button"
                              data-skip-auto-reconnect="true"
                              disabled={Boolean(driveUploadProgress)}
                              onClick={handleUploadFolderToDrive}
                              class="px-4 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-gray-950 text-xs font-bold transition-colors shadow-lg shadow-sky-950/50 disabled:opacity-50"
                            >
                              ⬆️ 내 PC에서 게임 폴더 올리기
                            </button>
                            <button
                              type="button"
                              onClick={loadGames}
                              class="px-4 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 text-xs font-semibold transition-colors"
                            >
                              🔄 목록 새로고침
                            </button>
                          </div>
                        </>
                      )
                    ) : (
                      <>
                        <div class="text-4xl">📂</div>
                        {isStaticHost && !isUsingBrowserDir ? (
                          <>
                            <p class="text-gray-200 text-base font-bold">
                              {pendingReconnectHandle
                                ? `이전 폴더(${pendingReconnectHandle.name}) 연결 대기 중`
                                : "내 컴퓨터의 DOS 게임 폴더를 연결해 주세요"}
                            </p>
                            <p class="text-gray-400 text-xs leading-relaxed">
                              {pendingReconnectHandle ? (
                                <>
                                  브라우저 보안 정책으로 인해 화면 아무 곳이나 클릭하면{" "}
                                  <code class="text-amber-300 font-mono">
                                    {pendingReconnectHandle.name}
                                  </code>{" "}
                                  폴더 권한 확인 후 바로 연결됩니다. 원하시면 아래에서 다른 폴더로 바꿀 수 있습니다.
                                </>
                              ) : (
                                <>
                                  게임 파일과 세이브는 서버나 GitHub에 올라가지 않으며,
                                  브라우저에서 선택한 로컬 폴더(예:{" "}
                                  <code class="text-amber-300 font-mono">~/games/dos-box</code>)에서
                                  직접 읽고 저장합니다.
                                </>
                              )}
                            </p>
                            <div class="flex items-center justify-center gap-2.5 flex-wrap pt-2">
                              <button
                                type="button"
                                data-skip-auto-reconnect="true"
                                onClick={handlePickLocalFolder}
                                class="px-4 py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-950 text-xs font-bold transition-colors shadow-lg shadow-amber-950/50"
                              >
                                📂 {pendingReconnectHandle ? "다른 로컬 폴더 선택" : "로컬 게임 폴더 선택하기"}
                              </button>
                              <button
                                type="button"
                                data-skip-auto-reconnect="true"
                                onClick={() => handleSwitchStorageMode("google-drive")}
                                class="px-4 py-2.5 rounded-lg bg-sky-950/60 hover:bg-sky-900/70 text-sky-300 border border-sky-500/40 text-xs font-semibold transition-colors"
                              >
                                ☁️ Google Drive로 연결
                              </button>
                              <button
                                type="button"
                                data-skip-auto-reconnect="true"
                                onClick={handlePickCustomZip}
                                class="px-4 py-2.5 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/70 text-emerald-300 border border-emerald-500/40 text-xs font-semibold transition-colors"
                              >
                                📦 .zip 파일로 바로 실행
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <p class="text-gray-300 text-sm font-medium">
                              <code class="text-amber-400 font-mono">{displayDir}</code> 폴더가 비어 있습니다.
                            </p>
                            <p class="text-gray-500 text-xs mt-1">
                              해당 경로에 DOS 게임 폴더를 넣은 뒤 &quot;목록 새로고침&quot;을 누르거나 다른 로컬 폴더를 선택하세요.
                            </p>
                          </>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <>
                    <p class="text-gray-400 text-sm">
                      &quot;{searchQuery}&quot;에 일치하는 게임을 찾을 수 없습니다.
                    </p>
                    <button
                      type="button"
                      class="mt-3 text-xs text-amber-400 underline"
                      onClick={() => {
                        setSearchQuery("");
                        setSelectedCategory("all");
                      }}
                    >
                      전체 목록 보기
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        )}

        {/* Info & Tips Box */}
        <div class="mt-12 p-5 rounded-xl border border-gray-800/80 bg-gray-900/40 backdrop-blur">
          <h3 class="text-xs font-bold text-gray-300 mb-3 flex items-center gap-2 uppercase tracking-wider font-mono">
            <span class="text-amber-400">💡</span> 기본 조작 가이드 & 로컬 동기화 안내
          </h3>
          <div class="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-gray-400">
            <div class="space-y-1">
              <div class="font-medium text-gray-300">키보드 조작</div>
              <div>방향키: 이동 및 메뉴 선택</div>
              <div>Enter / Space: 확인 및 대화 진행</div>
              <div>Esc: 취소 및 이전 메뉴</div>
              <div>숫자패드 또는 UIO/JKL/M,.: 대각선 이동</div>
            </div>
            <div class="space-y-1">
              <div class="font-medium text-gray-300">모바일 / 터치 지원</div>
              <div>화면 터치 가상 조이스틱 내장</div>
              <div>화면 하단 대항해시대2 전용 키패드 토글 가능</div>
              <div>가로 모드(Landscape) 플레이 권장</div>
            </div>
            <div class="space-y-1">
              <div class="font-medium text-gray-300">
                {storageMode === "google-drive"
                  ? "Google Drive 캐시 & 세이브 동기화"
                  : "로컬 세이브 실시간 동기화"}
              </div>
              {storageMode === "google-drive" ? (
                <>
                  <div>최초 실행 시 브라우저 로컬 캐시로 다운로드 후 구동</div>
                  <div>2회차부터 변경된 파일(md5)만 내려받아 즉시 실행</div>
                  <div>세이브 변경 시 로컬 캐시 우선 저장 + 내 Drive 자동 업로드</div>
                </>
              ) : (
                <>
                  <div>게임 저장 시 <code class="text-gray-300 font-mono">{displayDir}</code> 원본 폴더에 자동 반영</div>
                  <div>네이티브 DOSBox와 세이브 파일 100% 호환</div>
                  <div>원본 초기 상태 자동 백업 및 세이브 초기화 지원</div>
                </>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* Guide Modal: How to add games */}
      {showGuideModal && (
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div class="w-full max-w-lg bg-gray-900 border border-gray-700 rounded-xl p-6 shadow-2xl space-y-4">
            <div class="flex items-center justify-between pb-3 border-b border-gray-800">
              <h3 class="text-base font-bold text-white flex items-center gap-2">
                <span class="text-amber-400">🎮</span> 로컬 DOS 게임 추가 방법
              </h3>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                class="text-gray-400 hover:text-white text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div class="space-y-4 text-xs text-gray-300 leading-relaxed">
              <p>
                별도로 코드를 수정하거나 압축할 필요 없이 로컬{" "}
                <code class="text-amber-400 bg-gray-950 px-1.5 py-0.5 rounded font-mono">
                  {displayDir}
                </code>{" "}
                경로에 게임을 넣기만 하면 됩니다!
              </p>

              <div class="p-3 bg-gray-950 rounded border border-gray-800 space-y-2">
                <div class="font-semibold text-amber-300">
                  1단계: {displayDir} 아래에 게임 폴더 (또는 .zip) 복사
                </div>
                <div>
                  DOS 게임 폴더를 그대로 복사해 넣으세요. 실행 파일(.BAT / .COM / .EXE)을 자동으로 감지합니다.
                  <br />
                  <span class="text-gray-500 font-mono">
                    예: {displayDir}/sam3/MAIN.EXE 또는 {displayDir}/doom.zip
                  </span>
                </div>
              </div>

              <div class="p-3 bg-gray-950 rounded border border-gray-800 space-y-2">
                <div class="font-semibold text-amber-300">
                  2단계 (선택): 메타데이터 & 썸네일 지정
                </div>
                <div>
                  게임 폴더 안에{" "}
                  <code class="text-amber-400 bg-gray-900 px-1 py-0.5 rounded font-mono">
                    cover.png
                  </code>{" "}
                  이미지를 넣으면 카드 썸네일로 표시되며,{" "}
                  <code class="text-amber-400 bg-gray-900 px-1 py-0.5 rounded font-mono">
                    game.json
                  </code>{" "}
                  파일로 제목/설명/기본 실행 파일을 지정할 수 있습니다:
                </div>
                <pre class="p-2 bg-gray-900 text-gray-300 rounded font-mono text-[11px] overflow-x-auto">
{`{
  "title": "삼국지 3",
  "developer": "KOEI",
  "entry": "MAIN.EXE",
  "saveFile": "SAVEDATA.DAT"
}`}
                </pre>
              </div>

              <p class="text-gray-400">
                폴더를 넣은 후 상단의 <strong>&quot;목록 새로고침&quot;</strong> 버튼을 누르면 즉시 런처에 표시됩니다.
              </p>
            </div>

            <div class="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                class="px-4 py-2 bg-amber-500 hover:bg-amber-400 rounded text-xs text-gray-950 font-bold transition-colors"
              >
                확인 완료
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Google Drive OAuth Client ID Modal */}
      {showDriveConfigModal && (
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div class="w-full max-w-xl max-h-[90vh] overflow-y-auto bg-gray-900 border border-gray-700 rounded-xl p-6 shadow-2xl space-y-4">
            <div class="flex items-center justify-between pb-3 border-b border-gray-800">
              <h3 class="text-base font-bold text-white flex items-center gap-2">
                <span class="text-sky-400">☁️</span> Google Drive OAuth Client ID 발급 및 설정
              </h3>
              <button
                type="button"
                onClick={() => setShowDriveConfigModal(false)}
                class="text-gray-400 hover:text-white text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <div class="space-y-3 text-xs text-gray-300 leading-relaxed">
              <p>
                Google 보안 정책상 외부 웹앱은 Google ID/비밀번호를 직접 입력받을 수 없으며,
                <strong>Google 공식 로그인 팝업(OAuth 2.0)</strong>을 띄우기 위한 무료{" "}
                <code class="text-sky-300 font-mono">Client ID</code>가 필요합니다.
                Client ID는 앱 식별자일 뿐이며, 로그인 시{" "}
                <strong>각자 본인의 Google Drive</strong>에만 연결됩니다.
              </p>

              <div class="p-3.5 bg-gray-950 rounded-lg border border-gray-800 space-y-2.5">
                <div class="font-semibold text-sky-300 flex items-center justify-between gap-2">
                  <span>📋 Google Cloud Console 무료 발급 절차 (약 2분 · 카드 등록 불필요)</span>
                  <a
                    href="https://console.cloud.google.com/"
                    target="_blank"
                    rel="noreferrer"
                    class="text-[11px] text-amber-300 hover:underline shrink-0"
                  >
                    콘솔 열기 ↗
                  </a>
                </div>

                <div class="space-y-2 text-[11px] text-gray-300">
                  <div class="p-2 rounded bg-gray-900/70 border border-gray-800/80 space-y-0.5">
                    <div class="font-semibold text-gray-100">
                      1단계. 프로젝트 생성 & Google Drive API 활성화
                    </div>
                    <div class="text-gray-400">
                      Google Cloud Console에서 새 프로젝트를 만든 뒤,{" "}
                      <a
                        href="https://console.cloud.google.com/apis/library/drive.googleapis.com"
                        target="_blank"
                        rel="noreferrer"
                        class="text-sky-300 underline"
                      >
                        Google Drive API 페이지 ↗
                      </a>
                      에서 <strong>[사용]</strong> 버튼을 누릅니다.
                    </div>
                  </div>

                  <div class="p-2 rounded bg-gray-900/70 border border-gray-800/80 space-y-0.5">
                    <div class="font-semibold text-gray-100">
                      2단계. OAuth 동의 화면 구성 (Google Auth Platform)
                    </div>
                    <div class="text-gray-400">
                      <a
                        href="https://console.cloud.google.com/auth/overview"
                        target="_blank"
                        rel="noreferrer"
                        class="text-sky-300 underline"
                      >
                        Google Auth Platform ↗
                      </a>
                      에서 <strong>[시작하기]</strong> → 앱 이름 입력(예: Web DOSBox),
                      대상은 <strong>외부(External)</strong>로 생성합니다.
                      <br />• <strong>대상(Audience)</strong> 메뉴에서 본인 Gmail을{" "}
                      <strong>테스트 사용자</strong>에 추가(즉시 사용 가능)하거나,
                      누구나 쓰게 하려면 <strong>[앱 게시]</strong>를 누릅니다.
                      <br />• <strong>데이터 액세스</strong> 범위는 비민감 스코프(
                      <code class="text-amber-300 font-mono">drive.file</code>)만 사용하므로
                      유료 보안 감사가 필요 없습니다.
                    </div>
                  </div>

                  <div class="p-2 rounded bg-gray-900/70 border border-gray-800/80 space-y-1">
                    <div class="font-semibold text-gray-100">
                      3단계. 웹 OAuth 클라이언트 ID 만들기
                    </div>
                    <div class="text-gray-400">
                      <a
                        href="https://console.cloud.google.com/auth/clients/create"
                        target="_blank"
                        rel="noreferrer"
                        class="text-sky-300 underline"
                      >
                        클라이언트 생성 페이지 ↗
                      </a>
                      에서 유형을 <strong>웹 애플리케이션</strong>으로 선택하고,{" "}
                      <strong>승인된 JavaScript 원본</strong>에 아래 주소를 추가합니다
                      (리디렉션 URI는 비워 두어도 됩니다 · 뒤에 경로 없이 도메인까지만 입력):
                    </div>
                    <div class="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
                      <code class="px-2 py-1 rounded bg-gray-950 border border-gray-800 text-sky-300 font-mono text-[11px]">
                        {window.location.origin}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(window.location.origin);
                          setCopiedOrigin(true);
                          setTimeout(() => setCopiedOrigin(false), 1800);
                        }}
                        class="px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 text-sky-300 font-mono text-[11px]"
                      >
                        {copiedOrigin ? "✓ 복사 완료" : "📋 주소 복사"}
                      </button>
                    </div>
                  </div>

                  <div class="p-2 rounded bg-gray-900/70 border border-gray-800/80 space-y-0.5">
                    <div class="font-semibold text-gray-100">
                      4단계. 발급된 Client ID 붙여넣기
                    </div>
                    <div class="text-gray-400">
                      생성 완료 팝업의{" "}
                      <code class="text-amber-300 font-mono">
                        ...apps.googleusercontent.com
                      </code>{" "}
                      값을 복사해 아래에 붙여넣으세요. (GitHub Pages에 내장해 누구나 바로
                      로그인하게 하려면 저장소{" "}
                      <code class="text-gray-200 font-mono">
                        Settings → Actions → Variables
                      </code>
                      에 <code class="text-amber-300 font-mono">VITE_GOOGLE_CLIENT_ID</code>
                      로 등록하면 됩니다.)
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label class="block text-xs font-mono text-gray-400 mb-1">
                  Google OAuth Client ID
                </label>
                <input
                  type="text"
                  value={clientIdInput}
                  onInput={(e) =>
                    setClientIdInput((e.target as HTMLInputElement).value)
                  }
                  placeholder="1234567890-xxxxxxxx.apps.googleusercontent.com"
                  class="w-full px-3 py-2 bg-gray-950 border border-gray-700 rounded text-xs text-white focus:border-sky-400 focus:outline-none font-mono"
                />
                {getBuiltInGoogleClientId() && (
                  <p class="mt-1 text-[11px] text-emerald-400">
                    ✓ 기본 내장 Client ID가 설정되어 있습니다.
                    {hasCustomGoogleClientId()
                      ? " (현재 브라우저 사용자 지정 값 사용 중)"
                      : ""}
                  </p>
                )}
              </div>
            </div>

            <div class="flex items-center justify-between gap-2 pt-2">
              {hasCustomGoogleClientId() ? (
                <button
                  type="button"
                  onClick={() => {
                    setCustomGoogleClientId("");
                    setClientIdInput(getBuiltInGoogleClientId());
                  }}
                  class="px-3 py-2 bg-gray-800 hover:bg-gray-700 rounded text-xs text-gray-300"
                >
                  기본값 복원
                </button>
              ) : (
                <div />
              )}
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowDriveConfigModal(false)}
                  class="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-xs text-gray-300"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={handleSaveClientId}
                  class="px-4 py-2 bg-sky-500 hover:bg-sky-400 rounded text-xs text-gray-950 font-bold"
                >
                  저장 후 로그인
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Custom Game Zip Modal */}
      {showCustomModal && customFile && (
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div class="w-full max-w-md bg-gray-900 border border-gray-700 rounded-xl p-6 shadow-2xl space-y-4">
            <div class="flex items-center justify-between pb-2 border-b border-gray-800">
              <h3 class="text-base font-bold text-white flex items-center gap-2">
                <span class="text-emerald-400">📦</span> 커스텀 게임 실행
              </h3>
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                class="text-gray-400 hover:text-white text-sm font-bold"
              >
                ✕
              </button>
            </div>

            <p class="text-xs text-gray-400 leading-relaxed">
              선택한 ZIP 파일 안에서 실행할 메인 실행 파일(.COM, .EXE, .BAT) 이름을 지정하세요.
            </p>

            <div class="space-y-3">
              <div>
                <label class="block text-xs font-mono text-gray-400 mb-1">
                  게임 제목
                </label>
                <input
                  type="text"
                  value={customTitle}
                  onInput={(e) => setCustomTitle((e.target as HTMLInputElement).value)}
                  class="w-full px-3 py-2 bg-gray-950 border border-gray-700 rounded text-sm text-white focus:border-amber-400 focus:outline-none font-mono"
                />
              </div>

              <div>
                <label class="block text-xs font-mono text-gray-400 mb-1">
                  실행 파일명
                </label>
                <input
                  type="text"
                  value={customEntry}
                  onInput={(e) => setCustomEntry((e.target as HTMLInputElement).value)}
                  class="w-full px-3 py-2 bg-gray-950 border border-gray-700 rounded text-sm text-white focus:border-amber-400 focus:outline-none font-mono"
                  placeholder="KOEI.COM 또는 PLAY.BAT"
                />
                <div class="flex gap-1.5 mt-1.5 flex-wrap">
                  {["KOEI.COM", "PLAY.BAT", "START.BAT", "GAME.EXE", "MAIN.EXE"].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCustomEntry(preset)}
                      class="px-2 py-0.5 bg-gray-800 hover:bg-gray-700 rounded text-[10px] text-gray-300 font-mono"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              {availableCores.length > 1 && (
                <div>
                  <label class="block text-xs text-gray-400 mb-1">
                    실행 코어 선택
                  </label>
                  <select
                    value={customCoreId}
                    onChange={(e) =>
                      setCustomCoreId((e.target as HTMLSelectElement).value)
                    }
                    class="w-full px-3 py-2 bg-gray-950 border border-gray-700 rounded text-sm text-white focus:border-violet-400 focus:outline-none"
                  >
                    {availableCores.map((core) => (
                      <option
                        key={core.id}
                        value={core.id}
                        selected={customCoreId === core.id}
                      >
                        {core.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div class="p-3 bg-gray-950 rounded text-xs text-gray-400 space-y-1 font-mono border border-gray-800">
                <div>파일명: {customFile.name}</div>
                <div>크기: {(customFile.size / (1024 * 1024)).toFixed(2)} MB</div>
              </div>
            </div>

            <div class="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                class="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-xs text-gray-300 transition-colors"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleLaunchCustom}
                class="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-xs text-white font-bold transition-colors"
              >
                게임 구동 시작 ▶
              </button>
            </div>
          </div>
        </div>
      )}
      {showSaveHistoryModal && (
        <SaveHistoryModal
          onClose={() => setShowSaveHistoryModal(false)}
          onRolledBack={(res) => {
            setStatusMessage(
              `Google Drive 세이브 롤백 완료: ${res.relPath} (로컬 캐시 동기화됨)`,
            );
          }}
        />
      )}
    </div>
  );
}

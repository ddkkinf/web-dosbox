import { saveAs } from "file-saver";
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";

import {
  DRIVE_SAVE_HISTORY_CHANGED_EVENT,
  DriveSaveHistoryAction,
  DriveSaveHistorySummary,
  MAX_DRIVE_SAVE_HISTORY,
  RollbackDriveSaveResult,
  clearDriveSaveHistory,
  deleteDriveSaveHistoryEntry,
  getDriveSaveHistoryEntry,
  listDriveSaveHistory,
  rollbackDriveSaveHistoryEntry,
} from "../sources";

export interface SaveHistoryModalProps {
  /** Optional initial gameId filter (e.g. when opened from inside a running game) */
  initialGameId?: string;
  /** Optional label for the current game when filtering */
  currentGameTitle?: string;
  onClose: () => void;
  /** Called after a rollback succeeds so Game.tsx can sync live MEMFS / show toast */
  onRolledBack?: (result: RollbackDriveSaveResult) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return "방금 전";
  if (diffSec < 60) return `${diffSec}초 전`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}시간 전`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay}일 전`;
}

function getActionBadge(action: DriveSaveHistoryAction): {
  label: string;
  className: string;
} {
  switch (action) {
    case "mirror-sync":
      return {
        label: "로컬 동기화",
        className: "bg-emerald-950/80 text-emerald-300 border-emerald-700/60",
      };
    case "rollback":
      return {
        label: "롤백 복원",
        className: "bg-amber-950/80 text-amber-300 border-amber-700/60",
      };
    case "auto-save":
    default:
      return {
        label: "자동 업로드",
        className: "bg-sky-950/80 text-sky-300 border-sky-700/60",
      };
  }
}

export function SaveHistoryModal({
  initialGameId,
  currentGameTitle,
  onClose,
  onRolledBack,
}: SaveHistoryModalProps) {
  const [entries, setEntries] = useState<DriveSaveHistorySummary[]>([]);
  const [selectedGameId, setSelectedGameId] = useState<string>(
    initialGameId || "all",
  );
  const [isLoading, setIsLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadEntries = useCallback(async () => {
    setIsLoading(true);
    try {
      const list = await listDriveSaveHistory();
      setEntries(list);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEntries();
    const onChanged = () => {
      loadEntries();
    };
    window.addEventListener(DRIVE_SAVE_HISTORY_CHANGED_EVENT, onChanged);
    return () => {
      window.removeEventListener(DRIVE_SAVE_HISTORY_CHANGED_EVENT, onChanged);
    };
  }, [loadEntries]);

  const gameOptions = useMemo(() => {
    const map = new Map<string, string>();
    if (initialGameId && currentGameTitle) {
      map.set(initialGameId, currentGameTitle);
    }
    for (const item of entries) {
      if (!map.has(item.gameId)) {
        map.set(item.gameId, item.gameTitle);
      }
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [currentGameTitle, entries, initialGameId]);

  const filteredEntries = useMemo(() => {
    if (selectedGameId === "all") return entries;
    return entries.filter((e) => e.gameId === selectedGameId);
  }, [entries, selectedGameId]);

  const handleRollback = useCallback(
    async (
      entry: DriveSaveHistorySummary,
      target: "uploaded" | "previous",
    ) => {
      const label =
        target === "previous"
          ? `${formatDateTime(entry.createdAt)} 업로드 직전 상태`
          : `${formatDateTime(entry.createdAt)} 업로드 버전`;

      const ok = confirm(
        `[${entry.gameTitle}] ${entry.relPath} 파일을\n"${label}"으로 롤백하시겠습니까?\n\nGoogle Drive와 로컬 캐시에 즉시 덮어쓰며, 현재 파일은 새 이력으로 백업됩니다.`,
      );
      if (!ok) return;

      const key = `${entry.id}:${target}`;
      setBusyKey(key);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        const result = await rollbackDriveSaveHistoryEntry(entry.id, target);
        onRolledBack?.(result);
        setSuccessMessage(
          `[${entry.gameTitle}] ${result.relPath} → ${label}으로 롤백 완료`,
        );
        await loadEntries();
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "세이브 롤백 중 오류가 발생했습니다.",
        );
      } finally {
        setBusyKey(null);
      }
    },
    [loadEntries, onRolledBack],
  );

  const handleDownload = useCallback(
    async (entry: DriveSaveHistorySummary, target: "uploaded" | "previous") => {
      const full = await getDriveSaveHistoryEntry(entry.id);
      const bytes = target === "previous" ? full?.previousBytes : full?.bytes;
      if (!bytes) {
        setErrorMessage("다운로드할 스냅샷 데이터를 찾을 수 없습니다.");
        return;
      }
      const baseName = entry.relPath.split("/").pop() || entry.relPath;
      const d = new Date(entry.createdAt);
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
      const suffix = target === "previous" ? "prev" : "uploaded";
      saveAs(
        new Blob([bytes as unknown as BlobPart], {
          type: "application/octet-stream",
        }),
        `${stamp}_${suffix}_${baseName}`,
      );
    },
    [],
  );

  const handleDeleteOne = useCallback(
    async (entry: DriveSaveHistorySummary) => {
      await deleteDriveSaveHistoryEntry(entry.id);
      await loadEntries();
    },
    [loadEntries],
  );

  const handleClear = useCallback(async () => {
    const targetLabel =
      selectedGameId === "all"
        ? "모든 로컬 세이브 업로드 이력"
        : "선택한 게임의 로컬 세이브 업로드 이력";
    if (
      !confirm(
        `${targetLabel}을 삭제하시겠습니까?\n(Google Drive에 저장된 실제 세이브 파일에는 영향이 없습니다.)`,
      )
    ) {
      return;
    }
    await clearDriveSaveHistory(
      selectedGameId === "all" ? undefined : selectedGameId,
    );
    setSuccessMessage("선택한 로컬 이력을 삭제했습니다.");
    await loadEntries();
  }, [loadEntries, selectedGameId]);

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      data-skip-auto-reconnect="true"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busyKey) {
          onClose();
        }
      }}
    >
      <div class="w-full max-w-2xl max-h-[88vh] flex flex-col bg-gray-900 border border-gray-700 rounded-xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div class="flex items-center justify-between gap-3 px-5 py-4 border-b border-gray-800 shrink-0">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-sky-400 text-lg">🕒</span>
            <h3 class="text-sm sm:text-base font-bold text-white truncate">
              Google Drive 세이브 업로드 이력
            </h3>
            <span class="px-2 py-0.5 rounded-full bg-gray-800 border border-gray-700 text-[11px] font-mono text-gray-300 shrink-0">
              {entries.length} / {MAX_DRIVE_SAVE_HISTORY}
            </span>
          </div>
          <button
            type="button"
            disabled={Boolean(busyKey)}
            onClick={onClose}
            class="text-gray-400 hover:text-white text-sm font-bold px-2 py-1 rounded hover:bg-gray-800 disabled:opacity-40"
          >
            ✕
          </button>
        </div>

        {/* Info & Filter Bar */}
        <div class="px-5 py-3 bg-gray-950/70 border-b border-gray-800 space-y-2.5 shrink-0">
          <p class="text-[11px] text-gray-400 leading-relaxed">
            이 브라우저 로컬(IndexedDB)에 최근{" "}
            <strong class="text-gray-200">{MAX_DRIVE_SAVE_HISTORY}건</strong>의
            Google Drive 세이브 업로드 스냅샷을 자동 보관합니다. 잘못 업로드된
            경우 원하는 시점 또는 업로드 직전 상태로 Google Drive와 로컬 캐시를
            롤백할 수 있습니다.
          </p>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <label class="text-[11px] text-gray-400 font-mono shrink-0">
                게임 필터:
              </label>
              <select
                value={selectedGameId}
                onChange={(e) =>
                  setSelectedGameId((e.target as HTMLSelectElement).value)
                }
                class="bg-gray-900 border border-gray-700 rounded-md px-2.5 py-1 text-xs text-gray-200 focus:border-sky-400 focus:outline-none max-w-[240px]"
              >
                <option value="all">전체 게임 ({entries.length})</option>
                {gameOptions.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </div>

            {filteredEntries.length > 0 && (
              <button
                type="button"
                disabled={Boolean(busyKey)}
                onClick={handleClear}
                class="px-2.5 py-1 rounded-md border border-red-800/60 bg-red-950/40 hover:bg-red-900/50 text-red-300 text-[11px] font-medium transition-colors disabled:opacity-40"
              >
                {selectedGameId === "all" ? "전체 이력 비우기" : "이 게임 이력 삭제"}
              </button>
            )}
          </div>
        </div>

        {/* Status / Error Feedback */}
        {errorMessage && (
          <div class="mx-5 mt-3 px-3 py-2 rounded-lg bg-red-950/60 border border-red-800/70 text-red-200 text-xs shrink-0">
            ⚠️ {errorMessage}
          </div>
        )}
        {successMessage && (
          <div class="mx-5 mt-3 px-3 py-2 rounded-lg bg-emerald-950/60 border border-emerald-700/70 text-emerald-200 text-xs shrink-0">
            ✓ {successMessage}
          </div>
        )}

        {/* Entry List */}
        <div class="flex-1 overflow-y-auto px-5 py-3 space-y-2.5">
          {isLoading ? (
            <div class="py-12 text-center text-xs text-gray-400">
              업로드 이력을 불러오는 중...
            </div>
          ) : filteredEntries.length === 0 ? (
            <div class="py-12 text-center space-y-2">
              <div class="text-3xl opacity-60">🗂️</div>
              <p class="text-xs text-gray-400">
                아직 기록된 Google Drive 세이브 업로드 이력이 없습니다.
              </p>
              <p class="text-[11px] text-gray-500">
                Google Drive 모드에서 게임을 저장하면 자동으로 여기에 스냅샷이
                기록됩니다.
              </p>
            </div>
          ) : (
            filteredEntries.map((entry) => {
              const badge = getActionBadge(entry.action);
              const isBusyUploaded = busyKey === `${entry.id}:uploaded`;
              const isBusyPrevious = busyKey === `${entry.id}:previous`;
              const isAnyBusy = Boolean(busyKey);

              return (
                <div
                  key={entry.id}
                  class="p-3.5 rounded-lg bg-gray-950/80 border border-gray-800 hover:border-gray-700 transition-colors space-y-2"
                >
                  <div class="flex items-start justify-between gap-2 flex-wrap">
                    <div class="space-y-0.5 min-w-0">
                      <div class="flex items-center gap-2 flex-wrap">
                        <span class="text-xs font-bold text-gray-100">
                          {entry.gameTitle}
                        </span>
                        <code class="px-1.5 py-0.5 rounded bg-gray-900 border border-gray-700/80 text-[11px] font-mono text-amber-300">
                          {entry.relPath}
                        </code>
                        <span
                          class={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div class="flex items-center gap-2 flex-wrap text-[11px] text-gray-400 font-mono">
                        <span>{formatDateTime(entry.createdAt)}</span>
                        <span class="text-gray-600">·</span>
                        <span class="text-gray-300">
                          {formatRelativeTime(entry.createdAt)}
                        </span>
                        <span class="text-gray-600">·</span>
                        <span>{formatBytes(entry.size)}</span>
                        <span class="text-gray-600">·</span>
                        <span
                          class="text-gray-500"
                          title={`MD5: ${entry.md5}`}
                        >
                          #{entry.md5.slice(0, 8)}
                        </span>
                      </div>
                      {entry.note && (
                        <div class="text-[11px] text-amber-300/80 pt-0.5">
                          ↳ {entry.note}
                        </div>
                      )}
                    </div>

                    <div class="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={isAnyBusy}
                        onClick={() => handleDownload(entry, "uploaded")}
                        title="이 업로드 버전 파일 다운로드"
                        class="px-2 py-1 rounded bg-gray-800 hover:bg-gray-700 text-gray-300 text-[11px] disabled:opacity-40"
                      >
                        ⬇️
                      </button>
                      <button
                        type="button"
                        disabled={isAnyBusy}
                        onClick={() => handleDeleteOne(entry)}
                        title="이 이력 항목만 삭제"
                        class="px-2 py-1 rounded bg-gray-800 hover:bg-red-900/60 text-gray-400 hover:text-red-200 text-[11px] disabled:opacity-40"
                      >
                        🗑️
                      </button>
                    </div>
                  </div>

                  <div class="flex items-center gap-2 flex-wrap pt-1">
                    <button
                      type="button"
                      disabled={isAnyBusy}
                      onClick={() => handleRollback(entry, "uploaded")}
                      class="px-2.5 py-1.5 rounded-md bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-200 text-[11px] font-semibold transition-colors disabled:opacity-40"
                    >
                      {isBusyUploaded
                        ? "롤백 중..."
                        : "↩️ 이 버전으로 복원"}
                    </button>

                    {entry.hasPrevious && (
                      <button
                        type="button"
                        disabled={isAnyBusy}
                        onClick={() => handleRollback(entry, "previous")}
                        title={
                          entry.previousMd5
                            ? `업로드 직전 파일 (${formatBytes(entry.previousSize ?? 0)} · #${entry.previousMd5.slice(0, 8)})`
                            : "업로드 직전 파일로 되돌리기"
                        }
                        class="px-2.5 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[11px] font-semibold transition-colors disabled:opacity-40"
                      >
                        {isBusyPrevious
                          ? "되돌리는 중..."
                          : "⏪ 업로드 직전으로 되돌리기"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

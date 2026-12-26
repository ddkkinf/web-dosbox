import { DEFAULT_DOS_CORE_ID, DosCoreDefinition, DosCoreId } from "./types";

const coreRegistry = new Map<DosCoreId, DosCoreDefinition>();

/**
 * Registers a DOS emulator core. Existing cores and UI components do not need
 * to be modified when adding a new core (Open-Closed Principle).
 */
export function registerDosCore(core: DosCoreDefinition): void {
  coreRegistry.set(core.id, core);
}

export function listDosCores(): DosCoreDefinition[] {
  return Array.from(coreRegistry.values());
}

export function hasDosCore(id?: DosCoreId | null): boolean {
  return Boolean(id && coreRegistry.has(id));
}

export function getDosCore(id?: DosCoreId | null): DosCoreDefinition {
  if (id) {
    const matched = coreRegistry.get(id);
    if (matched) return matched;
  }
  const fallback = coreRegistry.get(DEFAULT_DOS_CORE_ID);
  if (fallback) return fallback;

  const first = coreRegistry.values().next().value as
    | DosCoreDefinition
    | undefined;
  if (!first) {
    throw new Error("등록된 DOS 에뮬레이터 코어가 없습니다.");
  }
  return first;
}

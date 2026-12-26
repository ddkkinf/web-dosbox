import type { ComponentType } from "preact";
import type { GameConfig, GameRuntimeSource } from "../sources/types";

/**
 * Open-ended emulator core identifier.
 * New cores can be registered via registerDosCore() without modifying existing code (OCP).
 */
export type DosCoreId = string;

export const DEFAULT_DOS_CORE_ID: DosCoreId = "js-dos";

export interface DosCoreRunnerProps {
  game: GameConfig;
  source: GameRuntimeSource;
  onExit: () => void;
}

export interface DosCoreDefinition {
  readonly id: DosCoreId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly supportsSnapshot: boolean;
  readonly Component: ComponentType<DosCoreRunnerProps>;
}

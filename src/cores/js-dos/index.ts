import { Game } from "../../components/Game";
import { DEFAULT_DOS_CORE_ID, DosCoreDefinition } from "../types";

/**
 * Existing js-dos 6.22 core wrapped without modifying Game.tsx.
 */
export const jsDosCore: DosCoreDefinition = {
  id: DEFAULT_DOS_CORE_ID,
  label: "js-dos 6.22 (기본)",
  shortLabel: "js-dos",
  description: "기존 기본 DOSBox 코어 (가볍고 빠름, 게임 내 세이브 지원)",
  supportsSnapshot: false,
  Component: Game,
};

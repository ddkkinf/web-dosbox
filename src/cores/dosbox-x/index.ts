import { DosCoreDefinition } from "../types";
import { DosboxXGame } from "./DosboxXGame";

export const DOSBOX_X_CORE_ID = "dosbox-x";

export const dosboxXCore: DosCoreDefinition = {
  id: DOSBOX_X_CORE_ID,
  label: "DOSBox-X (스냅샷 지원)",
  shortLabel: "DOSBox-X",
  description: "실시간 메모리 스냅샷 세이브/로드(F6/F7)를 지원하는 DOSBox-X 코어",
  supportsSnapshot: true,
  Component: DosboxXGame,
};

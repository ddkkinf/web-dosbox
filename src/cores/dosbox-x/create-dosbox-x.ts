/* eslint-disable @typescript-eslint/no-explicit-any */
import { load, once } from "nano-loader";
import type { CommandInterface, DosConfig, Emulators, InitFsEntry } from "emulators";
import type { CollectedVfsFile } from "../vfs-collector";

const baseUrl = import.meta.env.BASE_URL || "./";
const dosboxXBasePath = `${baseUrl}static/dosbox-x/`;

const loadEmulatorsScript = once(() => load(`${dosboxXBasePath}emulators.js`));

function getEmulatorsGlobal(): Emulators {
  const emu = (window as any).emulators as Emulators | undefined;
  if (!emu) {
    throw new Error("DOSBox-X 에뮬레이터 런타임(emulators.js)을 로드하지 못했습니다.");
  }
  return emu;
}

export interface CreateDosboxXOptions {
  entry: string;
  cycles?: number | string;
  files: CollectedVfsFile[];
  saveSlot?: number;
}

export const DOSBOX_X_SAVEFILE_NAME = "__dosbox_x_state.sav";
export const DOSBOX_X_SAVEFILE_POSIX_PATH = `/home/web_user/${DOSBOX_X_SAVEFILE_NAME}`;

export function buildDosboxXConfig(options: {
  entry: string;
  cycles?: number | string;
  saveSlot?: number;
}): DosConfig {
  const cyclesValue =
    options.cycles === undefined || options.cycles === null || options.cycles === ""
      ? "max"
      : typeof options.cycles === "number"
        ? `fixed ${options.cycles}`
        : String(options.cycles);

  const normalizedEntry = options.entry.replace(/\//g, "\\").trim();
  const firstToken = normalizedEntry.split(/\s+/)[0] || "";
  const entryCommand = firstToken.toUpperCase().endsWith(".BAT")
    ? `CALL ${normalizedEntry}`
    : normalizedEntry;
  const slot = options.saveSlot ?? 1;

  const dosboxConf = [
    "[sdl]",
    "autolock=false",
    "output=surface",
    "",
    "[dosbox]",
    "machine=svga_s3",
    "memsize=16",
    `saveslot=${slot}`,
    `savefile=${DOSBOX_X_SAVEFILE_POSIX_PATH}`,
    "forceloadstate=true",
    "compresssaveparts=true",
    "",
    "[cpu]",
    "core=auto",
    "cputype=auto",
    `cycles=${cyclesValue}`,
    "",
    "[mixer]",
    "nosound=false",
    "rate=44100",
    "blocksize=1024",
    "",
    "[sblaster]",
    "sbtype=sb16",
    "sbbase=220",
    "irq=7",
    "dma=1",
    "hdma=5",
    "sbmixer=true",
    "oplmode=auto",
    "oplemu=default",
    "oplrate=44100",
    "",
    "[speaker]",
    "pcspeaker=false",
    "",
    "[joystick]",
    "joysticktype=none",
    "",
    "[autoexec]",
    "@echo off",
    "mount c .",
    "c:",
    entryCommand,
    "exit",
    "",
  ].join("\n");

  return {
    dosboxConf,
    jsdosConf: {
      version: "8",
    },
  };
}

export async function createDosboxX(
  options: CreateDosboxXOptions,
): Promise<CommandInterface> {
  await loadEmulatorsScript();

  const emu = getEmulatorsGlobal();
  // Resolve absolute URL so Worker importScripts works reliably even with relative base ("./")
  const absolutePrefix = new URL(dosboxXBasePath, window.location.href).href;
  emu.pathPrefix = absolutePrefix;

  const config = buildDosboxXConfig({
    entry: options.entry,
    cycles: options.cycles,
    saveSlot: options.saveSlot ?? 1,
  });

  const initFs: InitFsEntry[] = [
    config,
    ...options.files.map((f) => ({
      path: f.path,
      contents: f.contents,
    })),
  ];

  try {
    return await emu.dosboxXWorker(initFs);
  } catch (workerErr) {
    console.warn(
      "[DOSBox-X] Worker launch failed, falling back to direct mode:",
      workerErr,
    );
    return await emu.dosboxXDirect(initFs);
  }
}

export function triggerDosboxXSaveState(ci: CommandInterface): void {
  ci.sendBackendEvent({
    type: "wc-trigger-event",
    event: "hand_savestate",
  });
}

export function triggerDosboxXLoadState(ci: CommandInterface): void {
  ci.sendBackendEvent({
    type: "wc-trigger-event",
    event: "hand_loadstate",
  });
}

export function triggerDosboxXPrevSlot(ci: CommandInterface): void {
  ci.sendBackendEvent({
    type: "wc-trigger-event",
    event: "hand_prevslot",
  });
}

export function triggerDosboxXNextSlot(ci: CommandInterface): void {
  ci.sendBackendEvent({
    type: "wc-trigger-event",
    event: "hand_nextslot",
  });
}

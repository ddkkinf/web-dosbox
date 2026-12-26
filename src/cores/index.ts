import { dosboxXCore } from "./dosbox-x";
import { jsDosCore } from "./js-dos";
import { registerDosCore } from "./registry";

// Register built-in cores (existing js-dos remains untouched default; new cores plug in via OCP)
registerDosCore(jsDosCore);
registerDosCore(dosboxXCore);

export * from "./types";
export * from "./registry";
export { DOSBOX_X_CORE_ID } from "./dosbox-x";

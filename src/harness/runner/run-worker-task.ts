#!/usr/bin/env node
// src/harness/runner/run-worker-task.ts
//
// Entrypoint delgado del rol "worker" (cheap_coder_implement). Toda la
// logica compartida con otros roles (parseo de TaskSpec, pin de proveedor
// Parasail, budget dual, unico turno de repair, emit final) vive en
// run-role-task-core.ts (runRoleTaskEntrypoint); este archivo solo aporta lo
// especifico del rol: como se parsea la salida del modelo y el prompt de
// repair con el shape de WorkerReport (ver workerReportSchema en
// src/harness/types.ts).
//
// Se lanza con cwd = el WORKTREE del task (nunca el working tree del
// usuario); eso lo decide el caller (PiSdkHarness, con cwd = spec.cwd que a
// su vez lo fija src/tools/implement.ts al valor de WorktreeHandle.path).
//
// Contrato de E/S identico al documentado en run-role-task-core.ts.

import { parseWorkerOutput } from "./parse-worker-output.js";
import { runRoleTaskEntrypoint } from "./run-role-task-core.js";

function buildRepairPrompt(): string {
  return [
    "Tu respuesta anterior no era un JSON valido con el shape requerido.",
    "Responde de nuevo, EXCLUSIVAMENTE con un unico bloque JSON valido (sin texto fuera del JSON, sin fences de markdown) con este shape:",
    '{ "summary": string, "tests": null | { "command": string, "passed": boolean }, "warnings": string[], "escalation": null | { "reason": string, "detail": string } }',
  ].join("\n");
}

runRoleTaskEntrypoint({
  roleLabel: "run-worker-task",
  parseOutput: parseWorkerOutput,
  buildRepairPrompt,
});

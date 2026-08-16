#!/usr/bin/env node
// src/harness/runner/run-tester-task.ts
//
// Entrypoint delgado del rol "tester" (cheap_coder_test). El reporte del
// tester comparte el MISMO shape que el del worker (workerReportSchema,
// resolucion SEN-751: implement y test comparten Report shape), por eso este
// runner reutiliza parseWorkerOutput y un prompt de repair identico al de
// run-worker-task.ts. Toda la logica compartida con otros roles (parseo de
// TaskSpec, pin de proveedor Parasail, budget dual, unico turno de repair,
// emit final) vive en run-role-task-core.ts (runRoleTaskEntrypoint); este
// archivo solo aporta la etiqueta de rol.
//
// Se lanza con cwd = el WORKTREE del task (nunca el working tree del
// usuario); eso lo decide el caller (PiSdkHarness, con cwd = spec.cwd que a
// su vez lo fija src/tools/test.ts al valor de WorktreeHandle.path).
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
  roleLabel: "run-tester-task",
  parseOutput: parseWorkerOutput,
  buildRepairPrompt,
});

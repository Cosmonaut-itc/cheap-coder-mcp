#!/usr/bin/env node
// src/harness/runner/run-scout-task.ts
//
// Entrypoint delgado del rol "scout" (cheap_coder_explore). Toda la logica
// compartida con otros roles (parseo de TaskSpec, pin de proveedor Parasail,
// budget dual, unico turno de repair, emit final) vive en
// run-role-task-core.ts (runRoleTaskEntrypoint); este archivo solo aporta lo
// especifico del rol: como se parsea la salida del modelo y el prompt de
// repair con el shape de ScoutReport.
//
// Contrato de E/S identico al documentado en run-role-task-core.ts.

import { parseScoutOutput } from "./parse-scout-output.js";
import { runRoleTaskEntrypoint } from "./run-role-task-core.js";

function buildRepairPrompt(): string {
  return [
    "Tu respuesta anterior no era un JSON valido con el shape requerido.",
    "Responde de nuevo, EXCLUSIVAMENTE con un unico bloque JSON valido (sin texto fuera del JSON, sin fences de markdown) con este shape:",
    '{ "summary": string, "importantSymbols": string[], "findings": string[], "recommendedNextSteps": string[], "escalation": null | { "reason": string, "detail": string } }',
  ].join("\n");
}

runRoleTaskEntrypoint({
  roleLabel: "run-scout-task",
  parseOutput: parseScoutOutput,
  buildRepairPrompt,
});

import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * Helpers compartidos entre las tools MCP (cheap_coder_explore,
 * cheap_coder_implement, ...): truncado server-side, generacion de taskId,
 * validacion de paths de entrada y resolucion de la raiz git. Viven aqui
 * (en vez de duplicarse por tool) porque el contrato de Envelope y las
 * reglas de validacion de input son las mismas para todas las tools (ver
 * CONTEXT.md).
 */

export const MAX_SUMMARY_CHARS = 8000;
export const MAX_LIST_ITEMS = 100;
const TRUNCATION_MARKER = "…[truncated]";

/** Trunca un string por caracteres, agregando un marcador visible. Server-side, no via Zod. */
export function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}${TRUNCATION_MARKER}`;
}

/** Trunca una lista por cantidad de items, agregando un marcador como ultimo elemento. */
export function truncateList(list: readonly string[], maxItems: number): string[] {
  if (list.length <= maxItems) return [...list];
  return [...list.slice(0, maxItems), TRUNCATION_MARKER];
}

/** task-<epoch>-<rand> : id de tarea, usado para correlacionar TaskSpec/TaskResult/telemetria. */
export function generateTaskId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `task-${Date.now()}-${rand}`;
}

/** Primer path invalido (vacio, absoluto, o con "..") de la lista, o null si todos son validos. */
export function findInvalidPath(paths: readonly string[]): string | null {
  for (const p of paths) {
    if (p.trim().length === 0) return p;
    if (path.isAbsolute(p)) return p;
    if (p.split("/").includes("..")) return p;
  }
  return null;
}

/**
 * Resuelve la raiz del repo git objetivo a partir de repoPath (input sellado
 * de la tool, siempre absoluto); lanza si no es un repo git.
 */
export function defaultGetRepoRoot(repoPath: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: repoPath,
      encoding: "utf-8",
    }).trim();
  } catch (err) {
    throw new Error(
      `repoPath (${repoPath}) no es un repo git o git no esta disponible: ${(err as Error).message}`,
    );
  }
}

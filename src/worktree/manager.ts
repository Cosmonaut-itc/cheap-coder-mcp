import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * Worktree manager: aisla las tareas de escritura del rol worker
 * (cheap_coder_implement) en un git worktree propio, para que el worker
 * jamas corra dentro del working tree del usuario (ver CONTEXT.md,
 * docs/cheap-coder-mcp-architecture.md "Git Worktree Isolation").
 *
 * Todas las operaciones son sincronas (execFileSync) por simplicidad y
 * porque corren en el proceso del servidor MCP, no en el runner del worker.
 */

export interface WorktreeHandle {
  /** Ruta absoluta al worktree creado. */
  path: string;
  /** Nombre de la branch creada junto con el worktree. */
  branch: string;
  /** SHA de HEAD del repo objetivo en el momento de crear el worktree (base de comparacion para el diff). */
  baseSha: string;
}

export interface WorktreeDiff {
  /** Union deduplicada de archivos modificados sin commitear + commiteados por el worker, relativos al worktree. */
  changedFiles: string[];
  /** Texto resumido (git diff --stat) de ambos segmentos, concatenado. */
  diffSummary: string;
  /** true si el worker hizo uno o mas commits por su cuenta dentro del worktree. */
  workerCommitted: boolean;
}

export interface CleanupResult {
  removed: boolean;
  /** Presente solo cuando removed === false: por que se conservo el worktree. */
  reason?: string;
}

function git(cwd: string, args: string[]): string {
  // stdio "pipe" explicito para las 3 streams: evita que avisos de git (p.ej.
  // "Preparing worktree...") se filtren al stderr del proceso padre (en el
  // servidor MCP real, stdout esta reservado para JSON-RPC; en tests, es
  // solo ruido).
  return execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Ruta base donde viven todos los worktrees de cheap-coder para un repo dado. */
function worktreesRootFor(repoRoot: string): string {
  return path.resolve(repoRoot, "..", ".cheap-coder", "worktrees");
}

/**
 * El taskId se usa VERBATIM como nombre de directorio y sufijo de branch:
 * generateTaskId() ya produce "task-<epoch>-<rand>", asi que el worktree
 * queda en .../worktrees/task-<...> y la branch en cheap-coder/task-<...>
 * (formato del doc de arquitectura), en correlacion literal con el taskId
 * del Envelope y de la telemetria JSONL (SEN-751).
 */
function worktreePathFor(repoRoot: string, taskId: string): string {
  return path.join(worktreesRootFor(repoRoot), taskId);
}

function branchNameFor(taskId: string): string {
  return `cheap-coder/${taskId}`;
}

/**
 * Crea (oportunisticamente prunea antes) un git worktree nuevo a partir del
 * HEAD actual de repoRoot, en una branch dedicada. El worker corre despues
 * con cwd = handle.path, nunca repoRoot. Lanza si `git worktree add` falla
 * (p.ej. la branch/directorio ya existen).
 */
export function createWorktree(repoRoot: string, taskId: string): WorktreeHandle {
  try {
    git(repoRoot, ["worktree", "prune"]);
  } catch {
    // Oportunista: si prune falla (p.ej. version vieja de git) no bloquea la creacion.
  }

  const baseSha = git(repoRoot, ["rev-parse", "HEAD"]);
  const worktreePath = worktreePathFor(repoRoot, taskId);
  const branch = branchNameFor(taskId);

  git(repoRoot, ["worktree", "add", worktreePath, "-b", branch]);

  return { path: worktreePath, branch, baseSha };
}

/**
 * Deriva changedFiles/diffSummary/workerCommitted a partir de git,
 * cubriendo tanto cambios sin commitear (incluidos archivos nuevos
 * untracked, vistos via `git add -A` + `git diff --cached`) como commits
 * que el worker haya hecho por su cuenta dentro del worktree (comparados
 * contra baseSha). Nunca usa el reporte del modelo como fuente del diff.
 */
export function deriveWorktreeDiff(worktreePath: string, baseSha: string): WorktreeDiff {
  // Staging de todo (incluye untracked) para que `git diff --cached` los vea.
  // No es un commit: el worker sigue sin haber commiteado nada por esto.
  git(worktreePath, ["add", "-A"]);

  const uncommittedFiles = git(worktreePath, ["diff", "--cached", "--name-only"])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const uncommittedStat = git(worktreePath, ["diff", "--cached", "--stat"]);

  const currentHead = git(worktreePath, ["rev-parse", "HEAD"]);
  const workerCommitted = currentHead !== baseSha;

  let committedFiles: string[] = [];
  let committedStat = "";
  if (workerCommitted) {
    committedFiles = git(worktreePath, ["diff", "--name-only", `${baseSha}..${currentHead}`])
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    committedStat = git(worktreePath, ["diff", "--stat", `${baseSha}..${currentHead}`]);
  }

  const changedFiles: string[] = [];
  const seen = new Set<string>();
  for (const file of [...committedFiles, ...uncommittedFiles]) {
    if (!seen.has(file)) {
      seen.add(file);
      changedFiles.push(file);
    }
  }

  const diffSummaryParts: string[] = [];
  if (workerCommitted && committedStat.length > 0) {
    diffSummaryParts.push(`Commits del worker (${baseSha.slice(0, 12)}..${currentHead.slice(0, 12)}):\n${committedStat}`);
  }
  if (uncommittedStat.length > 0) {
    diffSummaryParts.push(`Cambios sin commitear:\n${uncommittedStat}`);
  }

  return {
    changedFiles,
    diffSummary: diffSummaryParts.join("\n\n"),
    workerCommitted,
  };
}

/**
 * Ciclo de vida en error (decision SEN-750 sec.5, ver encargo): si el
 * worktree esta limpio (sin cambios sin commitear NI commits propios), se
 * elimina junto con su branch. Si tiene cualquier cambio, se conserva y se
 * devuelve el motivo para que el caller lo mencione en el texto de error.
 */
export function cleanupWorktreeOnError(repoRoot: string, handle: WorktreeHandle): CleanupResult {
  const diff = deriveWorktreeDiff(handle.path, handle.baseSha);
  const isClean = diff.changedFiles.length === 0 && !diff.workerCommitted;

  if (!isClean) {
    return {
      removed: false,
      reason: `El worktree en ${handle.path} tiene cambios (archivos modificados y/o commits propios); se conserva para inspeccion manual.`,
    };
  }

  git(repoRoot, ["worktree", "remove", handle.path]);
  git(repoRoot, ["branch", "-D", handle.branch]);

  return { removed: true };
}

import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  runnerOutputSchema,
  type RunnerOutcome,
  type RunnerOutput,
  type TaskResult,
  type TaskSpec,
  type WorkerHarness,
  type WorkerRole,
} from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Ruta por defecto al runner compilado para cada rol (dist/harness/runner/). */
const DEFAULT_RUNNER_PATH_BY_ROLE: Record<WorkerRole, string> = {
  scout: path.join(__dirname, "runner", "run-scout-task.js"),
  worker: path.join(__dirname, "runner", "run-worker-task.js"),
  tester: path.join(__dirname, "runner", "run-tester-task.js"),
};

/** Margen extra sobre budget.maxWallTimeMs antes de que el padre mate el subproceso a la fuerza. */
const DEFAULT_WALL_TIME_SAFETY_MARGIN_MS = 30_000;

const DEFAULT_API_KEY_ENV_VAR = "OPENROUTER_API_KEY";

/** Cuantos caracteres de stdout/stderr se preservan en errores de infraestructura. */
const RAW_OUTPUT_TAIL_CHARS = 4000;

type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ["pipe", "pipe", "pipe"] },
) => ChildProcess;

export interface PiSdkHarnessOptions {
  /**
   * Ruta explicita al script runner compilado, usada para CUALQUIER rol
   * (principalmente para tests). Si se omite, se resuelve por rol via
   * DEFAULT_RUNNER_PATH_BY_ROLE (dist/harness/runner/run-<rol>-task.js).
   */
  runnerPath?: string;
  /** Funcion de spawn inyectable para tests; default node:child_process.spawn real. */
  spawnFn?: SpawnFn;
  /** Nombre de la variable de entorno con la API key de OpenRouter. Default OPENROUTER_API_KEY. */
  apiKeyEnvVar?: string;
  /** Margen sobre budget.maxWallTimeMs antes del kill forzado del padre. */
  wallTimeSafetyMarginMs?: number;
}

function emptyUsage(): TaskResult["usage"] {
  return {
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    costUsd: null,
    provider: null,
  };
}

function infraError(message: string, rawOutput: string): TaskResult {
  return {
    status: "error",
    escalationReason: null,
    modelOutput: null,
    filesRead: [],
    toolCalls: 0,
    turns: 0,
    durationMs: 0,
    usage: emptyUsage(),
    rawOutput,
    errorMessage: message,
  };
}

/** Cola los ultimos maxChars caracteres, marcando que se trunco el inicio. */
function tail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `…[truncated]${text.slice(text.length - maxChars)}`;
}

/**
 * Traduce el "outcome" reportado por el runner (contrato interno, ver
 * runnerOutputSchema en src/harness/types.ts) al TaskResult.status publico.
 * Este es el UNICO lugar del codigo que conoce el tri-state de exit codes
 * (0/124/125/126/1); todo lo demas (tools MCP) solo ve status/escalationReason.
 */
function mapOutcomeToStatus(
  outcome: RunnerOutcome,
): { status: TaskResult["status"]; escalationReason: TaskResult["escalationReason"] } {
  switch (outcome) {
    case "completed":
      return { status: "completed", escalationReason: null };
    case "wall_timeout":
      return { status: "escalated", escalationReason: "wall_timeout" };
    case "tool_call_budget":
      return { status: "escalated", escalationReason: "tool_call_budget" };
    case "invalid_output":
    case "fatal_error":
      return { status: "error", escalationReason: null };
  }
}

function toTaskResult(payload: RunnerOutput): TaskResult {
  const modelOutput = payload.modelOutput as { escalation?: unknown } | null;
  const hasWorkerDeclaredEscalation =
    payload.outcome === "completed" &&
    modelOutput !== null &&
    typeof modelOutput === "object" &&
    (modelOutput as { escalation?: unknown }).escalation != null;

  const mapped = hasWorkerDeclaredEscalation
    ? { status: "escalated" as const, escalationReason: "worker_declared" as const }
    : mapOutcomeToStatus(payload.outcome);

  return {
    status: mapped.status,
    escalationReason: mapped.escalationReason,
    modelOutput: mapped.status === "error" ? null : payload.modelOutput,
    filesRead: payload.filesRead,
    toolCalls: payload.toolCalls,
    turns: payload.turns,
    durationMs: payload.durationMs,
    usage: payload.usage,
    rawOutput: payload.rawOutput,
    errorMessage: mapped.status === "error" ? payload.errorMessage : null,
  };
}

/**
 * PiSdkHarness: unico adapter WorkerHarness de V1. Ejecuta el runner
 * (src/harness/runner/run-scout-task.ts compilado) como subproceso Node,
 * cwd = repo objetivo, aislamiento duro. La API key de OpenRouter viaja
 * SOLO por el env del spawn, nunca por argv, nunca se persiste ni se loguea.
 */
export class PiSdkHarness implements WorkerHarness {
  private readonly runnerPathOverride: string | undefined;
  private readonly spawnFn: SpawnFn;
  private readonly apiKeyEnvVar: string;
  private readonly wallTimeSafetyMarginMs: number;

  constructor(options: PiSdkHarnessOptions = {}) {
    this.runnerPathOverride = options.runnerPath;
    this.spawnFn = options.spawnFn ?? (nodeSpawn as unknown as SpawnFn);
    this.apiKeyEnvVar = options.apiKeyEnvVar ?? DEFAULT_API_KEY_ENV_VAR;
    this.wallTimeSafetyMarginMs =
      options.wallTimeSafetyMarginMs ?? DEFAULT_WALL_TIME_SAFETY_MARGIN_MS;
  }

  async runTask(spec: TaskSpec): Promise<TaskResult> {
    const apiKey = process.env[this.apiKeyEnvVar];
    if (!apiKey) {
      return infraError(
        `Falta ${this.apiKeyEnvVar} en el entorno del servidor MCP; no se puede invocar al worker.`,
        "",
      );
    }

    return new Promise<TaskResult>((resolve) => {
      let settled = false;
      const settle = (result: TaskResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve(result);
      };

      const runnerPath = this.runnerPathOverride ?? DEFAULT_RUNNER_PATH_BY_ROLE[spec.role];

      let child: ChildProcess;
      try {
        child = this.spawnFn(process.execPath, [runnerPath], {
          cwd: spec.cwd,
          env: { ...process.env, [this.apiKeyEnvVar]: apiKey },
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (err) {
        settle(infraError(`No se pudo lanzar el subproceso runner: ${(err as Error).message}`, ""));
        return;
      }

      let stdout = "";
      let stderr = "";
      let killedBySafetyTimer = false;

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf-8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf-8");
      });

      const killTimer = setTimeout(
        () => {
          killedBySafetyTimer = true;
          child.kill("SIGKILL");
        },
        spec.budget.maxWallTimeMs + this.wallTimeSafetyMarginMs,
      );

      child.on("error", (err) => {
        settle(infraError(`Fallo al ejecutar el subproceso runner: ${err.message}`, tail(stdout + stderr, RAW_OUTPUT_TAIL_CHARS)));
      });

      child.on("close", (code) => {
        if (killedBySafetyTimer) {
          settle(
            infraError(
              `El subproceso runner no termino dentro del limite de tiempo de pared mas margen de seguridad (${spec.budget.maxWallTimeMs}ms + ${this.wallTimeSafetyMarginMs}ms) y fue matado por el proceso padre.`,
              tail(stdout + stderr, RAW_OUTPUT_TAIL_CHARS),
            ),
          );
          return;
        }

        const lastLine = stdout.trim().split("\n").pop() ?? "";
        let parsed: unknown;
        try {
          parsed = JSON.parse(lastLine);
        } catch {
          settle(
            infraError(
              `El subproceso runner (exit ${code}) no emitio un JSON valido en stdout.`,
              tail(stdout + stderr, RAW_OUTPUT_TAIL_CHARS),
            ),
          );
          return;
        }

        const validated = runnerOutputSchema.safeParse(parsed);
        if (!validated.success) {
          settle(
            infraError(
              `El subproceso runner (exit ${code}) emitio un payload que no cumple el contrato esperado: ${validated.error.message}`,
              tail(stdout + stderr, RAW_OUTPUT_TAIL_CHARS),
            ),
          );
          return;
        }

        settle(toTaskResult(validated.data));
      });

      child.stdin?.write(JSON.stringify(spec));
      child.stdin?.end();
    });
  }
}

// src/harness/runner/run-role-task-core.ts
//
// Nucleo compartido de los runners por rol (run-scout-task.ts,
// run-worker-task.ts). Centraliza TODO lo que no depende del shape del
// reporte final del modelo: parseo/validacion de TaskSpec desde stdin, el
// pin de proveedor (docs/research/harness-spike.md), la creacion de
// la sesion del pi SDK, el tracking de budget dual (tool-calls + wall time),
// el UNICO turno de repair, y el emit final + exit code tri-state.
//
// Lo unico que varia por rol es:
//   - como se parsea/valida la salida final del modelo (parseOutput)
//   - el prompt de repair especifico del shape de reporte de ese rol
//   - una etiqueta de log
//
// Contrato de E/S identico al de cada runner individual (ver comentario de
// cabecera de run-scout-task.ts para el detalle completo):
//   stdin  <- un unico TaskSpec como JSON
//   stdout -> una unica linea JSON (RunnerOutput)
//   exit code -> 0 completed, 124 wall_timeout, 125 tool_call_budget,
//                126 invalid_output (repair fallido), 1 fatal_error.

import { readFileSync } from "node:fs";
import { taskSpecSchema, runnerOutputSchema, type RunnerOutcome, type RunnerOutput } from "../types.js";
import { deriveFilesRead, type ToolExecutionStartLike } from "./derive-files-read.js";
import { buildModelFromDefinition } from "./build-model.js";

interface UsageAccumulator {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  costUsd: number | null;
  provider: string | null;
}

function emptyUsage(): UsageAccumulator {
  return { inputTokens: null, outputTokens: null, cacheReadTokens: null, costUsd: null, provider: null };
}

function readStdin(): string {
  return readFileSync(0, "utf-8");
}

function emitAndExit(outcome: RunnerOutcome, payload: Omit<RunnerOutput, "outcome">): never {
  const output: RunnerOutput = { outcome, ...payload };
  const validated = runnerOutputSchema.parse(output);
  process.stdout.write(`${JSON.stringify(validated)}\n`);
  const exitCode =
    outcome === "completed"
      ? 0
      : outcome === "wall_timeout"
        ? 124
        : outcome === "tool_call_budget"
          ? 125
          : outcome === "invalid_output"
            ? 126
            : 1;
  process.exit(exitCode);
}

export interface RunRoleTaskOptions {
  /** Prefijo de los logs a stderr (p.ej. "run-scout-task", "run-worker-task"). */
  roleLabel: string;
  /** Parsea/valida el texto final del modelo contra el schema de reporte del rol; null si no cumple. */
  parseOutput: (text: string) => unknown | null;
  /** Prompt de repair (unico turno) especifico del shape de reporte del rol. */
  buildRepairPrompt: () => string;
}

/**
 * Ejecuta el ciclo completo de un runner de rol: lee TaskSpec de stdin, corre
 * la sesion del pi SDK con pin de proveedor, aplica budget dual + un unico
 * turno de repair, y emite RunnerOutput + exit code. Nunca retorna
 * normalmente (siempre termina en process.exit via emitAndExit o el catch de
 * runRoleTask en el entrypoint).
 */
export async function runRoleTask(options: RunRoleTaskOptions): Promise<void> {
  const log = (message: string): void => {
    process.stderr.write(`[${options.roleLabel}] ${message}\n`);
  };

  const startedAt = Date.now();
  const stdinRaw = readStdin();

  let specParsed: unknown;
  try {
    specParsed = JSON.parse(stdinRaw);
  } catch (err) {
    emitAndExit("fatal_error", {
      modelOutput: null,
      filesRead: [],
      toolCalls: 0,
      turns: 0,
      durationMs: Date.now() - startedAt,
      usage: emptyUsage(),
      rawOutput: "",
      errorMessage: `stdin no es JSON valido: ${(err as Error).message}`,
    });
  }

  const specResult = taskSpecSchema.safeParse(specParsed);
  if (!specResult.success) {
    emitAndExit("fatal_error", {
      modelOutput: null,
      filesRead: [],
      toolCalls: 0,
      turns: 0,
      durationMs: Date.now() - startedAt,
      usage: emptyUsage(),
      rawOutput: "",
      errorMessage: `TaskSpec invalido: ${specResult.error.message}`,
    });
  }
  const spec = specResult.data;

  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    emitAndExit("fatal_error", {
      modelOutput: null,
      filesRead: [],
      toolCalls: 0,
      turns: 0,
      durationMs: Date.now() - startedAt,
      usage: emptyUsage(),
      rawOutput: "",
      errorMessage: "OPENROUTER_API_KEY no esta en el entorno del runner.",
    });
  }

  const { createAgentSession, ModelRuntime, SessionManager } = await import(
    "@earendil-works/pi-coding-agent"
  );

  const modelRuntime = await ModelRuntime.create();
  // Auth resolution en runtime; NUNCA persistido a auth.json ni logueado.
  await modelRuntime.setRuntimeApiKey(spec.model.provider, apiKey);

  // El catalogo built-in de pi manda; la `definition` del TaskSpec es el
  // fallback para ids que ese catalogo no conoce (p.ej. stealth/ox-alpha).
  const model =
    modelRuntime.getModel(spec.model.provider, spec.model.model) ??
    buildModelFromDefinition(spec.model);
  if (!model) {
    emitAndExit("fatal_error", {
      modelOutput: null,
      filesRead: [],
      toolCalls: 0,
      turns: 0,
      durationMs: Date.now() - startedAt,
      usage: emptyUsage(),
      rawOutput: "",
      errorMessage: `modelRuntime.getModel("${spec.model.provider}", "${spec.model.model}") devolvio undefined y el TaskSpec no trae "definition" (agrega el modelo a "modelDefinitions" en config/models.json).`,
    });
  }

  // Pin estricto de proveedor (p.ej. Stealth, sin fallback). Verificado en
  // docs/research/harness-spike.md (adendum): pi-ai/dist/api/openai-completions.js
  // lee compat.openRouterRouting y lo emite como el campo "provider" del
  // request a OpenRouter. El cast es necesario porque Model<Api> no
  // distribuye el condicional de "compat" sobre la union completa de Api
  // (a nivel de tipos queda "never"); en runtime los modelos de OpenRouter
  // usan la API "openai-completions", que si soporta este campo.
  (model as unknown as { compat?: Record<string, unknown> }).compat = {
    ...(model as unknown as { compat?: Record<string, unknown> }).compat,
    openRouterRouting: spec.model.providerRouting,
  };

  const { session } = await createAgentSession({
    cwd: spec.cwd,
    // El cast cubre la rama del fallback: buildModelFromDefinition arma el
    // mismo shape que getModel(), pero sin el tipo nominal Model<Api>.
    model: model as NonNullable<Parameters<typeof createAgentSession>[0]>["model"],
    modelRuntime,
    tools: spec.tools,
    sessionManager: SessionManager.inMemory(spec.cwd),
  });

  let toolCallCount = 0;
  let turnCount = 0;
  let toolBudgetExceeded = false;
  let timedOut = false;
  let usage = emptyUsage();
  const toolEvents: ToolExecutionStartLike[] = [];

  const unsubscribe = session.subscribe((event: { type: string; [key: string]: unknown }) => {
    if (event.type === "tool_execution_start") {
      toolCallCount += 1;
      toolEvents.push({ toolName: event.toolName as string, args: event.args });
      // Presupuesto dual: SIEMPRE activo junto con el wall-timeout, sin
      // importar cual se dispare primero.
      if (toolCallCount >= spec.budget.maxToolCalls && !toolBudgetExceeded) {
        toolBudgetExceeded = true;
        void session.abort();
      }
    }
    if (event.type === "turn_end") {
      turnCount += 1;
      const message = event.message as { role?: string; usage?: { input: number; output: number; cacheRead: number; cost: { total: number } }; provider?: string } | undefined;
      if (message?.role === "assistant" && message.usage) {
        usage = {
          inputTokens: (usage.inputTokens ?? 0) + message.usage.input,
          outputTokens: (usage.outputTokens ?? 0) + message.usage.output,
          cacheReadTokens: (usage.cacheReadTokens ?? 0) + message.usage.cacheRead,
          costUsd: (usage.costUsd ?? 0) + message.usage.cost.total,
          provider: message.provider ?? usage.provider,
        };
      }
    }
  });

  const wallTimer = setTimeout(() => {
    timedOut = true;
    void session.abort();
  }, spec.budget.maxWallTimeMs);

  const runPrompt = async (text: string): Promise<void> => {
    try {
      await session.prompt(text);
    } catch (err) {
      log(`prompt_error: ${String((err as Error)?.message ?? err)}`);
    }
  };

  await runPrompt(spec.prompt);

  let finalText = session.getLastAssistantText?.() ?? "";
  let modelOutput = timedOut || toolBudgetExceeded ? null : options.parseOutput(finalText);
  let repairAttempted = false;

  if (!timedOut && !toolBudgetExceeded && modelOutput === null) {
    repairAttempted = true;
    await runPrompt(options.buildRepairPrompt());
    finalText = session.getLastAssistantText?.() ?? finalText;
    modelOutput = timedOut || toolBudgetExceeded ? null : options.parseOutput(finalText);
  }

  clearTimeout(wallTimer);
  unsubscribe();

  const durationMs = Date.now() - startedAt;
  const filesRead = deriveFilesRead(toolEvents, spec.cwd);

  session.dispose();

  const commonPayload = {
    filesRead,
    toolCalls: toolCallCount,
    turns: turnCount,
    durationMs,
    usage,
    rawOutput: finalText,
  };

  if (timedOut) {
    emitAndExit("wall_timeout", { ...commonPayload, modelOutput: null, errorMessage: null });
  }
  if (toolBudgetExceeded) {
    emitAndExit("tool_call_budget", { ...commonPayload, modelOutput: null, errorMessage: null });
  }
  if (modelOutput === null) {
    emitAndExit("invalid_output", {
      ...commonPayload,
      modelOutput: null,
      errorMessage: repairAttempted
        ? "El modelo no emitio JSON valido tras el turno de repair."
        : "El modelo no emitio JSON valido.",
    });
  }
  emitAndExit("completed", { ...commonPayload, modelOutput, errorMessage: null });
}

/**
 * Punto de entrada estandar para los scripts run-<rol>-task.ts: corre
 * runRoleTask y, si lanza una excepcion no controlada (bug de infra, no un
 * fallo esperado del ciclo normal, que ya emite via emitAndExit), emite un
 * RunnerOutput fatal_error de todas formas para no dejar al padre
 * (PiSdkHarness) esperando stdout indefinidamente.
 */
export function runRoleTaskEntrypoint(options: RunRoleTaskOptions): void {
  runRoleTask(options).catch((err) => {
    process.stderr.write(`[${options.roleLabel}] error fatal: ${String((err as Error)?.stack ?? err)}\n`);
    const output: RunnerOutput = {
      outcome: "fatal_error",
      modelOutput: null,
      filesRead: [],
      toolCalls: 0,
      turns: 0,
      durationMs: 0,
      usage: emptyUsage(),
      rawOutput: "",
      errorMessage: String((err as Error)?.message ?? err),
    };
    process.stdout.write(`${JSON.stringify(output)}\n`);
    process.exit(1);
  });
}

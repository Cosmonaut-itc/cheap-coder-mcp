import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadModelsConfig, type ModelsConfig } from "../config.js";
import { scoutReportSchema, type TaskSpec, type WorkerHarness } from "../harness/types.js";
import { appendTelemetry as realAppendTelemetry, type TelemetryEvent } from "../telemetry/usage.js";
import {
  defaultGetRepoRoot,
  findInvalidPath,
  generateTaskId,
  MAX_LIST_ITEMS,
  MAX_SUMMARY_CHARS,
  truncateList,
  truncateString,
} from "./shared.js";

/** Allowlist de tools del pi SDK para el rol scout: solo lectura, sin bash/write/edit. */
export const SCOUT_TOOL_ALLOWLIST = ["read", "grep", "find", "ls"] as const;

// Re-exportados desde ./shared.js para no romper imports existentes
// (p.ej. tests/explore.test.ts) tras extraer los helpers compartidos con
// cheap_coder_implement (src/tools/implement.ts).
export { generateTaskId, MAX_LIST_ITEMS, MAX_SUMMARY_CHARS, truncateList, truncateString };

interface BuildScoutPromptInput {
  task: string;
  paths: readonly string[];
  constraints: readonly string[];
}

/**
 * Construye el prompt del scout a partir de task/paths/constraints. Instruye
 * explicitamente exploracion de solo lectura y una salida final compuesta
 * UNICAMENTE por un bloque JSON con el shape de ScoutReport (ver
 * src/harness/types.ts, scoutReportSchema).
 */
export function buildScoutPrompt(input: BuildScoutPromptInput): string {
  const pathsBlock =
    input.paths.length > 0
      ? input.paths.map((p) => `- ${p}`).join("\n")
      : "- (repositorio completo, sin rutas especificas indicadas)";
  const constraintsBlock =
    input.constraints.length > 0
      ? input.constraints.map((c) => `- ${c}`).join("\n")
      : "- (ninguna restriccion adicional)";

  return [
    "Eres un scout de exploracion de codigo en modo SOLO LECTURA (read-only).",
    "No modificas archivos, no ejecutas comandos que escriban en disco, no tienes acceso a bash ni a herramientas de escritura.",
    "",
    "Tarea:",
    input.task,
    "",
    "Rutas de interes:",
    pathsBlock,
    "",
    "Restricciones:",
    constraintsBlock,
    "",
    "Instrucciones:",
    "- Usa las herramientas read, grep, find y ls para explorar el repositorio.",
    "- Cuando termines, responde EXCLUSIVAMENTE con un unico bloque JSON (sin texto antes ni despues, sin fences de markdown) con este shape exacto:",
    "{",
    '  "summary": string,',
    '  "importantSymbols": string[],',
    '  "findings": string[],',
    '  "recommendedNextSteps": string[],',
    '  "escalation": null | { "reason": string, "detail": string }',
    "}",
    '- Usa "escalation" solo si la tarea no se puede completar de forma segura dentro de tu alcance de solo lectura (ambiguedad critica, riesgo de seguridad, credenciales requeridas, etc.); en ese caso describe el motivo en "detail" y deja el resto de los campos con la mejor informacion parcial que tengas.',
    "- No incluyas ningun texto fuera de ese bloque JSON en tu respuesta final.",
  ].join("\n");
}

export interface ExploreToolDeps {
  /** WorkerHarness concreto (en produccion, PiSdkHarness; en tests, un fake). */
  harness: WorkerHarness;
  /** Resuelve la raiz del repo git a partir de repoPath; lanza si no es un repo. */
  getRepoRoot?: (repoPath: string) => string;
  /** Config de roles/modelos. Default: loadModelsConfig() (config/models.json). */
  loadConfig?: () => ModelsConfig;
  generateTaskId?: () => string;
  appendTelemetry?: (event: TelemetryEvent) => void;
}

/**
 * Ambos subcampos son opcionales de forma independiente (resolucion
 * SEN-751): un override parcial (p.ej. solo maxToolCalls) conserva el
 * default del rol para el subcampo omitido.
 */
const budgetShape = {
  maxToolCalls: z.number().int().positive().optional(),
  maxWallTimeMs: z.number().int().positive().optional(),
};

const exploreInputShape = {
  task: z.string().min(1, "task es requerido"),
  /** Absoluto; el server resuelve la raiz git con cwd=repoPath. */
  repoPath: z.string().min(1, "repoPath es requerido"),
  paths: z.array(z.string()).optional(),
  constraints: z.array(z.string()).default([]),
  budget: z.object(budgetShape).optional(),
};

const escalationReasonEnum = z.enum(["wall_timeout", "tool_call_budget", "worker_declared"]);

const exploreOutputShape = {
  taskId: z.string(),
  status: z.enum(["completed", "escalated"]),
  /** Ausente (no null) cuando status === "completed". */
  escalation: z
    .object({
      reason: escalationReasonEnum,
      detail: z.string(),
    })
    .optional(),
  report: z.object({
    summary: z.string(),
    filesRead: z.array(z.string()),
    importantSymbols: z.array(z.string()),
    findings: z.array(z.string()),
    recommendedNextSteps: z.array(z.string()),
  }),
  worktree: z.null(),
  telemetry: z.object({
    inputTokens: z.number().nullable(),
    outputTokens: z.number().nullable(),
    cacheReadTokens: z.number().nullable(),
    costUsd: z.number().nullable(),
    durationMs: z.number(),
    toolCalls: z.number(),
    turns: z.number(),
    provider: z.string().nullable(),
  }),
};

/** Registra la tool cheap_coder_explore sobre `server`, usando `deps.harness` como WorkerHarness. */
export function registerExploreTool(server: McpServer, deps: ExploreToolDeps): void {
  const getRepoRoot = deps.getRepoRoot ?? defaultGetRepoRoot;
  const loadConfig = deps.loadConfig ?? loadModelsConfig;
  const genTaskId = deps.generateTaskId ?? generateTaskId;
  const appendTelemetry = deps.appendTelemetry ?? realAppendTelemetry;

  server.registerTool(
    "cheap_coder_explore",
    {
      title: "Cheap Coder Explore",
      description:
        "Delega una exploracion de solo lectura del repositorio a un worker barato (scout). " +
        "No modifica archivos. Devuelve un resumen, simbolos importantes, hallazgos y proximos " +
        "pasos recomendados, o una escalada si la tarea no puede completarse de forma segura " +
        "dentro de su alcance.",
      inputSchema: exploreInputShape,
      outputSchema: exploreOutputShape,
    },
    async (input) => {
      const taskId = genTaskId();

      const writeTelemetry = (event: Omit<TelemetryEvent, "timestamp" | "tool" | "taskId">) => {
        try {
          appendTelemetry({
            timestamp: new Date().toISOString(),
            tool: "cheap_coder_explore",
            taskId,
            ...event,
          });
        } catch (telemetryErr) {
          process.stderr.write(
            `[cheap-coder-mcp] fallo al escribir telemetria para cheap_coder_explore (taskId=${taskId}): ${(telemetryErr as Error).message}\n`,
          );
        }
      };

      if (!path.isAbsolute(input.repoPath)) {
        writeTelemetry({ role: "scout", accepted: false });
        return {
          content: [
            {
              type: "text" as const,
              text: `Error de validacion de input: repoPath ("${input.repoPath}") debe ser una ruta absoluta.`,
            },
          ],
          isError: true,
        };
      }

      const paths = input.paths ?? [];

      const invalidPath = findInvalidPath(paths);
      if (invalidPath !== null) {
        writeTelemetry({ role: "scout", accepted: false });
        return {
          content: [
            {
              type: "text" as const,
              text: `Error de validacion de input: la ruta "${invalidPath}" no es relativa y segura (debe ser relativa al repo, sin "..").`,
            },
          ],
          isError: true,
        };
      }

      let repoRoot: string;
      try {
        repoRoot = getRepoRoot(input.repoPath);
      } catch (err) {
        writeTelemetry({ role: "scout", accepted: false });
        return {
          content: [
            {
              type: "text" as const,
              text: `Error de infraestructura: ${(err as Error).message}`,
            },
          ],
          isError: true,
        };
      }

      const config = loadConfig();
      const roleConfig = config.roles.scout;
      const budget = {
        maxToolCalls: input.budget?.maxToolCalls ?? roleConfig.budget.maxToolCalls,
        maxWallTimeMs: input.budget?.maxWallTimeMs ?? roleConfig.budget.maxWallTimeMs,
      };
      const prompt = buildScoutPrompt({
        task: input.task,
        paths,
        constraints: input.constraints,
      });

      const spec: TaskSpec = {
        taskId,
        role: "scout",
        task: input.task,
        paths,
        constraints: input.constraints,
        cwd: repoRoot,
        tools: [...SCOUT_TOOL_ALLOWLIST],
        budget,
        model: {
          provider: roleConfig.provider,
          model: roleConfig.model,
          temperature: roleConfig.temperature,
          providerRouting: roleConfig.providerRouting,
          definition: roleConfig.definition,
        },
        prompt,
      };

      const result = await deps.harness.runTask(spec);

      writeTelemetry({
        role: "scout",
        model: roleConfig.model,
        provider: result.usage.provider,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        cacheReadTokens: result.usage.cacheReadTokens,
        costUsd: result.usage.costUsd,
        durationMs: result.durationMs,
        toolCalls: result.toolCalls,
        turns: result.turns,
        accepted: result.status === "error" ? false : null,
      });

      if (result.status === "error") {
        const errorText = [
          `Error del worker en cheap_coder_explore: ${result.errorMessage ?? "error desconocido"}`,
          "",
          "Salida cruda (truncada):",
          truncateString(result.rawOutput, MAX_SUMMARY_CHARS),
        ].join("\n");
        return {
          content: [{ type: "text" as const, text: errorText }],
          isError: true,
        };
      }

      const parsedModelOutput = scoutReportSchema.safeParse(result.modelOutput);
      const report = parsedModelOutput.success
        ? {
            summary: truncateString(parsedModelOutput.data.summary, MAX_SUMMARY_CHARS),
            filesRead: truncateList(result.filesRead, MAX_LIST_ITEMS),
            importantSymbols: truncateList(parsedModelOutput.data.importantSymbols, MAX_LIST_ITEMS),
            findings: truncateList(parsedModelOutput.data.findings, MAX_LIST_ITEMS),
            recommendedNextSteps: truncateList(
              parsedModelOutput.data.recommendedNextSteps,
              MAX_LIST_ITEMS,
            ),
          }
        : {
            summary: `Tarea interrumpida (${result.escalationReason ?? "desconocido"}) antes de emitir un reporte final.`,
            filesRead: truncateList(result.filesRead, MAX_LIST_ITEMS),
            importantSymbols: [],
            findings: [],
            recommendedNextSteps: [],
          };

      // detail es siempre un string requerido (nunca null): para
      // wall_timeout/tool_call_budget lo sintetiza el server; para
      // worker_declared solo se llega aqui si el modelo emitio un JSON
      // valido con un bloque escalation (que exige detail no vacio), pero
      // se mantiene un fallback defensivo por si acaso.
      function buildEscalationDetail(): string {
        if (result.escalationReason === "wall_timeout") {
          return `Se alcanzo el limite de tiempo de pared (${budget.maxWallTimeMs}ms).`;
        }
        if (result.escalationReason === "tool_call_budget") {
          return `Se alcanzo el limite de tool-calls (${budget.maxToolCalls}).`;
        }
        if (parsedModelOutput.success && parsedModelOutput.data.escalation) {
          return parsedModelOutput.data.escalation.detail;
        }
        return "El worker declaro una escalada sin detalle asociado.";
      }

      const envelope = {
        taskId,
        status: result.status,
        ...(result.status === "escalated"
          ? { escalation: { reason: result.escalationReason!, detail: buildEscalationDetail() } }
          : {}),
        report,
        worktree: null,
        telemetry: {
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          cacheReadTokens: result.usage.cacheReadTokens,
          costUsd: result.usage.costUsd,
          durationMs: result.durationMs,
          toolCalls: result.toolCalls,
          turns: result.turns,
          provider: result.usage.provider,
        },
      };

      return {
        content: [{ type: "text" as const, text: JSON.stringify(envelope, null, 2) }],
        structuredContent: envelope,
      };
    },
  );
}

import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { loadModelsConfig, type ModelsConfig } from "../config.js";
import { workerReportSchema, type TaskSpec, type WorkerHarness } from "../harness/types.js";
import { appendTelemetry as realAppendTelemetry, type TelemetryEvent } from "../telemetry/usage.js";
import {
  cleanupWorktreeOnError as realCleanupWorktreeOnError,
  createWorktree as realCreateWorktree,
  deriveWorktreeDiff as realDeriveWorktreeDiff,
  type CleanupResult,
  type WorktreeDiff,
  type WorktreeHandle,
} from "../worktree/manager.js";
import {
  defaultGetRepoRoot,
  findInvalidPath,
  generateTaskId,
  MAX_LIST_ITEMS,
  MAX_SUMMARY_CHARS,
  truncateList,
  truncateString,
} from "./shared.js";

/**
 * Allowlist de tools del pi SDK para el rol tester: identica a la del worker
 * (lectura + escritura + bash), a diferencia del scout (solo lectura). El
 * tester necesita escribir para agregar/arreglar tests y fixtures, y correr
 * comandos de test via bash. Sellado por el encargo.
 */
export const TESTER_TOOL_ALLOWLIST = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;

interface BuildTesterPromptInput {
  task: string;
  paths: readonly string[];
  constraints: readonly string[];
}

/**
 * Construye el prompt del tester. Igual que el worker, esta aislado en un
 * git worktree propio (nunca en el working tree del usuario -- ver
 * src/worktree/manager.ts), pero su objetivo es distinto: agregar/arreglar
 * tests, reproducir bugs, correr suites acotadas y devolver una hipotesis de
 * causa cuando reproduce un fallo (la hipotesis va dentro de "summary", no
 * hay un campo propio en el schema -- comparte shape con el worker por
 * resolucion SEN-751). Instruye explicitamente: NO cambiar comportamiento de
 * produccion salvo que la tarea lo pida expresamente (arreglar tests puede
 * requerir tocar fixtures/mocks, eso si esta permitido); los logs largos de
 * tests se analizan localmente, nunca se pegan completos en la respuesta
 * final; correr los tests relevantes y reportar tests:{command,passed}; NO
 * hacer commits; misma politica de shell que el worker (comandos peligrosos
 * -> escalation, no ejecucion); emitir EXCLUSIVAMENTE el JSON de
 * workerReportSchema.
 */
export function buildTesterPrompt(input: BuildTesterPromptInput): string {
  const pathsBlock =
    input.paths.length > 0
      ? input.paths.map((p) => `- ${p}`).join("\n")
      : "- (repositorio completo, sin rutas especificas indicadas)";
  const constraintsBlock =
    input.constraints.length > 0
      ? input.constraints.map((c) => `- ${c}`).join("\n")
      : "- (ninguna restriccion adicional)";

  return [
    "Eres un tester de codigo. Tu directorio de trabajo (cwd) es un git worktree aislado, dedicado exclusivamente a esta tarea.",
    "Trabaja UNICAMENTE dentro de tu cwd. No accedas ni modifiques nada fuera de el.",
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
    "- Tu trabajo es agregar o arreglar tests, reproducir bugs reportados, y correr suites de tests acotadas usando las herramientas read, bash, edit, write, grep, find y ls.",
    '- Si reproduces un fallo, incluye en "summary" una hipotesis de causa (por que crees que ocurre), ademas del resumen de lo que hiciste. No hay un campo separado para esto: la hipotesis va dentro del texto de "summary".',
    "- NO cambies comportamiento de codigo de produccion salvo que la tarea lo pida EXPRESAMENTE. Arreglar un test puede requerir tocar fixtures o mocks -- eso esta permitido. Si concluis que la unica forma de continuar es cambiar codigo de produccion sin autorizacion explicita de la tarea, NO lo hagas: declara una escalada (worker_declared) explicando por que.",
    "- Los logs de tests pueden ser muy largos: analizalos vos mismo localmente y NUNCA pegues el log entero en tu respuesta final. Devuelve solo el resumen relevante: fallos concretos, la causa probable, y las lineas clave que la sustentan.",
    "- Corre los tests relevantes y reporta el comando exacto usado y si pasaron en el campo \"tests\".",
    "- NO hagas commits ni ejecutes `git commit` (ni ninguna otra operacion de control de versiones): deja los cambios sin commitear en el worktree, el servidor los detecta automaticamente via git.",
    "- Politica de shell: esta PROHIBIDO ejecutar `git push`, `rm -rf` fuera del worktree, `git reset --hard`, publicar paquetes, hacer deploys, o usar `terraform`, `kubectl`, `aws`, `gcloud`, correr migraciones de base de datos, o tocar credenciales/secrets. Si la tarea requeriria alguno de estos, NO lo ejecutes: declara una escalada explicando por que.",
    "- Cuando termines (o si decides escalar), responde EXCLUSIVAMENTE con un unico bloque JSON (sin texto antes ni despues, sin fences de markdown) con este shape exacto:",
    "{",
    '  "summary": string,',
    '  "tests": null | { "command": string, "passed": boolean },',
    '  "warnings": string[],',
    '  "escalation": null | { "reason": string, "detail": string }',
    "}",
    '- Usa "escalation" si la tarea no se puede completar de forma segura, requiere una operacion prohibida por la politica de shell, o requeriria cambiar codigo de produccion sin autorizacion; en ese caso describe el motivo en "detail" y deja el resto de los campos con la mejor informacion parcial que tengas.',
    "- No incluyas ningun texto fuera de ese bloque JSON en tu respuesta final.",
  ].join("\n");
}

export interface TestToolDeps {
  /** WorkerHarness concreto (en produccion, PiSdkHarness; en tests, un fake). */
  harness: WorkerHarness;
  /** Resuelve la raiz del repo git a partir de repoPath; lanza si no es un repo. */
  getRepoRoot?: (repoPath: string) => string;
  /** Config de roles/modelos. Default: loadModelsConfig() (config/models.json). */
  loadConfig?: () => ModelsConfig;
  generateTaskId?: () => string;
  appendTelemetry?: (event: TelemetryEvent) => void;
  /** Inyectables para tests; default los reales de src/worktree/manager.ts. */
  createWorktree?: (repoRoot: string, taskId: string) => WorktreeHandle;
  deriveWorktreeDiff?: (worktreePath: string, baseSha: string) => WorktreeDiff;
  cleanupWorktreeOnError?: (repoRoot: string, handle: WorktreeHandle) => CleanupResult;
}

const budgetShape = {
  maxToolCalls: z.number().int().positive().optional(),
  maxWallTimeMs: z.number().int().positive().optional(),
};

const testInputShape = {
  task: z.string().min(1, "task es requerido"),
  /** Absoluto; el server resuelve la raiz git con cwd=repoPath. */
  repoPath: z.string().min(1, "repoPath es requerido"),
  paths: z.array(z.string()).optional(),
  constraints: z.array(z.string()).default([]),
  budget: z.object(budgetShape).optional(),
};

const escalationReasonEnum = z.enum(["wall_timeout", "tool_call_budget", "worker_declared"]);

const testOutputShape = {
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
    /** Derivado de git en el worktree, NUNCA reportado por el modelo. */
    changedFiles: z.array(z.string()),
    tests: z
      .object({
        command: z.string(),
        passed: z.boolean(),
      })
      .nullable(),
    warnings: z.array(z.string()),
    /** Constante: todo output de cheap_coder_test requiere revision premium antes de aplicarse. */
    needsPremiumReview: z.literal(true),
  }),
  /** A diferencia de explore, nunca null: siempre hay un worktree asociado. */
  worktree: z.object({
    path: z.string(),
    branch: z.string(),
    diffSummary: z.string(),
  }),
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

/** Registra la tool cheap_coder_test sobre `server`, usando `deps.harness` como WorkerHarness. */
export function registerTestTool(server: McpServer, deps: TestToolDeps): void {
  const getRepoRoot = deps.getRepoRoot ?? defaultGetRepoRoot;
  const loadConfig = deps.loadConfig ?? loadModelsConfig;
  const genTaskId = deps.generateTaskId ?? generateTaskId;
  const appendTelemetry = deps.appendTelemetry ?? realAppendTelemetry;
  const createWorktree = deps.createWorktree ?? realCreateWorktree;
  const deriveWorktreeDiff = deps.deriveWorktreeDiff ?? realDeriveWorktreeDiff;
  const cleanupWorktreeOnError = deps.cleanupWorktreeOnError ?? realCleanupWorktreeOnError;

  server.registerTool(
    "cheap_coder_test",
    {
      title: "Cheap Coder Test",
      description:
        "Delega una tarea de testing a un tester barato, aislado en un git worktree propio " +
        "(nunca toca el working tree del usuario). El tester agrega/arregla tests, reproduce bugs " +
        "y corre suites acotadas; si reproduce un fallo, la hipotesis de causa va dentro del " +
        "resumen. No cambia comportamiento de produccion salvo que la tarea lo autorice " +
        "expresamente. Devuelve un resumen, los archivos modificados (derivados de git), " +
        "resultado de tests si corrieron, y warnings, o una escalada si la tarea no puede " +
        "completarse de forma segura. El worktree se conserva para que el orquestador decida " +
        "aplicar/corregir/descartar los cambios (needsPremiumReview: true).",
      inputSchema: testInputShape,
      outputSchema: testOutputShape,
    },
    async (input) => {
      const taskId = genTaskId();

      const writeTelemetry = (event: Omit<TelemetryEvent, "timestamp" | "tool" | "taskId">) => {
        try {
          appendTelemetry({
            timestamp: new Date().toISOString(),
            tool: "cheap_coder_test",
            taskId,
            ...event,
          });
        } catch (telemetryErr) {
          process.stderr.write(
            `[cheap-coder-mcp] fallo al escribir telemetria para cheap_coder_test (taskId=${taskId}): ${(telemetryErr as Error).message}\n`,
          );
        }
      };

      if (!path.isAbsolute(input.repoPath)) {
        writeTelemetry({ role: "tester", accepted: false });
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
        writeTelemetry({ role: "tester", accepted: false });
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
        writeTelemetry({ role: "tester", accepted: false });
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

      let handle: WorktreeHandle;
      try {
        handle = createWorktree(repoRoot, taskId);
      } catch (err) {
        writeTelemetry({ role: "tester", accepted: false });
        return {
          content: [
            {
              type: "text" as const,
              text: `Error de infraestructura al crear el worktree: ${(err as Error).message}`,
            },
          ],
          isError: true,
        };
      }

      const config = loadConfig();
      const roleConfig = config.roles.tester;
      const budget = {
        maxToolCalls: input.budget?.maxToolCalls ?? roleConfig.budget.maxToolCalls,
        maxWallTimeMs: input.budget?.maxWallTimeMs ?? roleConfig.budget.maxWallTimeMs,
      };
      const prompt = buildTesterPrompt({
        task: input.task,
        paths,
        constraints: input.constraints,
      });

      const spec: TaskSpec = {
        taskId,
        role: "tester",
        task: input.task,
        paths,
        constraints: input.constraints,
        // cwd = el worktree, NUNCA repoRoot: el tester jamas corre en el
        // working tree del usuario.
        cwd: handle.path,
        tools: [...TESTER_TOOL_ALLOWLIST],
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
        role: "tester",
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
        // Decision SEN-750 sec.5 (misma politica que el worker): en error,
        // se limpia el worktree SOLO si esta limpio (sin cambios sin
        // commitear ni commits propios); si tiene cualquier cambio, se
        // conserva y se menciona la ruta en el texto de error para
        // inspeccion manual.
        let cleanup: CleanupResult;
        try {
          cleanup = cleanupWorktreeOnError(repoRoot, handle);
        } catch (cleanupErr) {
          process.stderr.write(
            `[cheap-coder-mcp] fallo al limpiar el worktree tras error en cheap_coder_test (taskId=${taskId}): ${(cleanupErr as Error).message}\n`,
          );
          cleanup = {
            removed: false,
            reason: `No se pudo verificar/limpiar el worktree en ${handle.path}: ${(cleanupErr as Error).message}`,
          };
        }

        const errorTextParts = [
          `Error del tester en cheap_coder_test: ${result.errorMessage ?? "error desconocido"}`,
        ];
        if (!cleanup.removed) {
          errorTextParts.push("", cleanup.reason ?? `El worktree en ${handle.path} se conservo.`);
        }
        errorTextParts.push("", "Salida cruda (truncada):", truncateString(result.rawOutput, MAX_SUMMARY_CHARS));

        return {
          content: [{ type: "text" as const, text: errorTextParts.join("\n") }],
          isError: true,
        };
      }

      // completed o escalated: el worktree SIEMPRE se conserva (nunca se
      // borra aqui) para que el orquestador decida aplicar/corregir/descartar.
      const diff = deriveWorktreeDiff(handle.path, handle.baseSha);

      const parsedModelOutput = workerReportSchema.safeParse(result.modelOutput);

      const serverWarnings: string[] = [];
      if (diff.workerCommitted) {
        serverWarnings.push(
          "El tester hizo uno o mas commits por su cuenta dentro del worktree, a pesar de la instruccion de no commitear.",
        );
      }

      const report = parsedModelOutput.success
        ? {
            summary: truncateString(parsedModelOutput.data.summary, MAX_SUMMARY_CHARS),
            changedFiles: truncateList(diff.changedFiles, MAX_LIST_ITEMS),
            tests: parsedModelOutput.data.tests,
            warnings: truncateList([...serverWarnings, ...parsedModelOutput.data.warnings], MAX_LIST_ITEMS),
            needsPremiumReview: true as const,
          }
        : {
            summary: `Tarea interrumpida (${result.escalationReason ?? "desconocido"}) antes de emitir un reporte final.`,
            changedFiles: truncateList(diff.changedFiles, MAX_LIST_ITEMS),
            tests: null,
            warnings: truncateList(serverWarnings, MAX_LIST_ITEMS),
            needsPremiumReview: true as const,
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
        return "El tester declaro una escalada sin detalle asociado.";
      }

      const envelope = {
        taskId,
        status: result.status,
        ...(result.status === "escalated"
          ? { escalation: { reason: result.escalationReason!, detail: buildEscalationDetail() } }
          : {}),
        report,
        worktree: {
          path: handle.path,
          branch: handle.branch,
          diffSummary: diff.diffSummary,
        },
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

import { z } from "zod";

/**
 * Roles soportados por el harness. V1 solo usa "scout" (cheap_coder_explore),
 * pero TaskSpec/TaskResult se definen ya para los tres roles del glosario
 * (CONTEXT.md) para no tener que romper el seam cuando se agreguen
 * cheap_coder_implement / cheap_coder_test.
 */
export const workerRoleSchema = z.enum(["scout", "worker", "tester"]);
export type WorkerRole = z.infer<typeof workerRoleSchema>;

/**
 * Enrutamiento de proveedor para OpenRouter. Mismo shape que
 * config/models.json (src/config.ts) pero duplicado aqui para que
 * src/harness/ no dependa de src/config.ts (el harness es un seam
 * independiente; quien arma el TaskSpec decide de donde saca estos valores).
 */
const providerRoutingSchema = z.object({
  order: z.array(z.string()).min(1),
  allow_fallbacks: z.boolean(),
});

const budgetSchema = z.object({
  maxToolCalls: z.number().int().positive(),
  maxWallTimeMs: z.number().int().positive(),
});

/**
 * Definicion de un modelo ausente del catalogo built-in de pi. Mismo shape
 * que `modelDefinitions` en config/models.json (src/config.ts), duplicado
 * aqui por la misma razon que providerRoutingSchema. El runner solo la usa
 * si `ModelRuntime.getModel()` devuelve undefined.
 */
const modelDefinitionSchema = z.object({
  name: z.string().min(1),
  api: z.string().min(1),
  baseUrl: z.string().min(1),
  reasoning: z.boolean(),
  input: z.array(z.string()).min(1),
  cost: z.object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    cacheRead: z.number().nonnegative(),
    cacheWrite: z.number().nonnegative(),
  }),
  contextWindow: z.number().int().positive(),
  maxTokens: z.number().int().positive(),
  compat: z.record(z.unknown()).optional(),
});
export type ModelDefinition = z.infer<typeof modelDefinitionSchema>;

const modelSpecSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  temperature: z.number().min(0).max(2),
  providerRouting: providerRoutingSchema,
  definition: modelDefinitionSchema.optional(),
});
export type ModelSpec = z.infer<typeof modelSpecSchema>;

/**
 * TaskSpec: descripcion autocontenida de una tarea delegada a un worker
 * (ver CONTEXT.md). Viaja completa al runner via stdin; el runner no
 * necesita leer config ni entorno salvo la API key.
 */
export const taskSpecSchema = z.object({
  taskId: z.string().min(1),
  role: workerRoleSchema,
  task: z.string().min(1),
  paths: z.array(z.string()),
  constraints: z.array(z.string()),
  /** Raiz absoluta del repo objetivo; el runner corre con este cwd. */
  cwd: z.string().min(1),
  /** Allowlist de tools del pi SDK habilitadas para esta tarea. */
  tools: z.array(z.string()),
  budget: budgetSchema,
  model: modelSpecSchema,
  /** Prompt final ya construido (task + paths + constraints + instrucciones de formato). */
  prompt: z.string().min(1),
});
export type TaskSpec = z.infer<typeof taskSpecSchema>;

/**
 * Motivo de escalada. "wall_timeout" y "tool_call_budget" los detecta el
 * harness (exit 124/125 del runner); "worker_declared" lo declara el propio
 * modelo dentro de su JSON final.
 */
export const escalationReasonSchema = z.enum([
  "wall_timeout",
  "tool_call_budget",
  "worker_declared",
]);
export type EscalationReason = z.infer<typeof escalationReasonSchema>;

/**
 * Uso/costo reportado por el pi SDK (eventos turn_end, acumulados por
 * turno). Todos los campos son nullable: jamas se inventa un 0 cuando el
 * proveedor no reporta el dato.
 */
export const taskUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  cacheReadTokens: z.number().int().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  provider: z.string().nullable(),
});
export type TaskUsage = z.infer<typeof taskUsageSchema>;

/**
 * TaskResult: contrato interno que devuelve todo WorkerHarness.runTask().
 * "status" es el UNICO contrato publico hacia las tools MCP; el exit code
 * crudo del subproceso runner nunca se expone mas alla del adapter que lo
 * traduce a este shape.
 */
export const taskResultSchema = z.object({
  status: z.enum(["completed", "escalated", "error"]),
  escalationReason: escalationReasonSchema.nullable(),
  /** JSON final del modelo ya parseado y validado (null si status === "error"). */
  modelOutput: z.unknown().nullable(),
  /** Derivado de eventos tool_execution_start (tool "read"), no reportado por el modelo. */
  filesRead: z.array(z.string()),
  toolCalls: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  usage: taskUsageSchema,
  /** Texto crudo final del asistente; usado para truncar en respuestas de error. */
  rawOutput: z.string(),
  /** Solo se puebla cuando status === "error" (fallo de infraestructura o del worker). */
  errorMessage: z.string().nullable(),
});
export type TaskResult = z.infer<typeof taskResultSchema>;

/**
 * Reporte de un scout (cheap_coder_explore). V1 es el unico rol implementado,
 * por eso este schema vive junto a TaskResult en vez de en src/tools/explore.ts:
 * tanto el runner (para validar/repair) como la tool (para truncar/mapear al
 * Envelope) lo necesitan. Cuando se agreguen worker/tester, sus reportes
 * deberian moverse a schemas propios.
 */
export const scoutReportSchema = z.object({
  summary: z.string().min(1),
  /**
   * default([]) en estos tres campos y default(null) en escalation: una
   * omision del modelo NO debe disparar el turno de repair (resolucion
   * SEN-751) -- el prompt sigue pidiendo todos los campos, pero el schema
   * los tolera ausentes.
   */
  importantSymbols: z.array(z.string()).default([]),
  findings: z.array(z.string()).default([]),
  recommendedNextSteps: z.array(z.string()).default([]),
  /** Bloque opcional que el propio modelo usa para declarar una escalada (worker_declared). */
  escalation: z
    .object({
      reason: z.string().min(1),
      detail: z.string().min(1),
    })
    .nullable()
    .default(null),
});
export type ScoutReport = z.infer<typeof scoutReportSchema>;

/**
 * Reporte de un worker (cheap_coder_implement). Analogo a scoutReportSchema:
 * defaults tolerantes en tests/warnings/escalation -- una omision del modelo
 * NO debe disparar el turno de repair (misma resolucion SEN-751 aplicada al
 * rol scout). `tests: null` significa "no se corrieron tests" (el detalle
 * va en `warnings`), nunca se infiere passed:false por ausencia.
 */
export const workerReportSchema = z.object({
  summary: z.string().min(1),
  tests: z
    .object({
      command: z.string(),
      passed: z.boolean(),
    })
    .nullable()
    .default(null),
  warnings: z.array(z.string()).default([]),
  escalation: z
    .object({
      reason: z.string().min(1),
      detail: z.string().min(1),
    })
    .nullable()
    .default(null),
});
export type WorkerReport = z.infer<typeof workerReportSchema>;

/**
 * Contrato interno tri-state del subproceso runner (ver
 * .claude/worktrees/agent-a4eaf91a542170760/spike/sdk/run-sdk-task.mjs y
 * docs/research/harness-spike.md): el runner siempre imprime exactamente una
 * linea JSON con este shape en stdout antes de salir, y el exit code
 * (0/124/125/126/1) es la fuente de verdad que PiSdkHarness usa para decidir
 * el "outcome"; el payload JSON aporta los datos derivados (tokens, files,
 * etc.) incluso en las ramas de corte o error.
 */
export const runnerOutcomeSchema = z.enum([
  "completed",
  "wall_timeout",
  "tool_call_budget",
  "invalid_output",
  "fatal_error",
]);
export type RunnerOutcome = z.infer<typeof runnerOutcomeSchema>;

export const runnerOutputSchema = z.object({
  outcome: runnerOutcomeSchema,
  modelOutput: z.unknown().nullable(),
  filesRead: z.array(z.string()),
  toolCalls: z.number().int().nonnegative(),
  turns: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  usage: taskUsageSchema,
  rawOutput: z.string(),
  errorMessage: z.string().nullable(),
});
export type RunnerOutput = z.infer<typeof runnerOutputSchema>;

/**
 * WorkerHarness: el seam unico tras el que vive todo harness concreto.
 * En V1 solo hay un adapter (PiSdkHarness), pero las tools MCP dependen
 * siempre de esta interfaz, nunca de la implementacion concreta.
 */
export interface WorkerHarness {
  runTask(spec: TaskSpec): Promise<TaskResult>;
}

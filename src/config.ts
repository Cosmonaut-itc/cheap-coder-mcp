import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Enrutamiento de proveedor para OpenRouter (p.ej. pin estricto a un provider
 * concreto sin fallback a otros).
 */
const providerRoutingSchema = z.object({
  order: z.array(z.string()).min(1),
  allow_fallbacks: z.boolean(),
});

/** Presupuesto de ejecucion para un rol (tool-calls y tiempo de pared). */
const budgetSchema = z.object({
  maxToolCalls: z.number().int().positive(),
  maxWallTimeMs: z.number().int().positive(),
});

/**
 * Definicion de un modelo que el catalogo built-in de pi NO conoce (p.ej.
 * `stealth/ox-alpha`: `ModelRuntime.getModel()` devuelve undefined para el).
 * Los campos son los del objeto Model del pi SDK; el runner la usa como
 * fallback para construir el Model a mano. `openRouterRouting` NO va aqui:
 * el pin de proveedor viene siempre de `providerRouting` del rol y lo estampa
 * el runner (src/harness/runner/run-role-task-core.ts).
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

/** Configuracion de modelo para un rol (scout, worker, tester, ...). */
const roleConfigSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  temperature: z.number().min(0).max(2),
  providerRouting: providerRoutingSchema,
  budget: budgetSchema,
  /**
   * Lo adjunta el loader desde `modelDefinitions` cuando el catalogo del
   * archivo define este `model`; ausente para modelos que pi ya conoce.
   */
  definition: modelDefinitionSchema.optional(),
});

/** Shape completo de config/models.json. */
export const modelsConfigSchema = z.object({
  /** Catalogo por id de modelo; opcional (solo hace falta para ids que pi desconoce). */
  modelDefinitions: z.record(modelDefinitionSchema).optional(),
  roles: z.object({
    scout: roleConfigSchema,
    worker: roleConfigSchema,
    tester: roleConfigSchema,
  }),
});

export type ModelDefinition = z.infer<typeof modelDefinitionSchema>;
export type RoleConfig = z.infer<typeof roleConfigSchema>;
export type ModelsConfig = z.infer<typeof modelsConfigSchema>;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Ruta por defecto de config/models.json relativa a la raiz del proyecto. */
export const DEFAULT_MODELS_CONFIG_PATH = path.join(
  __dirname,
  "..",
  "config",
  "models.json",
);

/**
 * Carga y valida config/models.json (o la ruta indicada) contra
 * modelsConfigSchema, y adjunta a cada rol la `definition` del catalogo
 * `modelDefinitions` cuyo id coincide con su `model` (si existe). Lanza un
 * error legible si el archivo no existe, no es JSON valido, o no cumple el
 * shape esperado.
 */
export function loadModelsConfig(
  filePath: string = DEFAULT_MODELS_CONFIG_PATH,
): ModelsConfig {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf-8");
  } catch (err) {
    throw new Error(
      `No se pudo leer la configuracion de modelos en ${filePath}: ${(err as Error).message}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `La configuracion de modelos en ${filePath} no es JSON valido: ${(err as Error).message}`,
    );
  }

  const result = modelsConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      `La configuracion de modelos en ${filePath} no cumple el schema esperado: ${result.error.message}`,
    );
  }

  const config = result.data;
  const definitions = config.modelDefinitions;
  if (definitions) {
    for (const role of Object.values(config.roles)) {
      // Un rol con `definition` explicita gana sobre el catalogo.
      role.definition = role.definition ?? definitions[role.model];
    }
  }

  return config;
}

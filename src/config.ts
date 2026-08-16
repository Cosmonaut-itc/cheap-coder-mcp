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

/** Configuracion de modelo para un rol (scout, worker, tester, ...). */
const roleConfigSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  temperature: z.number().min(0).max(2),
  providerRouting: providerRoutingSchema,
  budget: budgetSchema,
});

/** Shape completo de config/models.json. */
export const modelsConfigSchema = z.object({
  roles: z.object({
    scout: roleConfigSchema,
    worker: roleConfigSchema,
    tester: roleConfigSchema,
  }),
});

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
 * modelsConfigSchema. Lanza un error legible si el archivo no existe, no es
 * JSON valido, o no cumple el shape esperado.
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

  return result.data;
}

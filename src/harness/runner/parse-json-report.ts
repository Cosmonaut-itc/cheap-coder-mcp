import type { ZodType, ZodTypeDef } from "zod";

/**
 * Extrae el primer bloque { ... } balanceado del texto, o null si no hay
 * ninguno. Sirve de fallback cuando el modelo no respeta "solo JSON" y
 * agrega texto o fences de markdown alrededor.
 */
function extractJsonBlock(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  return text.slice(start, end + 1);
}

/**
 * Intenta parsear y validar la salida final de un worker/scout contra el
 * schema dado. Tolera fences de markdown (```json ... ```) y texto accesorio
 * antes/despues del JSON, porque el modelo no siempre respeta al pie de la
 * letra "responde EXCLUSIVAMENTE con JSON". Devuelve null (nunca lanza)
 * cuando el texto no cumple el schema; el runner usa ese null para decidir
 * si dispara el turno de repair.
 *
 * Compartido por parse-scout-output.ts y parse-worker-output.ts para no
 * duplicar la logica de extraccion/tolerancia entre roles.
 */
export function parseJsonReport<T>(
  text: string,
  schema: ZodType<T, ZodTypeDef, unknown>,
): T | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  const candidates = [trimmed, extractJsonBlock(trimmed)].filter(
    (c): c is string => c !== null,
  );

  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    const result = schema.safeParse(parsed);
    if (result.success) return result.data;
  }

  return null;
}

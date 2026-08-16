import path from "node:path";

/** Subconjunto minimo de un evento tool_execution_start del pi SDK. */
export interface ToolExecutionStartLike {
  toolName: string;
  args: unknown;
}

/**
 * Deriva la lista de archivos leidos a partir de eventos tool_execution_start
 * del pi SDK. Solo la tool "read" identifica un archivo concreto (grep/find/ls
 * reciben un directorio de busqueda opcional, no un archivo leido); ver
 * node_modules/@earendil-works/pi-coding-agent/dist/core/tools/{read,grep,find,ls}.d.ts.
 * Deduplica preservando el primer orden de aparicion y relativiza rutas
 * absolutas dentro de repoRoot para que el reporte no filtre paths del
 * filesystem del host.
 */
export function deriveFilesRead(
  events: readonly ToolExecutionStartLike[],
  repoRoot: string,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const event of events) {
    if (event.toolName !== "read") continue;
    const args = event.args as { path?: unknown } | null | undefined;
    const rawPath = args?.path;
    if (typeof rawPath !== "string" || rawPath.length === 0) continue;

    let normalized = rawPath;
    if (path.isAbsolute(rawPath)) {
      const relative = path.relative(repoRoot, rawPath);
      const isInsideRepo = relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
      if (isInsideRepo) {
        normalized = relative.split(path.sep).join("/");
      }
    }

    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }

  return result;
}

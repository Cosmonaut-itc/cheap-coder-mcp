import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { PiSdkHarness } from "./harness/pi-sdk-harness.js";
import type { WorkerHarness } from "./harness/types.js";
import { registerExploreTool } from "./tools/explore.js";
import { registerImplementTool } from "./tools/implement.js";
import { registerTestTool } from "./tools/test.js";
import { appendTelemetry } from "./telemetry/usage.js";

/**
 * Escribe una linea de log a stderr. NUNCA usar stdout: en el transporte
 * stdio, stdout esta reservado exclusivamente para mensajes JSON-RPC del
 * protocolo MCP.
 */
function logStartup(message: string): void {
  process.stderr.write(`[cheap-coder-mcp] ${message}\n`);
}

export interface CreateServerOptions {
  /**
   * WorkerHarness usado por cheap_coder_explore. Default: PiSdkHarness real
   * (spawnea el runner del pi SDK). Los tests inyectan un fake para nunca
   * llamar a OpenRouter.
   */
  harness?: WorkerHarness;
}

/**
 * Construye y cablea el McpServer con sus tools, sin conectar ningun
 * transporte. Separado de main() para poder testear el servidor con un
 * transporte en memoria (InMemoryTransport) sin tocar stdio real.
 */
export function createServer(options: CreateServerOptions = {}): McpServer {
  const server = new McpServer({
    name: "cheap-coder-mcp",
    version: "0.1.0",
  });

  server.registerTool(
    "cheap_coder_ping",
    {
      title: "Cheap Coder Ping",
      description:
        "Tool de diagnostico: responde con eco del mensaje recibido y un timestamp. No invoca ningun modelo.",
      inputSchema: {
        message: z.string().optional(),
      },
    },
    async ({ message }) => {
      try {
        const timestamp = new Date().toISOString();
        const echoMessage = message ?? "pong";
        const text = `${echoMessage} (${timestamp})`;

        try {
          appendTelemetry({
            timestamp,
            tool: "cheap_coder_ping",
            role: null,
            model: null,
            provider: null,
            inputTokens: null,
            outputTokens: null,
            cacheReadTokens: null,
            costUsd: null,
            durationMs: null,
            toolCalls: null,
            turns: null,
            accepted: null,
          });
        } catch (telemetryErr) {
          // La telemetria nunca debe romper la respuesta de la tool: se
          // registra el fallo en stderr y se continua.
          logStartup(
            `fallo al escribir telemetria para cheap_coder_ping: ${(telemetryErr as Error).message}`,
          );
        }

        return {
          content: [{ type: "text", text }],
        };
      } catch (err) {
        // Cualquier fallo inesperado del handler se devuelve como resultado
        // de error MCP, nunca se deja propagar como excepcion no capturada.
        return {
          content: [
            { type: "text", text: `Error en cheap_coder_ping: ${(err as Error).message}` },
          ],
          isError: true,
        };
      }
    },
  );

  const harness = options.harness ?? new PiSdkHarness();
  registerExploreTool(server, { harness });
  registerImplementTool(server, { harness });
  registerTestTool(server, { harness });

  return server;
}

async function main(): Promise<void> {
  logStartup("arrancando cheap-coder-mcp v0.1.0...");

  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  logStartup("servidor conectado por stdio, esperando mensajes JSON-RPC.");
}

/**
 * true solo cuando este archivo se ejecuta directamente como entrypoint
 * (p.ej. `node dist/server.js`), no cuando se importa `createServer` desde
 * otro modulo (p.ej. los tests). Evita conectar un StdioServerTransport
 * real durante los tests.
 */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return fileURLToPath(import.meta.url) === path.resolve(entry);
}

if (isMainModule()) {
  main().catch((err) => {
    logStartup(`error fatal al arrancar el servidor: ${(err as Error).stack ?? err}`);
    process.exit(1);
  });
}

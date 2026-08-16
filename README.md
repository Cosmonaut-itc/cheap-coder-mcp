# cheap-coder-mcp

Servidor MCP (Model Context Protocol) con transporte stdio. Este es el
scaffold V1: arranca, responde al handshake MCP y expone una unica tool de
diagnostico (`cheap_coder_ping`). Las tools reales (`explore`, `implement`,
`test`) se añadiran en tickets posteriores sobre esta base — que ya incluye
el modulo de telemetria JSONL (`src/telemetry/usage.ts`) y la configuracion
de modelos por rol (`config/models.json`) listos para reutilizar.

## Requisitos

- Node.js v20+ (probado con v26).
- npm.

## Comandos

```bash
npm install       # instala dependencias
npm run typecheck # tsc --noEmit
npm run build     # compila a dist/
npm test          # vitest run
npm start         # node dist/server.js (requiere build previo)
npm run dev        # tsx src/server.ts (requiere tsx, ya incluido como devDep)
```

## Arquitectura minima

- `src/server.ts` — `createServer()` construye el `McpServer` y registra
  `cheap_coder_ping`; `main()` lo conecta a `StdioServerTransport`. Todo el
  logging de arranque va a `stderr` (stdout esta reservado para JSON-RPC).
- `src/telemetry/usage.ts` — schema Zod `TelemetryEvent` + `appendTelemetry()`
  para hacer append atomico de eventos JSONL a `telemetry/usage.jsonl`
  (configurable via parametro o `CHEAP_CODER_TELEMETRY_PATH`).
- `src/config.ts` — `loadModelsConfig()` carga y valida `config/models.json`
  (presupuestos y enrutamiento de proveedor por rol: scout/worker/tester).

## Registro en Claude Code / Codex

Pendiente: se añadira como servidor MCP stdio (`node dist/server.js`) en la
configuracion del cliente correspondiente en un ticket posterior.

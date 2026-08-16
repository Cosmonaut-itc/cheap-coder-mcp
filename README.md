# cheap-coder-mcp

Servidor MCP (stdio) que expone workers baratos de código — Qwen3-Coder-Next
vía OpenRouter con pin a Parasail — para que un orquestador premium (Claude
Code, Codex) delegue exploración, cambios acotados y tests **antes** de gastar
su propio contexto leyendo el repo. Harness del worker: pi SDK
(`@earendil-works/pi-coding-agent`), un subproceso por tarea.

## Tools

| Tool | Rol | Permisos | Presupuesto default |
|------|-----|----------|---------------------|
| `cheap_coder_explore` | scout | solo lectura (read/grep/find/ls) | 60 tool calls · 5 min |
| `cheap_coder_implement` | worker | escribe en worktree aislado | 120 tool calls · 10 min |
| `cheap_coder_test` | tester | ejecuta tests en worktree aislado | 80 tool calls · 10 min |

Las tres comparten input (`task`, `repoPath` absoluto, `paths`, `constraints`,
`budget` como override parcial) y Envelope de salida (`taskId`, `status
completed|escalated`, `report` por rol, `worktree`, `telemetry`). `escalated`
no es error: el parcial y el worktree sobreviven. `cheap_coder_ping` queda
como tool de diagnóstico. Contratos completos en `src/tools/*.ts`;
vocabulario del dominio en `CONTEXT.md`.

Costo observado con caching: ~$0.004–0.01 por tarea.

## Requisitos

- Node.js v20+ (probado con v26).
- `.env` en la raíz con `OPENROUTER_API_KEY=…` (ignorado por git; la key
  nunca entra al repo).

## Comandos

```bash
npm install       # instala dependencias
npm run typecheck # tsc --noEmit
npm run build     # compila a dist/
npm test          # vitest run (136 tests)
npm start         # node dist/server.js (requiere build previo)
npm run dev       # tsx src/server.ts
```

## Registro en el orquestador

Claude Code (scope user):

```bash
claude mcp add cheap-coder -s user -- \
  node --env-file=<repo>/.env <repo>/dist/server.js
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.cheap-coder]
command = "node"
args = ["--env-file=<repo>/.env", "<repo>/dist/server.js"]
tool_timeout_sec = 900 # el default (60s) cortaría los budgets de 5–10 min
```

La política de qué delegar vive en `~/.agents/docs/agent-routing.md`; la guía
de transporte (input, Envelope, veto, cierre de worktree) en
`~/.agents/docs/cheap-coder-workers.md` (repo
[personal-agent-orchestration](https://github.com/Cosmonaut-itc/personal-agent-orchestration)).

## Arquitectura

- `src/server.ts` — construye el `McpServer` y registra las tools; todo el
  logging va a stderr (stdout está reservado para JSON-RPC).
- `src/tools/` — explore/implement/test más helpers compartidos del Envelope
  (truncado server-side, `taskId`, validación de paths, raíz git).
- `src/harness/` — seam `WorkerHarness` y adapter `PiSdkHarness`: runner en
  subproceso por rol, pin Parasail vía `model.compat.openRouterRouting`, un
  turno de repair para JSON inválido.
- `src/worktree/` — worktrees por tarea en `../.cheap-coder/worktrees/task-<id>`
  (branch `cheap-coder/task-<id>`), conservados en `completed` y `escalated`;
  `changedFiles`/`diffSummary` se derivan solo de git.
- `src/telemetry/usage.ts` — append atómico JSONL a `telemetry/usage.jsonl`
  (configurable vía `CHEAP_CODER_TELEMETRY_PATH`).
- `config/models.json` — modelo, pin de provider y budgets por rol.

Más detalle: `docs/cheap-coder-mcp-architecture.md` y `HANDOFF.md`.

## Limitación conocida

El bash del worker (roles worker/tester) ve la API key de OpenRouter — pi no
expone filtrado de env. Delega solo sobre repos confiables y tareas sin
secretos en juego.

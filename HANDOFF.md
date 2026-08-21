# Handoff — cheap-coder-mcp: análisis de factibilidad e instrucciones de implementación

> Documento de traspaso para que un agente nuevo continúe el trabajo sin la
> conversación original. Fecha: 2026-08-15. Idioma de trabajo: español.
>
> **Registro histórico.** El modelo del worker dejó de ser Qwen3-Coder-Next el
> 2026-08-21: ahora es `stealth/ox-alpha` (gratis, pin al provider Stealth).
> Los precios y las comparativas de costo de aquí abajo son de Qwen y ya no
> aplican. El estado vigente vive en `README.md` y `config/models.json`.

## Contexto

El usuario diseñó una arquitectura llamada **cheap-coder-mcp**: un servidor MCP
que permite a Claude Code y Codex (agentes premium, "orquestadores") delegar
tareas mecánicas, repetitivas o de mucha lectura a modelos baratos
(Qwen3-Coder-Next vía OpenRouter), con el objetivo de preservar los límites
semanales de uso de las suscripciones premium.

El documento de arquitectura completo está en
[`docs/cheap-coder-mcp-architecture.md`](docs/cheap-coder-mcp-architecture.md)
(copia del original local `~/Downloads/cheap-coder-mcp-architecture.md`).
Léelo antes de implementar — define roles (Scout/Worker/Tester), el tool
surface (`explore`/`implement`/`test`), aislamiento por worktrees, política de
delegación y contratos de resultado. No se duplica aquí.

## Veredicto del análisis (sesión anterior)

**Factibilidad: alta.** El principio central — delegar *antes* de que el
modelo premium lea contexto, no después — es correcto y es donde está el
ahorro real. Stack propuesto (TypeScript, MCP SDK, worktrees, APIs
OpenAI-compatible, Zod) es maduro y funciona en Windows.

**Riesgos identificados:**

1. **El "Worker Agent Loop" es ~70% del esfuerzo.** Construir un harness
   agéntico propio (tool-calling, reintentos, manejo de contexto, parsing de
   fallos de tests) no es trivial. **Atajo recomendado:** que el MCP invoque
   un CLI agéntico existente como subproceso — Qwen Code CLI (fork de Gemini
   CLI, trae el loop completo) u OpenCode apuntando a OpenRouter. Reduce V1
   de ~3-4 semanas a ~1 semana: el MCP solo gestiona worktrees, permisos y
   resumen de salida.
2. **Costo de input agéntico sin caching.** Una tarea de ~15 turnos acumula
   300-500k tokens de input. Verificar qué providers de OpenRouter soportan
   prompt caching para Qwen; sin cache el costo por tarea se multiplica ~3-5×.
3. **Latencia y doble revisión.** Cada delegación agrega 30s-3min y la
   revisión final premium consume parte del ahorro. Para cambios <50 líneas a
   veces no compensa.
4. Claude Code ya tiene subagentes nativos (Explore, general-purpose), pero
   corren con el modelo premium — el ahorro de delegar exploración a Qwen es
   real, no redundante.

## Estimación de costos (basada en actividad real de GitHub del usuario)

- Volumen: ~1,000–1,400 commits/mes (jun-ago 2026), con ritmo de ~2,150/mes
  en agosto. Concentrado fuertemente en un repo principal TypeScript.
- Perfil de commits: mayoría pequeños (2–100 líneas, 1–4 archivos) — el
  candidato ideal para delegación según la propia política del documento.
- Precio verificado: Qwen3-Coder-Next en OpenRouter a **$0.12/M input,
  $0.80/M output** (<https://openrouter.ai/qwen/qwen3-coder-next>).
- Costo por tarea (loop completo, sin caching): explore ≈ $0.02–0.04;
  implement/test ≈ $0.05–0.12.

| Escenario | Tareas/mes | Costo mensual estimado |
|---|---|---|
| Conservador (solo exploración + tests) | ~300 | ~$15–25 USD |
| Medio (+ implementación mecánica) | ~600–800 | ~$40–60 USD |
| Agresivo (delegación por defecto) | ~1,200+ | ~$80–120 USD |

Con prompt caching, dividir entre ~2-3. Presupuesto de arranque realista:
**$20–40/mes**. El ahorro principal no es en dólares sino en límites de las
suscripciones premium.

## Recomendación acordada

**V1 mínima, medir antes de crecer** (coincide con la fase 1 del documento):

1. Implementar **solo `cheap_coder.explore`** envolviendo Qwen Code CLI (u
   OpenCode) como subproceso, con OpenRouter + Qwen3-Coder-Next.
2. Usarla 2 semanas y medir si el consumo premium realmente baja.
3. Solo entonces construir `cheap_coder.implement` con worktrees, y después
   `cheap_coder.test`.

## Plan de implementación sugerido (V1)

1. Scaffold `cheap-coder-mcp` en TypeScript con el MCP SDK oficial
   (`@modelcontextprotocol/sdk`), transporte stdio.
2. Tool `cheap_coder.explore(task, paths, constraints)`:
   - Valida input con Zod.
   - Lanza el CLI barato como subproceso en modo no interactivo, read-only,
     con cwd en el repo objetivo y prompt construido con los campos del
     contrato de resultado del documento de arquitectura.
   - Timeout duro (p.ej. 5 min), captura stdout/stderr, devuelve el JSON
     estructurado (`summary`, `files_read`, `important_symbols`, `findings`,
     `recommended_next_steps`).
3. Config en `config/models.json` (provider, modelo, temperatura) — ver
   ejemplo en el documento de arquitectura.
4. Telemetría mínima desde el día 1: tokens, costo, duración, aceptado/no
   aceptado — en un JSONL local basta.
5. Registrar el servidor en Claude Code (`claude mcp add`) y en Codex
   (`~/.codex/config.toml`), y añadir la política de delegación sugerida del
   documento al `CLAUDE.md`/`AGENTS.md` global del usuario.
6. Windows: cuidar rutas (usar `path.join`, no asumir `/`), y probar el spawn
   del CLI con PowerShell y Git Bash.

## Estado ya instalado en la máquina del usuario (no repetir)

En una sesión anterior se instaló el flujo de orquestación global del repo
`personal-agent-orchestration` del usuario:

- `~/.claude/CLAUDE.md` (entry point global: rol orquestador).
- `~/.agents/docs/orchestration.md` y `~/.agents/docs/agent-routing.md`
  (contrato Despachar → Recoger → Vetar → Cerrar y rúbrica de routing).
- `~/.claude/docs/codex-delegation.md` (puente Claude → Codex).
- Plugin `openai/codex-plugin-cc` instalado (comandos `/codex:*`,
  subagente `codex:codex-rescue`); Codex CLI v0.91.0 autenticado.
- Pendiente opcional: la parte inversa (`~/.codex/AGENTS.md` +
  `claude-workers.md`) no se instaló.

cheap-coder-mcp debe **integrarse con ese contrato**, no reemplazarlo: el MCP
es un trabajador más dentro de la rúbrica de routing existente.

## Suggested skills

Al continuar este trabajo, invocar según toque:

- `mattpocock-skills:research` — verificar estado actual de Qwen Code CLI /
  OpenCode en modo no interactivo y soporte de prompt caching en OpenRouter
  antes de escribir código.
- `claude-api` — para todo lo relativo a MCP, tool definitions y registro del
  servidor en Claude Code.
- `mattpocock-skills:tdd` — implementar el tool `explore` test-first (el
  contrato de resultado JSON es fácilmente testeable).
- `mattpocock-skills:codebase-design` — diseñar la interfaz del ModelRouter y
  el seam CLI-subproceso vs API directa.
- `code-review` — revisar el diff antes de cada merge.

## Criterio de éxito

Tras 2 semanas de uso de V1: el consumo de límites premium por exploración de
repos baja de forma medible, con costo OpenRouter ≤ ~$25/mes y tasa de
aceptación de reportes de exploración ≥ ~90%.

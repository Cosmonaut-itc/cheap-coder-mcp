# Extensibilidad de pi (SEN-757)

**Fecha de consulta:** 2026-08-15
**Pregunta:** El research previo ([`docs/research/harness-worker-clis.md`](harness-worker-clis.md), SEN-746, commit `d89ffc3`) dejó a **pi** (`earendil-works/pi`, ex `badlogic/pi-mono`) por detrás de **Qwen Code CLI** para cheap-coder-mcp porque pi carece de flags nativos de budget/timeout y de sandboxing. Esta nota verifica, contra fuentes primarias, si el sistema de extensiones y/o el uso de pi como librería TypeScript pueden cerrar esos huecos, y si hacerlo sería más o menos esfuerzo que envolver Qwen Code como subproceso.

Todas las citas apuntan a `earendil-works/pi` en su rama `main` tal como estaba el 2026-08-15 (versión de paquete `0.84.2` en npm, confirmada más abajo). No se instaló ni ejecutó pi; es una pasada de investigación web/API únicamente.

---

## 1. Sistema de plugins / custom tools

pi tiene un sistema de extensiones real, documentado como pieza central de su diseño, no un añadido secundario:

> "Pi is a minimal terminal coding harness. It is designed to stay small at the core while being extended through TypeScript extensions, skills, prompt templates, themes, and pi packages." [[docs/index.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/index.md)

> "Extensions are TypeScript modules that extend pi's behavior. They can subscribe to lifecycle events, register custom tools callable by the LLM, add commands, and more." [[docs/extensions.md, líneas 1-5]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md)

### Lenguaje y carga

Se escriben en **TypeScript**, cargadas vía [jiti](https://github.com/unjs/jiti) — sin paso de compilación — y pueden traer su propio `package.json` con dependencias npm [[docs/extensions.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md). Los parámetros de tools se tipan con **TypeBox** (`import { Type } from "typebox"`), no Zod [[docs/extensions.md, líneas 60-90]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md).

### Registro y descubrimiento (análogo al `.pi/` que sospechaba el usuario)

> "Put extensions in `~/.pi/agent/extensions/` (global) or `.pi/extensions/` (project-local) for auto-discovery. Use `pi -e ./path.ts` only for quick tests. Extensions in auto-discovered locations can be hot-reloaded with `/reload`." [[docs/extensions.md, línea 7]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md)

También se pueden declarar rutas custom en `settings.json` bajo `extensions`, o distribuirse como "Pi packages" (npm o git) según `docs/packages.md` [[docs/packages.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/packages.md).

### API — patrón factory

```typescript
export default function (pi: ExtensionAPI) {
  // pi.on(evento, handler)
  // pi.registerTool({...})
  // pi.registerCommand("nombre", {...})
  // pi.registerFlag("nombre", {...})
  // pi.appendEntry(customType, data)
}
```
[[docs/extensions.md, líneas 60-100]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md). Si la factory devuelve una `Promise`, pi la espera antes de continuar el arranque.

### Qué puede interceptar (lista completa de eventos documentados)

- **Recursos/ciclo de vida**: `project_trust`, `session_start`, `session_shutdown`, `resources_discover`
- **Flujo del agente**: `before_agent_start` (puede inyectar mensajes y reescribir el system prompt), `agent_start`, `agent_end`, `agent_settled`
- **Turnos y mensajes**: `turn_start`, `turn_end` (exponen `event.turnIndex`), `message_start`, `message_update`, `message_end` (puede reemplazar el mensaje finalizado, incluido su `usage`/`cost`)
- **Tool calls**: `tool_call` (**bloqueable**), `tool_execution_start`, `tool_execution_update`, `tool_execution_end`, `tool_result` (**modificable**)
- **Input del usuario**: `input`
- **Bash del usuario** (para ejecución remota): `user_bash`
- **Modelo**: `model_select`, `thinking_level_select`
- **Requests al provider**: `before_provider_headers`, `before_provider_request`, `after_provider_response`
- **Contexto/compactación**: `context`, `session_before_compact`, `session_compact`

[[docs/extensions.md, sección "Events", líneas 507-930]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md)

### Ejemplo real citado en la propia documentación

```typescript
pi.on("tool_call", async (event, ctx) => {
  if (isToolCallEventType("bash", event)) {
    event.input.command = `source ~/.profile\n${event.input.command}`;
    if (event.input.command.includes("rm -rf")) {
      return { block: true, reason: "Dangerous command", terminate: true };
    }
  }
});
```
[[docs/extensions.md, líneas 768-790]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md)

---

## 2. pi como librería (SDK TypeScript)

**Sí, es un modo de uso oficial y documentado**, no un truco no soportado. Está listado en el índice de docs bajo su propia sección, junto a RPC y JSON mode:

> "## Programmatic usage — [SDK](sdk.md) - embed pi in Node.js applications." [[docs/index.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/index.md)

> "The SDK provides programmatic access to pi's agent capabilities. Use it to embed pi in other applications, build custom interfaces, or integrate with automated workflows." [[docs/sdk.md, líneas 1-5]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/sdk.md)

Crucialmente, no es una API paralela de segunda clase:

> "Use the runtime API when you need to replace the active session and rebuild cwd-bound runtime state. This is the same layer used by the built-in interactive, print, and RPC modes." [[docs/sdk.md, líneas 116-119]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/sdk.md)

Verifiqué que existen ejemplos reales y ejecutables en el propio repo — `packages/coding-agent/examples/sdk/01-minimal.ts` hasta `13-session-runtime.ts` — confirmados vía GitHub API [[examples/sdk/]](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/sdk).

### Paquetes npm — nombres y versiones actuales verificadas

El paquete principal incluye el SDK, sin instalación separada:

> "npm install @earendil-works/pi-coding-agent — The SDK is included in the main package. No separate installation needed." [[docs/sdk.md, líneas 36-42]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/sdk.md)

Verifiqué en `registry.npmjs.org` que **todos** estos paquetes del monorepo están publicados y en la misma versión (`0.84.2`, publicados 2026-08-14):

| Paquete npm actual | Descripción (`package.json`) | Antiguo nombre monorepo equivalente |
|---|---|---|
| `@earendil-works/pi-coding-agent` | "Coding agent CLI with read, bash, edit, write tools and session management" | `coding-agent` |
| `@earendil-works/pi-agent-core` | "General-purpose agent with transport abstraction, state management, and attachment support" | `pi-agent` (histórico) |
| `@earendil-works/pi-ai` | "Unified LLM API with automatic model discovery and provider configuration" | `pi-ai` |
| `@earendil-works/pi-tui` | "Terminal User Interface library with differential rendering for efficient text-based applications" | `pi-tui` |
| `@earendil-works/pi-telemetry` | "Vendor-neutral telemetry contracts and typed schema utilities for pi" | (nuevo, no existía como `pi-telemetry` en la nomenclatura histórica citada por el usuario) |
| `@earendil-works/pi-protocol` | "Transport-neutral CBOR protocol for remote pi sessions" | — |
| `@earendil-works/pi-client` | "Transport-neutral client for remote pi sessions over framed CBOR bytes" | — |

Fuente: `package.json` de cada paquete en el monorepo (`raw.githubusercontent.com/earendil-works/pi/main/packages/<pkg>/package.json`) cruzado con `registry.npmjs.org/@earendil-works/<pkg>` (dist-tag `latest` = `0.84.2`, publicado 2026-08-14T10:0x). El nombre histórico `pi-agent` que cita el ticket corresponde hoy a `@earendil-works/pi-agent-core` (no `pi-agent` a secas — ese scope no se verificó publicado).

### API central del SDK (verificada contra `docs/sdk.md`)

```typescript
import { createAgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";

const modelRuntime = await ModelRuntime.create();
const { session } = await createAgentSession({
  sessionManager: SessionManager.inMemory(),
  modelRuntime,
});

session.subscribe((event) => { /* ... */ });
await session.prompt("What files are in the current directory?");
```
[[docs/sdk.md, líneas 18-34]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/sdk.md)

`AgentSession` expone, entre otros: `prompt()`, `steer()`, `followUp()`, `subscribe()`, `setModel()`, `compact()`/`abortCompaction()`, **`abort(): Promise<void>`**, y `dispose()` [[docs/sdk.md, líneas 71-111]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/sdk.md). `createAgentSessionRuntime()` da control sobre reemplazo de sesión (`newSession()`, `switchSession()`, `fork()`).

Confirmé con un ejemplo real del repo (`examples/sdk/12-full-control.ts`) que el allowlist de tools se puede fijar en la propia llamada de creación de sesión, sin extensiones ni descubrimiento de recursos:

```typescript
const { session } = await createAgentSession({
  cwd, agentDir: "/tmp/my-agent", model, thinkingLevel: "off", modelRuntime,
  resourceLoader, // getExtensions: () => ({ extensions: [], ... }) — cero extensiones
  tools: ["read", "bash"],
  sessionManager: SessionManager.inMemory(cwd),
  settingsManager,
});
```
[[examples/sdk/12-full-control.ts]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/examples/sdk/12-full-control.ts)

### ¿Documentado/soportado o API interna sin garantías?

**Documentado y con ejemplos de primera parte: sí.** Pero **no encontré ninguna declaración explícita de estabilidad/semver** para la API del SDK o de extensiones (busqué "stable", "semver", "breaking change", "experimental", "no guarantee" en `sdk.md` y `extensions.md`; no aparece ninguna garantía de compatibilidad hacia atrás). El `CHANGELOG.md` del paquete muestra cambios semanales activos, incluyendo fixes puntuales sobre el propio ejemplo `subagent` aportados por contribuidores externos (`#7598` por `@alexsavio`, `#7897` por `@virtuald`) [[CHANGELOG.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/CHANGELOG.md) — es decir, la superficie de extensiones/SDK cambia con el mismo ritmo que el resto del CLI. Esto es un riesgo de mantenimiento real si cheap-coder-mcp fija dependencia directa contra `@earendil-works/pi-agent-core`/`pi-ai` en vez de spawnear el CLI ya publicado.

---

## 3. Cierre de huecos concretos

### (a) Budget por tarea con terminación limpia

No existe ningún flag nativo equivalente a `--max-wall-time`/`--max-tool-calls` de Qwen Code — reconfirmé el hallazgo del research anterior contra la documentación completa de configuración (no solo el README): grep de `docs/settings.md` por `max-turn|max-tool|wall-time|timeout|budget` solo devuelve `retry.provider.timeoutMs` (timeout de request HTTP al provider) y `thinkingBudgets` (presupuesto de tokens de razonamiento) — ninguno es un límite de turnos/tool-calls/wall-time de la tarea completa [[docs/settings.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/settings.md).

Sin embargo, sí hay mecanismos concretos para **construirlo** con terminación limpia (no `SIGKILL`):

1. **Conteo de turnos/tool-calls**: `turn_end` expone `event.turnIndex` en cada turno [[docs/extensions.md, líneas 574-586]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md); `tool_execution_end`/`tool_result` permiten contar tool-calls uno por uno.
2. **Terminación limpia mid-loop vía extensión**: el handler de `tool_call` puede devolver `{ block: true, terminate: true }`, y "the agent stops early only when every finalized result in the batch is terminating" [[docs/extensions.md, línea 766]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md) — esto detiene el loop agéntico sin matar el proceso, en el punto exacto donde se dispararía la siguiente tool call, es decir **antes** de que esa tool-call concreta se ejecute.
3. **`ctx.shutdown()`** — "Request a graceful shutdown of pi", emite `session_shutdown` a todas las extensiones antes de salir — **pero con una salvedad crítica para el caso de uso de cheap-coder-mcp**: *"Print mode: No-op. The process exits automatically when all prompts are processed."* [[docs/extensions.md, líneas 1021-1029]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md) — es decir, si cheap-coder-mcp invoca pi como subproceso en modo `-p` (headless, que es el modo relevante), `ctx.shutdown()` **no hace nada útil** porque el proceso ya termina solo al acabar el prompt actual. El mecanismo aplicable en modo `-p` es el de `tool_call`/`terminate` del punto 2, o abortar desde fuera.
4. **Vía SDK** (si se embebe en vez de spawnear el CLI): `AgentSession.abort(): Promise<void>` es un método de cancelación limpio de primera clase, más las señales `AbortSignal` que aceptan `ModelRuntime.create({ signal })` y los callbacks de provider [[docs/sdk.md, líneas 104-107, 483-491]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/sdk.md). Esto es un cierre más "nativo" que cualquier cosa disponible envolviendo el CLI por subproceso.
5. **Wall-time**: no hay temporizador nativo en ningún punto anterior — hay que implementarlo a mano con `setTimeout` + `abort()`/`{terminate:true}`. Esto es trabajo de wrapper igual en pi que en Qwen Code sin sus flags, salvo que Qwen Code ya trae el temporizador incorporado.
6. **Estado limpio del worktree**: pi no tiene checkpointing/rollback nativo, pero el propio repo trae un ejemplo de primera parte que resuelve justo esto — `git-checkpoint.ts`, descrito como "stash at each turn, restore on branch" [[docs/extensions.md, línea 20]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md) — confirmado en el listado real de `examples/extensions/` [[examples/extensions/]](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions). No leí el código de `git-checkpoint.ts` en detalle; cito su existencia y descripción documentada, no su implementación completa.

**Conclusión (a):** el `terminate` de `tool_call` es el mecanismo concreto que cierra el hueco de "terminación limpia sin SIGKILL" en modo subproceso `-p`; `AgentSession.abort()` lo cierra de forma aún más directa si se usa el SDK. Pero el conteo de turnos/tool-calls y el temporizador de wall-time hay que escribirlos: no existen como flags.

### (b) Read-only robusto para el Scout

El allowlist de tools (`--tools <lista>` en CLI, `tools: [...]` en `createAgentSession()`) actúa en la **capa de registro de tools expuestas al LLM**: si `bash`/`write`/`edit` no están en la lista, esas funciones simplemente no existen en el schema de function-calling que el modelo recibe — no es una instrucción de prompt que el modelo pueda decidir ignorar. Los tools de solo lectura documentados (`read`, `grep`, `find`, `ls`) no tienen parámetros ni rutas de ejecución que permitan escritura [[docs/extensions.md, ejemplo `isToolCallEventType("read", ...)`, línea 786]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md). En ese sentido, **la allowlist sin `bash` es dura**: el modelo no puede "saltársela vía bash" porque, si `bash` no está en la lista, no hay bash que llamar.

El riesgo real aparece si el Scout necesita `bash` para algo acotado (p.ej. correr tests, como sugiere la tabla de permisos del propio `docs/cheap-coder-mcp-architecture.md` del proyecto, que da `run_tests: ✅` a Scout). Ahí sí aplica la advertencia de seguridad de pi:

> "Pi does not include a built-in sandbox. Built-in tools can read files, write files, edit files, and run shell commands with the permissions of the pi process. Extensions are TypeScript modules that run with the same permissions." [[docs/security.md, líneas 31-33]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/security.md)

Es decir: con `bash` habilitado (aunque sea "solo para tests"), no hay ninguna restricción de rutas/red a nivel de SO por defecto — el modelo podría, en teoría, ejecutar cualquier comando que el proceso pi pueda ejecutar. pi documenta esto explícitamente como una decisión de diseño, no un descuido, y remite a aislamiento externo (contenedor/VM) como la solución real [[docs/security.md, líneas 35-53]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/security.md) — lo cual es exactamente el mismo consejo que ya sigue cheap-coder-mcp con git worktrees, pero **no cubre exfiltración de red o de archivos fuera del worktree** si `bash` está habilitado.

Existe un ejemplo real de primera parte que cierra específicamente ese hueco: `examples/extensions/sandbox/index.ts`, que **reemplaza** el tool `bash` incorporado por una versión que aplica sandboxing a nivel de SO vía `@anthropic-ai/sandbox-runtime` (Anthropic's `sandbox-exec` en macOS, `bubblewrap` en Linux), con reglas de red y filesystem configurables en `.pi/sandbox.json`:

```json
{
  "network": { "allowedDomains": ["github.com", "*.github.com"], "deniedDomains": [] },
  "filesystem": { "denyRead": ["~/.ssh", "~/.aws"], "allowWrite": [".", "/tmp"], "denyWrite": [".env"] }
}
```
[[examples/extensions/sandbox/index.ts]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/examples/extensions/sandbox/index.ts)

**Conclusión (b):** para un Scout estrictamente `read,grep,find,ls` (sin bash), la allowlist es dura por construcción. Si Scout necesita bash acotado (ej. `run_tests`), pi no ofrece nada nativo equivalente al Plan Mode de Qwen Code (que deniega bash outright); habría que adoptar/adaptar el patrón del ejemplo `sandbox/` (dependencia extra: `@anthropic-ai/sandbox-runtime`, soporte solo macOS/Linux) o restringir comandos vía mutación de `event.input.command` en `tool_call`.

### (c) Hooks/eventos para telemetría de tokens, costo y duración

Hay soporte directo verificado:

- `message_end` entrega el mensaje finalizado con su `usage`, incluyendo `usage.cost` — el propio ejemplo de la documentación muta ese campo (`cost.total`) [[docs/extensions.md, líneas 606-620]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md), lo que confirma que tokens y costo por mensaje/turno están disponibles en el evento, no solo en la UI.
- `turn_end` da `event.turnIndex`, `event.message`, `event.toolResults` para agregación por turno [[docs/extensions.md, líneas 583-586]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md).
- `agent_end`/`agent_settled` son los puntos naturales para emitir un resumen final de la tarea (duración, turnos, tool-calls, costo total) hacia el sink de telemetría JSONL que ya prevé `HANDOFF.md` (`telemetry/usage.ts`) [[docs/extensions.md, líneas 558-572]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md).
- Existe un paquete de primera parte dedicado, `@earendil-works/pi-telemetry` ("Vendor-neutral telemetry contracts and typed schema utilities for pi"), publicado en npm en la misma versión `0.84.2` — confirma que el propio proyecto pi trata la telemetría como una preocupación de primera clase. **No verifiqué su API pública exportada** (no leí su código fuente ni su README específico); cito solo su existencia y descripción de `package.json`, no su usabilidad concreta desde una extensión.
- El propio ejemplo `subagent/` (ver sección 4) ya implementa exactamente este patrón en producción de ejemplo: *"Usage tracking: Shows turns, tokens, cost, and context usage per agent"* [[examples/extensions/subagent/README.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/examples/extensions/subagent/README.md).

**Conclusión (c):** el mecanismo concreto es la combinación `message_end` (usage/cost por mensaje) + `turn_end` (por turno) + `agent_end`/`agent_settled` (resumen de tarea) — suficiente para replicar el contrato de métricas del propio `docs/cheap-coder-mcp-architecture.md` (`input_tokens`, `output_tokens`, `cost_usd`, `duration_ms`).

---

## 4. Ejemplos reales

### En el propio repo de pi (primera parte, verificados vía GitHub API)

- **`examples/extensions/subagent/`** — es, en la práctica, una implementación de referencia del patrón Scout/Worker que cheap-coder-mcp quiere construir: spawnea un proceso `pi` separado por sub-agente con contexto aislado, agentes definidos en Markdown con frontmatter YAML (`tools: read, grep, find, ls` para `scout.md` con modelo Haiku; tools completas para `worker.md`), ejecución paralela (máx. 8 tareas, 4 concurrentes) o encadenada, y tracking de uso/costo/turnos por sub-agente [[README]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/examples/extensions/subagent/README.md). Tiene un modelo de confianza explícito: por defecto solo carga agentes a nivel usuario (`~/.pi/agent/agents`); los agentes a nivel proyecto (`.pi/agents/*.md`) requieren `agentScope: "both"`/`"project"` y, en modo interactivo, confirmación explícita — mismo tipo de precaución que cheap-coder-mcp ya aplica con worktrees aislados.
- **`examples/extensions/sandbox/`** — sandboxing de `bash` a nivel de SO (ver sección 3b).
- Otros ejemplos citados en la documentación con relevancia directa: `git-checkpoint.ts` (checkpoint/restore por turno), `dirty-repo-guard.ts`, `project-trust.ts`, `permission-gate.ts`, `protected-paths.ts`, `shutdown-command.ts` (usa `ctx.shutdown()`), `timed-confirm.ts` — confirmados en el listado de `examples/extensions/` vía API de GitHub [[examples/extensions/]](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions), no leídos en detalle salvo `sandbox/`.
- El `CHANGELOG.md` muestra contribuciones externas reales sobre el ejemplo `subagent` (fixes de `@alexsavio` y `@virtuald`), evidencia de que al menos ese ejemplo se usa y se reporta como roto/arreglado por terceros, no solo teórico [[CHANGELOG.md]](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/CHANGELOG.md).

### Posts de Mario Zechner

**No encontré ningún post en un dominio propio de Mario Zechner** (ni `mariozechner.at` ni `badlogicgames.com`) que documente específicamente el uso embebido/extendido de pi — las búsquedas web solo devolvieron contenido de terceros. Digo esto explícitamente porque el ticket pedía verificar esto y no puedo confirmarlo.

### Contenido de terceros (secundario, no primario — citado con esa salvedad)

Encontré varios blogs de terceros sobre pi (no oficiales, no verificados como fuente primaria): [Thomas Wiegold — "Pi Coding Agent: The SDK Is the Real Reason to Care"](https://thomas-wiegold.com/blog/pi-coding-agent/), [AI Builder Club — "Pi Agent Extensions: Change the Harness, Not Just the Prompt"](https://www.aibuilderclub.com/blog/pi-agent-extensions-guide), [Daniel Koller — "Why pi Is My New Coding Agent Pick"](https://www.danielkoller.me/en/blog/why-pi-is-my-new-coding-agent-of-choice), [explainx.ai — "Pi Agent Harness (pi.dev)"](https://explainx.ai/blog/pi-minimal-agent-harness-mario-zechner-guide-2026). Uno de ellos afirma que pi está "ahora patrocinado por Earendil Inc., empresa cofundada por Armin Ronacher" y cita un benchmark interno de Databricks sobre pi vs. Claude Code/Codex — **ninguna de las dos afirmaciones la pude verificar contra una fuente primaria** (ni una página "about" de `earendil-works`, ni un post/paper de Databricks); las señalo explícitamente como no verificadas, no como hechos confirmados.

---

## 5. Veredicto de esfuerzo: pi-extendido vs. envolver Qwen Code CLI

**Lo verificado en este research cambia el panorama respecto a SEN-746, pero no invierte la recomendación para V1.**

Lo que SÍ es cierto y verificado:
- pi tiene un mecanismo concreto y documentado (`tool_call` → `{ block: true, terminate: true }`) para terminar el loop agéntico limpiamente en modo `-p`, sin `SIGKILL` — cierra el hueco (a) de forma más elegante que "matar el proceso y esperar que el worktree quede consistente".
- El allowlist de tools sin `bash` es tan duro como el de Qwen Code para un Scout puramente de lectura — cierra (b) para ese caso concreto.
- Hay eventos suficientes (`message_end`, `turn_end`, `agent_end`/`agent_settled`) para telemetría de tokens/costo/duración — cierra (c).
- El SDK es de primera parte, documentado, con ejemplos ejecutables, y usa la misma capa que los modos interactivo/print/RPC — no es un hack.
- Existe un ejemplo de primera parte (`subagent/`) que ya implementa un patrón muy parecido a Scout/Worker con tracking de uso.

Lo que NO cambia:
- **Nada de esto viene como flag.** Cada punto (contador de turnos, contador de tool-calls, temporizador de wall-time, agregación de telemetría, terminación limpia) requiere **escribir y mantener una extensión TypeScript propia** (o una integración SDK propia) dentro de cheap-coder-mcp. Qwen Code entrega los tres límites de presupuesto (`--max-wall-time`, `--max-tool-calls`, `--max-session-turns`) con exit codes dedicados (53/55) sin escribir una línea de código adicional al wrapper del subproceso que cheap-coder-mcp iba a construir de todos modos.
- `ctx.shutdown()` —el mecanismo de terminación limpia más "obvio" a primera vista— **es un no-op exactamente en el modo que cheap-coder-mcp usaría** (`-p`/print), lo cual habría sido fácil de pasar por alto sin leer la documentación completa; el mecanismo real (`tool_call`/`terminate`) es más indirecto y solo actúa en el límite de la siguiente tool-call, no instantáneamente.
- No hay garantía de estabilidad/semver documentada para la API de extensiones/SDK, y el CHANGELOG muestra cambios semanales activos sobre esa misma superficie — un costo de mantenimiento continuo que Qwen Code, consumido solo como CLI con flags estables, no impone.
- El camino "hard read-only con bash acotado" (Scout necesitando `run_tests`) sigue sin tener un análogo pi al Plan Mode de Qwen Code (que deniega bash outright); requeriría adoptar el ejemplo `sandbox/` con una dependencia extra (`@anthropic-ai/sandbox-runtime`) y soporte limitado a macOS/Linux.

**Recomendación:** para la V1 de cheap-coder-mcp, envolver **Qwen Code CLI** como subproceso sigue siendo menos esfuerzo — los tres huecos que motivaron esta investigación se cierran con flags documentados y estables, no con código nuevo que además queda acoplado a una API sin garantías de compatibilidad. **pi-extendido es una vía técnicamente válida y más potente a largo plazo** (intercepción de input, requests al provider, compactación custom — nada de eso existe en Qwen Code), y el ejemplo `subagent/` del propio repo de pi es un punto de partida casi directo si en una fase posterior (Phase 2/3 de `HANDOFF.md`) cheap-coder-mcp necesita ese nivel de control fino. No lo recomiendo para V1 porque cambia "consumir tres flags" por "escribir, testear y mantener una extensión TypeScript contra una API interna que cambia semanalmente sin garantía de semver documentada" — un costo real, no solo teórico, dado el volumen de PRs de terceros arreglando el propio ejemplo `subagent` que vi en el CHANGELOG.

### Qué queda especulado, no verificado (honestidad explícita)

- La API pública exacta y la usabilidad de `@earendil-works/pi-telemetry` desde una extensión — solo confirmé su existencia y descripción en `package.json`.
- El contenido/robustez real de `git-checkpoint.ts` — solo confirmé su existencia y descripción de una línea en la documentación.
- Cualquier afirmación de terceros sobre patrocinio de Earendil Inc. por Armin Ronacher o sobre un benchmark de Databricks — no encontré fuente primaria para ninguna de las dos.
- Fiabilidad práctica del corte `{ block: true, terminate: true }` bajo ejecución paralela de tool calls (el propio doc admite que solo corta "cuando todos los resultados finalizados del batch son terminating") — no probado en runtime real, solo leído en la documentación.

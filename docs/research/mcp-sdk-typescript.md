# Research: MCP SDK TypeScript — estado actual (SEN-748)

Fecha de investigación: 2026-08-15

## 1. Versión del SDK y patrón de registro de tools

El paquete `@modelcontextprotocol/sdk` publicado en npm está en la versión **1.30.0**
(dist-tag `latest`), publicada el 2026-07-27T17:56:01Z.
Verificado con `npm view @modelcontextprotocol/sdk version` y
`npm view @modelcontextprotocol/sdk dist-tags --json` →
`{"latest": "1.30.0"}`. Fuente: registro npm (consultado vía CLI `npm view`,
respaldado por https://www.npmjs.com/package/@modelcontextprotocol/sdk).

**Aviso importante de versionado:** el repositorio GitHub
`modelcontextprotocol/typescript-sdk` está en pleno proceso de migración a una
arquitectura **v2** (monorepo con paquetes separados
`@modelcontextprotocol/server`, `/client`, `/core`, `/node`, `/express`,
`/fastify`, `/hono`, actualmente en `v2.0.0` / `v2.0.0-beta.1`). La rama `main`
del repo ya refleja `package.json` con `"version": "2.0.0-alpha.0"`
(verificado leyendo
https://raw.githubusercontent.com/modelcontextprotocol/typescript-sdk/main/package.json).
**El paquete que de hecho se instala con `npm install @modelcontextprotocol/sdk`
sigue siendo la línea v1 (1.30.0)**, y su código/documentación de referencia
está en el tag `1.30.0` (sin prefijo `v`) del mismo repo:
https://github.com/modelcontextprotocol/typescript-sdk/tree/1.30.0.
Toda la investigación de este documento se hizo contra ese tag, no contra
`main`, para reflejar lo que realmente se instala hoy.

El patrón actual recomendado (confirmado en
https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/server.md,
sección "Tools") es `McpServer` + **`.registerTool()`** (no `.tool()`, que no
aparece documentado en esta versión). `registerTool` acepta un `inputSchema` y,
opcionalmente, un `outputSchema`, ambos como mapas de validadores Zod (Standard
Schema) — el SDK los convierte automáticamente a JSON Schema 2020-12
(confirmado en
https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/protocol.md,
sección "JSON Schema 2020-12"). El README raíz
(https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/README.md)
indica el peer-dependency obligatorio de `zod` (`npm install
@modelcontextprotocol/sdk zod`) y que el SDK importa internamente desde
`zod/v4` manteniendo compatibilidad con Zod ≥3.25.

Snippet mínimo funcional para un servidor stdio con una tool tipada,
ensamblado combinando el ejemplo de stdio
(docs/server.md, sección "stdio") con el ejemplo de registro de tool
(docs/server.md, sección "Tools") de la misma versión (1.30.0):

```typescript
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'cheap-coder-mcp', version: '1.0.0' });

server.registerTool(
    'run-worker',
    {
        title: 'Run cheap worker',
        description: 'Invoca un worker Qwen (OpenRouter) como subprocess',
        inputSchema: { prompt: z.string() }
    },
    async ({ prompt }) => {
        // ... lógica del subprocess de 30s-5min ...
        return {
            content: [{ type: 'text', text: `Resultado para: ${prompt}` }]
        };
    }
);

const transport = new StdioServerTransport();
await server.connect(transport);
```

Fuente exacta del código base: docs/server.md del tag `1.30.0`
(https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/server.md,
líneas ~52-61 para stdio y ~119-140 para `registerTool`).

## 2. Gotchas de stdio

### stdout reservado / logging

Confirmado en la especificación oficial del protocolo (MCP spec, transporte
stdio):
https://modelcontextprotocol.io/specification/2025-06-18/basic/transports —
cita textual:

> "The server **MAY** write UTF-8 strings to its standard error (`stderr`) for
> logging purposes. Clients **MAY** capture, forward, or ignore this logging."
>
> "The server **MUST NOT** write anything to its `stdout` that is not a valid
> MCP message."

El README del SDK (tag 1.30.0) y docs/server.md corroboran indirectamente esto
al describir la comunicación como "over stdin/stdout using JSON-RPC" sin
mencionar stderr explícitamente en el propio SDK — la regla normativa vive en
la especificación del protocolo, no en el README del SDK TS. Para
`cheap-coder-mcp` esto implica: cualquier `console.log`/debug del proceso
worker o del propio servidor MCP debe ir a `process.stderr`, nunca a
`process.stdout`, o corromperá el stream JSON-RPC.

### isError vs throw

Documentado en docs/server.md del SDK (tag 1.30.0), sección "Error handling"
(https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/server.md):

> "To indicate that a tool call failed, set `isError: true` in the result. The
> content describes what went wrong."

con el patrón recomendado de capturar la excepción dentro del handler y
devolver `{ content: [...], isError: true }` en vez de dejar que la excepción
se propague sin capturar.

La especificación del protocolo (https://modelcontextprotocol.io/docs/concepts/tools
o equivalente en la versión más reciente del spec fetchada,
`/specification/2026-07-28/server/tools`) distingue dos mecanismos de error
formalmente:

1. **Protocol Errors** (JSON-RPC error estándar, código -32602 etc.): tool
   desconocida, request malformado, error de servidor. El modelo tiene poca
   capacidad de auto-corregirse con esto.
2. **Tool Execution Errors** (`isError: true` dentro de un `CallToolResult`
   válido): fallos de API, validación de input, lógica de negocio — pensados
   para que el LLM los lea y se auto-corrija/reintente.

Cita textual del spec:
> "Clients **SHOULD** provide tool execution errors to language models to
> enable self-correction."

Diferencia práctica para `cheap-coder-mcp`: si el handler de la tool lanza
(`throw`) una excepción no capturada, el SDK/transporte normalmente la
traduce en un error de protocolo JSON-RPC (visible para el cliente MCP como
fallo de invocación, no como contenido que el LLM pueda leer y reintentar
inteligentemente). Si en cambio se captura el error y se devuelve
`isError: true` con contenido descriptivo, Claude (el LLM) recibe el mensaje
como parte del resultado de la tool y puede decidir reintentar con otros
parámetros. **Recomendación derivada:** en los workers de `cheap-coder-mcp`
(subprocess Qwen/OpenRouter), envolver siempre la lógica en try/catch y
devolver `isError: true` en vez de dejar propagar excepciones, para que fallos
de OpenRouter (rate limit, timeout del subprocess, etc.) sean legibles y
accionables por el modelo orquestador.

### Timeout de tool calls en Claude Code (CRÍTICO)

Fuente primaria: https://code.claude.com/docs/en/mcp (la URL
`docs.claude.com/en/docs/claude-code/mcp` redirige 301 a esta). Contenido
verificado por fetch directo el 2026-08-15, citas textuales:

> "The per-server `timeout` is a hard wall-clock limit per tool call, and
> progress notifications from the server don't extend it. Values below 1000
> are ignored and fall through to `MCP_TOOL_TIMEOUT`, or to its default of
> about 28 hours when that variable is unset."

> "A tool call to an MCP server that sends no response and no progress
> notification for the idle window aborts with an error instead of waiting
> for the wall-clock limit. [...] The idle window defaults to five minutes for
> HTTP, SSE, WebSocket, and claude.ai connector servers, and to 30 minutes for
> stdio servers."

> "Set the `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` environment variable in
> milliseconds to change the idle window, or set it to `0` to disable the
> check."

> "An MCP tool call in the main conversation that is still running after two
> minutes moves to a background task instead of blocking the session. [...]
> Automatic backgrounding requires Claude Code v2.1.212 or later."

> "Set the `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` environment variable in
> milliseconds to change the threshold, or set it to `0` to turn automatic
> backgrounding off."

Resumen consolidado (todo verificado en la misma página primaria):

- **No hay un timeout fijo corto por defecto** para una tool call MCP en
  Claude Code: el límite de reloj (wall-clock) por defecto de
  `MCP_TOOL_TIMEOUT` es de **~28 horas** cuando no se define esa variable.
- Hay un **`timeout` por servidor**, configurable en la entrada del servidor
  en `.mcp.json` (en milisegundos, ej. `"timeout": 600000` = 10 min), que
  sobreescribe `MCP_TOOL_TIMEOUT` solo para ese servidor.
- Existe además un **timeout de inactividad ("idle timeout")**, separado del
  wall-clock: si el servidor no manda ni respuesta ni notificación de
  progreso durante la ventana de inactividad, la llamada se aborta. Para
  servidores **stdio** esa ventana por defecto es de **30 minutos**
  (configurable con `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`, en ms).
- Existe un **"auto-backgrounding"**: toda tool call MCP en la conversación
  principal que siga corriendo tras **2 minutos** pasa automáticamente a
  tarea en background (no bloquea la sesión); esto requiere Claude Code
  ≥v2.1.212 y es configurable con `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` (0 =
  desactivar). No aplica a llamadas desde subagentes, servidores IDE, ni modo
  no interactivo (salvo `CLAUDE_AUTO_BACKGROUND_TASKS=1`).
- Existe también `MCP_TIMEOUT` (variable separada de `MCP_TOOL_TIMEOUT`), que
  controla el timeout de **arranque/conexión** del servidor MCP (ej.
  `MCP_TIMEOUT=10000` = 10s de timeout de startup), **no** el de las tool
  calls individuales.

**Implicación directa para `cheap-coder-mcp`** (workers de 30s a 5 min): dado
que el wall-clock por defecto (~28h) es irrelevante como límite práctico, el
riesgo real de timeout en un uso interactivo normal viene del **idle
timeout de 30 min para stdio** (irrelevante si el worker manda progreso
periódico o responde dentro de esa ventana) y sobre todo del
**auto-backgrounding a los 2 minutos**: cualquier worker que tarde más de 2
minutos pasará a tarea en background automáticamente en vez de bloquear la
sesión — esto es un comportamiento normal y esperado del cliente (no un
fallo), pero el diseño de UX del MCP debe contemplar que Claude recibirá un
"task ID" en vez de la respuesta inmediata para llamadas >2 min.

Fuente citada de forma completa y verificada: página oficial
https://code.claude.com/docs/en/mcp (sección "Tips" y sub-secciones
"Automatic backgrounding of long tool calls" y el párrafo que sigue a los
Tips sobre `timeout`/`MCP_TOOL_TIMEOUT`/idle timeout).

### Progress notifications

**A nivel de protocolo/SDK TypeScript (confirmado con fuente primaria):**
docs/protocol.md del SDK, tag 1.30.0
(https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/protocol.md,
sección "Progress notifications"):

> "Long-running requests can report progress to the caller. The SDK handles
> `progressToken` assignment automatically when you provide an `onprogress`
> callback."

Lado cliente (para un cliente TS construido con este SDK, no necesariamente
Claude Code):

```typescript
const result = await client.callTool({ name: 'long-task', arguments: {} }, CallToolResultSchema, {
    onprogress: progress => {
        console.log(`${progress.progress}/${progress.total}: ${progress.message}`);
    },
    timeout: 30000,
    resetTimeoutOnProgress: true
});
```

Lado servidor (desde el handler de una tool):

```typescript
server.registerTool(
    'count',
    { description: 'Count to N with progress updates', inputSchema: { n: z.number() } },
    async ({ n }, extra) => {
        for (let i = 1; i <= n; i++) {
            if (extra._meta?.progressToken !== undefined) {
                await extra.sendNotification({
                    method: 'notifications/progress',
                    params: { progressToken: extra._meta.progressToken, progress: i, total: n, message: `Counting: ${i}/${n}` }
                });
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return { content: [{ type: 'text', text: `Counted to ${n}` }] };
    }
);
```

El mecanismo de protocolo subyacente (`progressToken` en `_meta`, mensajes
`notifications/progress`) está normado en el spec oficial:
https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/progress.

**Cruce con el hallazgo de la sección anterior (Claude Code):** la propia
documentación de Claude Code (https://code.claude.com/docs/en/mcp) declara
explícitamente que **las notificaciones de progreso NO extienden el
wall-clock timeout** ("progress notifications from the server don't extend
it"), pero **sí previenen el idle timeout** (la llamada solo aborta por
inactividad "if it sends no response and no progress notification for the
idle window"). Es decir: en Claude Code, enviar progreso periódico sirve para
evitar el corte por inactividad (30 min en stdio), pero no sirve para superar
el límite duro de `MCP_TOOL_TIMEOUT`/`timeout` por servidor, ni evita el
auto-backgrounding a los 2 minutos (que de todos modos no es un fallo, solo
mueve la llamada a background).

**No verificado:** si el cliente MCP interno de Claude Code está construido
sobre el mismo `@modelcontextprotocol/sdk` de TypeScript (usando literalmente
la opción `resetTimeoutOnProgress` mostrada arriba) o sobre una implementación
propia con lógica equivalente. La documentación pública de Claude Code no lo
especifica y no encontré el código fuente del cliente MCP de Claude Code
(closed source) para confirmarlo. Lo que sí está verificado, con cita textual
de la fuente primaria de Claude Code, es el comportamiento observable descrito
arriba (progreso no extiende wall-clock, sí previene idle-timeout).

## 3. Registro en Claude Code (`claude mcp add`)

Fuente primaria: https://code.claude.com/docs/en/mcp (redirect desde
https://docs.claude.com/en/docs/claude-code/mcp), consultada 2026-08-15.

Sintaxis para un servidor **stdio** local (caso de `cheap-coder-mcp`):

```bash
# Sintaxis básica
claude mcp add [options] <name> -- <command> [args...]

# Ejemplo real de la documentación (servidor Airtable)
claude mcp add --env AIRTABLE_API_KEY=YOUR_KEY --transport stdio airtable \
  -- npx -y airtable-mcp-server
```

Puntos clave citados textualmente de la doc:

- El separador `--` (doble guion) es obligatorio para stdio: separa las
  opciones propias de `claude mcp add` (`--transport`, `--env`, `--scope`) del
  comando y argumentos del servidor. Todo lo que sigue a `--` se pasa tal cual
  al proceso del servidor.
- `--env` acepta múltiples pares `KEY=value`; si el nombre del servidor va
  inmediatamente después de `--env`, la CLI lo interpreta como otro par y
  falla — hay que colocar al menos otra opción entre `--env` y el nombre del
  servidor.
- Scopes (flag `-s`/`--scope`), tabla textual de la doc:

  | Scope | Se carga en | Compartido con el equipo | Se guarda en |
  |---|---|---|---|
  | Local (`local`, default) | Solo el proyecto actual | No | `~/.claude.json` |
  | Project (`project`) | Solo el proyecto actual | Sí, vía control de versiones | `.mcp.json` en la raíz del proyecto |
  | User (`user`) | Todos los proyectos | No | `~/.claude.json` |

- **Precedencia** cuando el mismo nombre de servidor está definido en más de
  un lugar (cita textual): "1. Local scope 2. Project scope 3. User scope
  4. Plugin-provided servers 5. claude.ai connectors" — se usa la entrada
  completa de la fuente de mayor precedencia, sin merge de campos entre
  scopes.
- Variables de entorno: flag `-e`/`--env` (formato `KEY=value`, repetible).
  También soporta expansión `${VAR}` / `${VAR:-default}` dentro de
  `.mcp.json` en los campos `command`, `args`, `env`, `url`, `headers`.
- Transporte stdio: es el que corresponde por defecto a una entrada JSON sin
  campo `type`/`url` (o explícitamente con `--transport stdio`). Alternativas
  soportadas: `http` (recomendado para remoto), `sse` (deprecado), `ws`.

## 4. Registro en Codex CLI (`~/.codex/config.toml`)

**Discrepancia de versión detectada (verificada):** la tarea original indica
Codex CLI v0.91.0 instalado. Verificación directa en este entorno:

```
$ codex --version
codex-cli 0.145.0
$ npm view @openai/codex version
0.147.0
```

Es decir, la versión realmente instalada localmente (**0.145.0**) y la más
reciente publicada en npm (**0.147.0**, con pre-releases `0.148.0-alpha.x` ya
en curso) **no coinciden con v0.91.0** mencionada en el enunciado. No se
encontró ningún tag `rust-v0.91.0` ni `0.91.0` en
https://github.com/openai/codex/tags (búsqueda directa vía API de GitHub);
los tags más cercanos numéricamente son `rust-vrust-v0.93.0-alpha.23` y
`rust-vrust-v0.99.0-alpha.16`. **No pude verificar el formato de
`config.toml` específico para una hipotética v0.91.0** — esa versión parece
obsoleta/no localizable como release oficial en el repo o en npm a fecha de
esta investigación; el hallazgo de formato que sigue corresponde a la
documentación **actual** (correspondiente a las versiones 0.14x vigentes).

El README de https://github.com/openai/codex y el archivo
`docs/config.md` del repo (rama `main`, verificado por fetch directo) ya no
contienen la referencia completa inline: `docs/config.md` redirige a la
documentación externa oficial en `developers.openai.com/codex/*`, que a su
vez redirige (308) a `learn.chatgpt.com/docs/config-file/*` (dominio de
documentación de OpenAI). Cita literal de `docs/config.md`:

> "For a full configuration reference, see [this documentation](https://developers.openai.com/codex/config-reference)."

Contenido verificado en
https://developers.openai.com/codex/config-reference →
https://learn.chatgpt.com/docs/config-file/config-reference (redirect 308
confirmado, mismo dominio corporativo de OpenAI):

La sección de configuración de servidores MCP usa la clave
**`mcp_servers.<id>`**, con estos campos documentados textualmente:

- `mcp_servers.<id>.command` — "Launcher command for an MCP stdio server."
- `mcp_servers.<id>.args` — "Arguments passed to the MCP stdio server command."
- `mcp_servers.<id>.cwd` — "Working directory for the MCP stdio server process."
- `mcp_servers.<id>.env` — "Environment variables forwarded to the MCP stdio server."
- `mcp_servers.<id>.startup_timeout_sec` — "Override the default 10s startup timeout for an MCP server." (alias `startup_timeout_ms`, en milisegundos)
- `mcp_servers.<id>.tool_timeout_sec` — **"Override the default 60s per-tool timeout for an MCP server."**
- (HTTP) `mcp_servers.<id>.url`, `http_headers`, `bearer_token_env_var`
- `mcp_servers.<id>.enabled_tools` / `disabled_tools`

Ejemplo TOML verbatim de
https://learn.chatgpt.com/docs/config-file/config-sample:

```toml
[mcp_servers.docs]
command = "docs-server"
args = ["--port", "4000"]
env = { "API_KEY" = "value" }
env_vars = ["ANOTHER_SECRET"]
```

**Hallazgo crítico para `cheap-coder-mcp` en Codex:** el timeout por defecto
por tool (`tool_timeout_sec`) es de **solo 60 segundos**. Dado que los workers
de `cheap-coder-mcp` pueden tardar entre 30s y 5 minutos, **es obligatorio
fijar explícitamente `tool_timeout_sec` (o su equivalente en ms) por encima
de 300s** en la entrada `[mcp_servers.cheap-coder-mcp]` del `config.toml` de
Codex, o las llamadas más largas fallarán por timeout por defecto. Esto
contrasta con Claude Code, donde el default (`MCP_TOOL_TIMEOUT` sin definir)
es ~28h y no representa un riesgo práctico a esta escala.

**No verificado:** no encontré (ni en el repo ni en la documentación externa
enlazada) un CHANGELOG específico de Codex CLI que documente cuándo cambió el
formato de `mcp_servers.*` en `config.toml`, ni confirmación de que este
formato sea idéntico en v0.91.0 (versión mencionada en el enunciado pero no
localizable como release real). El archivo `CHANGELOG.md` del repo
(https://github.com/openai/codex/blob/main/CHANGELOG.md) solo redirige a la
página de releases de GitHub sin changelog estructurado por entradas de
configuración.

## Datos no verificados / incertidumbre

- Si el cliente MCP interno de Claude Code usa literalmente
  `@modelcontextprotocol/sdk` (TypeScript) con la opción
  `resetTimeoutOnProgress`, o una implementación propia equivalente. Claude
  Code es closed-source; solo se pudo verificar el comportamiento observable
  documentado (progreso no extiende wall-clock, sí evita idle-timeout).
- El formato exacto de `~/.codex/config.toml` para la versión Codex CLI
  v0.91.0 mencionada en el enunciado de la tarea: esa versión no aparece como
  tag ni release localizable en `github.com/openai/codex` ni en el historial
  de npm consultado (`@openai/codex`); lo verificado corresponde a la
  documentación vigente para las versiones actualmente instaladas/publicadas
  (0.145.0 local, 0.147.0 npm latest).
- No se encontró un ejemplo runnable de servidor **stdio** dentro de
  `src/examples/server/` en el tag `1.30.0` del SDK TypeScript (los ejemplos
  del repo se concentran en Streamable HTTP); el snippet de stdio de este
  documento proviene de `docs/server.md`, no de un archivo ejecutable del
  repo.
- No se verificó si Claude Code aplica el `resetTimeoutOnProgress`-equivalente
  también al idle-timeout de forma configurable por servidor, más allá de lo
  ya citado (`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` global).

## Fuentes

- https://www.npmjs.com/package/@modelcontextprotocol/sdk (versión latest, vía `npm view`)
- https://github.com/modelcontextprotocol/typescript-sdk (repo, listado de tags vía GitHub API)
- https://raw.githubusercontent.com/modelcontextprotocol/typescript-sdk/main/package.json
- https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/README.md
- https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/server.md
- https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/protocol.md
- https://github.com/modelcontextprotocol/typescript-sdk/blob/1.30.0/docs/faq.md
- https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
- https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/progress
- https://modelcontextprotocol.io/docs/concepts/tools (spec de tools, isError, error handling)
- https://code.claude.com/docs/en/mcp (destino del redirect 301 de https://docs.claude.com/en/docs/claude-code/mcp)
- https://github.com/openai/codex (README, `docs/config.md`, listado de tags/releases vía GitHub API)
- https://developers.openai.com/codex/config-reference (redirect 308 → learn.chatgpt.com)
- https://learn.chatgpt.com/docs/config-file/config-reference
- https://learn.chatgpt.com/docs/config-file/config-sample
- Context7 (`resolve-library-id` para `modelcontextprotocol/typescript-sdk`), usado como cruce de verificación de versión (confirma tracking de v1.29.0/v1.x del SDK)
- `npm view @modelcontextprotocol/sdk` / `npm view @openai/codex` (CLI local)
- `codex --version` (CLI local instalado, 0.145.0)

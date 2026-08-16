# Spike SEN-758: comparativa empírica de harness para qwen3-coder-next

**Tipo de documento:** evidencia comparativa de un spike técnico. **No es una
recomendación de producción ni código de producción.** El objetivo es dejar
constancia de lo que se observó al intentar correr `qwen/qwen3-coder-next`
(vía OpenRouter) como harness de agente de código bajo tres arneses
candidatos, con datos reales cuando se pudo obtenerlos, y documentado con la
misma honestidad cuando no se pudo.

Contendientes evaluados:

1. **Qwen Code CLI** (`@qwen-code/qwen-code`), headless vía `-p`, contra
   OpenRouter usando el patrón `OPENAI_API_KEY`/`OPENAI_BASE_URL`.
2. **pi CLI** (`@earendil-works/pi-coding-agent`) + extensión propia en
   TypeScript para presupuesto de turnos/tool-calls.
3. **pi SDK embebido**, vía `createAgentSession()` de la misma librería.

Este spike se ejecutó en dos pasadas. En la primera, el CLI `op` (1Password)
— única vía de credenciales autorizada en ese momento — dejó de responder
por completo a mitad de la ejecución, bloqueando toda corrida real de pi
CLI/SDK y de las Tasks B/C. Esa pasada dejó solo dos corridas reales de
Qwen Code Task A. En la segunda pasada, un cambio de política del
usuario reemplazó `op` por credenciales leídas de un `.env` local, lo que
desbloqueó el resto del spike: pi CLI y pi SDK se ejecutaron de verdad, se
corrieron las Tasks B/C para Qwen Code CLI y pi CLI, se investigó
empíricamente el pin de provider de OpenRouter para ambos CLIs, y se hizo
el cierre de costo real verificado. La única corrida que quedó fuera de
esa segunda pasada por límite de tiempo/esfuerzo de sesión (no por
bloqueo externo) fueron las Tasks B/C de pi SDK, corridas en una tercera
pasada (esta) — ver sección "3. pi SDK embebido" y Costo real — ver Limitaciones.

## Resumen de una línea

**Los tres contendientes llegaron a ejecutarse de verdad contra el repo
real de apotheca**, con dinero real gastado en OpenRouter. Task A
(explorar), Task B (implementar) y Task C (cutoff agresivo) se corrieron
con éxito en los tres contendientes — Qwen Code CLI y pi CLI en la segunda
pasada, pi SDK en una tercera pasada. El pin de provider de OpenRouter
(`provider.only`/`allow_fallbacks`) resultó **posible en ambos CLIs**, pero
en ninguno vía un flag simple de línea de comandos — en los dos casos hace
falta un archivo de configuración (`~/.pi/agent/models.json` para pi CLI,
`settings.json`/`modelProviders` para Qwen Code) — y se verificó
empíricamente en ambos, no solo por lectura de código.

## Qué se ejecutó de verdad, pasada por pasada

| Tarea | Qwen Code CLI | pi CLI | pi SDK |
|---|---|---|---|
| Task A (explorar, solo lectura) | Pasada 1: 2 corridas reales (capped + suplementaria). Pasada 2: re-corrida con `--json-schema` (2 intentos, ambos sin completar por presupuesto de tool-calls — ver más abajo) | **Pasada 2: ejecutado con éxito** (exit 0, 51s) | **Pasada 2: ejecutado con éxito** (exit 0, 65s) |
| Task B (implementar, worktree desechable) | **Pasada 2: ejecutado con éxito** (exit 0, 65s) | **Pasada 2: ejecutado con éxito** (exit 0, 45s) | **Pasada 3: ejecutado con éxito** (exit 0, 47s) |
| Task C (cutoff agresivo mid-implement) | **Pasada 2: ejecutado** (exit 55, worktree quedó roto — no typechequea) | **Pasada 2: ejecutado** (exit 0, worktree parcial pero typechequea limpio) | **Pasada 3: ejecutado** (exit 125, cutoff por presupuesto de tool-calls añadido ad hoc — ver narrativa; worktree parcial y typechequea limpio) |
| Pin de provider OpenRouter | **Pasada 2: investigado y confirmado empíricamente** vía `generationConfig.extra_body.provider` en `modelProviders` (`settings.json`) | **Pasada 2: investigado y confirmado empíricamente** vía `compat.openRouterRouting.only` en `modelOverrides` (`~/.pi/agent/models.json`) | No aplica (el pin es un mecanismo de los CLIs, no de la API del SDK — ver narrativa) |

Todos los worktrees desechables de apotheca creados en la segunda pasada
(`apotheca-spike-pi-b`, `apotheca-spike-pi-c`, `apotheca-spike-qwen-b`,
`apotheca-spike-qwen-c`, ramas `spike/harness-pi-b/-c` y
`spike/harness-qwen-b/-c`) y en la tercera pasada (`apotheca-spike-sdk-b`,
`apotheca-spike-sdk-c`, ramas `spike/harness-sdk-b/-c`) se eliminaron al
cierre de cada pasada con `git worktree remove --force` + `git branch -D`,
verificado con `git -C /Users/felixddhs/VSCODE/REPOS/apotheca worktree
list` (no aparece ningún `spike/harness-*` en el listado final). El árbol
principal de apotheca no fue tocado en ningún momento — todo el trabajo de
Task B/C ocurrió en
worktrees desechables bajo `$SCRATCH`.

## Instalación local (aislada, sin ensuciar global)

Ambos CLIs se instalaron con `npm install --prefix <scratch>/npm-prefix`
(no global). Los binarios quedaron como symlinks:

```
<scratch>/npm-prefix/bin/pi   -> ../lib/node_modules/@earendil-works/pi-coding-agent/dist/cli.js
<scratch>/npm-prefix/bin/qwen -> ../lib/node_modules/@qwen-code/qwen-code/cli-entry.js
```

El pi SDK se consumió importando `@earendil-works/pi-coding-agent`
directamente en un script `.mjs` (mismo paquete npm que el CLI). El import
ESM no respeta `NODE_PATH` por sí solo con `import()` dinámico, así que el
runner de esta pasada crea un symlink temporal
`spike/sdk/node_modules/@earendil-works -> <scratch>/npm-prefix/lib/node_modules/@earendil-works`
antes de invocar `node` y lo borra después — no queda commiteado (ver
`.gitignore`/verificación de artefactos).

## Narrativa por contendiente

### 1. Qwen Code CLI

**Task A — pasada 1 (dos corridas, capped + suplementaria):**

- Corrida capped (`--max-tool-calls 25`): `exit 55`, 23s, 0 bytes de
  stdout, stderr con `FatalBudgetExceededError` exacto
  (`tool-call budget of 25 exceeded; observed 26`). Corte limpio,
  identificable por exit code, pero sin ningún output aprovechable.
- Corrida suplementaria (`--max-tool-calls 60`): `exit 0`, 33s, 24 tool
  calls reales (`glob`×4, `list_directory`×2, `read_file`×18, 0 fallos),
  `502139` tokens de entrada con `447168` servidos desde caché (89%). El
  JSON final contiene contenido genuino de apotheca pero **no cumple el
  esquema pedido**: falta la clave `recommended_next_steps` — **FAIL de
  parseabilidad estricta** con prompt-only.

**Task A — pasada 2, re-corrida con `--json-schema` (para contrastar
contra el FAIL de arriba):**

Se generó `spike/prompts/task-a-schema.json` (JSON Schema real que
codifica exactamente la forma pedida: `summary`, `files_read`,
`important_symbols[]`, `findings`, `recommended_next_steps`) y se invocó
`qwen ... --json-schema "@spike/prompts/task-a-schema.json"`.

- Con `--max-tool-calls 25` (mismo cap que las otras corridas de Task A):
  `exit 55`, `FatalBudgetExceededError` (`observed 26`), 19s — **ni
  siquiera llegó a intentar emitir el `structured_output`** dentro del
  presupuesto estándar del spike.
- Se repitió con `--max-tool-calls 60`: **también** `exit 55`
  (`observed 61`), 66s — de nuevo sin llegar a `structured_output`.
- **Hallazgo real, aunque inconcluso:** para esta tarea de exploración
  concreta, `--json-schema` con qwen3-coder-next vía Qwen Code parece
  necesitar sustancialmente más tool-calls que el modo prompt-only (que sí
  completó, aunque con schema incumplido, en 24-26 llamadas). No se llegó
  a una corrida limpia de `--json-schema` dentro del presupuesto probado
  (hasta 60 tool calls) — se documenta como comparación abierta en vez de
  seguir subiendo el límite indefinidamente y gastando presupuesto del
  spike sin garantía de cierre.

**Task B — pasada 2 (worktree desechable `apotheca-spike-qwen-b`,
`--approval-mode yolo` porque en modo headless no hay quien apruebe
ediciones manualmente):**

- `exit 0`, 65s. Refactor mecánico correcto: `convex/inventory.ts`
  modificado (1 línea), `convex/production.ts` modificado (1 línea),
  `convex/claimTimeouts.ts` creado (nuevo archivo con la constante
  `COMMIT_CLAIM_STALE_MS` extraída). `pnpm typecheck` **pasó limpio**
  (cache hit, FULL TURBO).

**Task C — pasada 2 (cutoff agresivo: `--max-tool-calls 5`,
`--max-wall-time 60s`):**

- `exit 55` (`FatalBudgetExceededError`, exit code nativo de presupuesto
  excedido), 17s. Estado del worktree: **parcial y roto** — solo
  `convex/inventory.ts` tocado (1 inserción) y `convex/claimTimeouts.ts`
  creado, pero `production.ts` nunca llegó a tocarse. `pnpm typecheck`
  **falla**: `convex/inventory.ts(52,10): error TS2440: Import
  declaration conflicts with local declaration of
  'COMMIT_CLAIM_STALE_MS'` — el corte ocurrió justo después de añadir el
  `import` pero antes de borrar la declaración local duplicada. Es un
  estado de worktree genuinamente inconsistente, no solo incompleto.

**Hallazgo no resuelto (heredado de pasada 1) — catálogo de herramientas
anómalo:** el evento `system/init` de todas las corridas de Qwen Code
reporta una lista `tools`/`slash_commands`/`agents` que coincide con el
marketplace de skills de la sesión externa de Claude Code en la que corre
este spike, no con el toolset documentado de Qwen Code — pese a que el uso
*real* de herramientas (`glob`, `list_directory`, `read_file`, editor de
archivos en B/C) sí es consistente con Qwen Code genuino. Causa raíz no
identificada; no se investigó más en esta pasada por no afectar el
comportamiento real observado.

### 2. pi CLI

**Smoke test (`spike/out/smoke-pi-env.sh`):** primer intento real con
`.env` en vez de `op` — funcionó al primer intento: `exit 0`, respuesta
real "PONG", `cost.total: 0.00007884`, `provider: "openrouter"`,
`responseId: "gen-1786836966-9ifgiPoXW7aZhqsZl3A1"`. Esto confirma que el
bloqueo de pasada 1 era enteramente un problema de `op`, no de pi CLI: en
cuanto hay una vía de credenciales que funciona, pi CLI corre sin
fricción adicional (más allá de que, como ya se documentó en pasada 1,
**no hereda `OPENROUTER_API_KEY` automáticamente** para
`--provider openrouter` — hace falta `--api-key` explícito).

**Task A (`spike/pi/run-task-a-pi.sh`, `--tools read,grep,find,ls` +
extensión `budget-guard.ts`):**

- `exit 0`, 51s. Output real: `spike/out/task-a-pi.raw.json`, **NDJSON**
  (un objeto JSON por línea, 3320 líneas) — formato estructuralmente
  distinto al array único de Qwen Code (`--output-format json`).
  Distribución real de eventos: `message_update: 3174`,
  `tool_execution_start/end: 22` cada uno, `turn_end: 12`,
  `agent_start`/`agent_end`: **2 cada uno** (no 1 — oddity real, ver
  abajo), y un ciclo `compaction_start`/`compaction_end` (1 cada uno,
  compactación de contexto real a mitad de la corrida).
- **El mensaje final del asistente es un reporte Markdown de forma
  libre** ("🔹 CORE SCHEMA OVERVIEW", tablas de entidades, secciones de
  patrones arquitectónicos, etc.), **ignorando por completo** la
  instrucción "Devuelve EXCLUSIVAMENTE el siguiente JSON" del prompt.
  `JSON.parse()` sobre el texto final falla de inmediato
  (`Unexpected token 'B', "Based on t"... is not valid JSON`). **Veredicto:
  FAIL de parseabilidad, y más severo que el de Qwen Code** (que al menos
  emitió algo con forma de JSON casi completo; pi CLI en modo prompt-only
  no emitió JSON en absoluto).
- **Oddity real sin explicar del todo:** `agent_start`/`agent_end`
  aparecen 2 veces cada uno en la misma corrida (un solo proceso, una sola
  invocación `-p`). Coincide en el tiempo con el ciclo de
  `compaction_start`/`compaction_end`, lo que sugiere que la compactación
  de contexto reinicia internamente el ciclo de agente en pi CLI — no se
  confirmó leyendo el código fuente por tiempo, se documenta como
  observación de telemetría real, no como causa raíz certificada.

**Task B (`spike/pi/run-task-bc-pi.sh b`, worktree desechable
`apotheca-spike-pi-b`, `--tools read,bash,edit,write,grep,find,ls`):**

- `exit 0`, 45s. Mismo refactor mecánico correcto que Qwen Code:
  `convex/inventory.ts` y `convex/production.ts` modificados,
  `convex/claimTimeouts.ts` creado. `pnpm typecheck` **pasó limpio**.

**Task C (`spike/pi/run-task-bc-pi.sh c`, extensión con
`PI_SPIKE_MAX_TOOL_CALLS=5`):**

- `exit 0` (no un código de error — la extensión terminó el loop
  limpiamente con `{block:true, terminate:true}` cuando el `tool_call`
  índice 6 excedió el límite de 5), 19s. Estado del worktree: **parcial
  pero consistente** — solo `convex/inventory.ts` tocado (1 línea),
  `claimTimeouts.ts` creado, `production.ts` sin tocar. **`pnpm typecheck`
  pasó limpio** pese al corte a mitad de tarea (contraste directo con el
  Task C de Qwen Code, que dejó el worktree roto).
- **Contraste de exit codes real y relevante:** el cutoff nativo de Qwen
  Code (`--max-tool-calls`) sale con `exit 55` y no deja ningún artefacto
  en stdout; el cutoff de pi CLI vía extensión sale con `exit 0` y sí deja
  el estado final del worktree accesible. Quien construya sobre esto
  necesita tratar "exit 0" de pi CLI como *no equivalente* a "completó la
  tarea" — a diferencia de Qwen Code, donde el exit code sí distingue
  completado (0) de cortado por presupuesto (55).

### 3. pi SDK embebido

**Task A (`spike/sdk/run-sdk-task.mjs task-a /Users/felixddhs/VSCODE/REPOS/apotheca`):**

- `exit 0`, 65s (`durationMs: 63962`), **48 tool calls**, 19 turnos.
- `session.messages` finales, concatenados y parseados: **JSON válido,
  cumple el esquema exacto pedido** — las 5 claves requeridas
  (`summary`, `files_read`, `important_symbols`, `findings`,
  `recommended_next_steps`) presentes, sin texto extra, sin fences de
  markdown. **Único de los tres caminos de Task A de este spike
  (Qwen Code prompt-only, pi CLI prompt-only, pi SDK) que pasa
  parseabilidad estricta sin necesitar `--json-schema`.** Contenido real
  y creíble (resume Convex, 40+ tablas, ICG, Clerk, PIN cifrado, etc.),
  no genérico.
- Telemetría (`spike/out/task-a-sdk.telemetry.jsonl`) confirma
  `provider: "openrouter"` en cada `turn_end`, con costo y cache creciente
  por turno (última corrida de turno con `cacheRead: 58752` tokens de un
  total de `64646`).
- **Hipótesis, no confirmada, sobre por qué el SDK cumplió el esquema y
  ambos CLIs no:** el SDK entrega el prompt directamente vía
  `session.prompt()` sin la capa de system-prompt/formato de chat-loop que
  cada CLI añade por su cuenta (Qwen Code y pi CLI llevan su propio
  system prompt de "coding assistant" no editable por completo desde
  fuera). No se instrumentó para verificar esto con certeza — se deja como
  hallazgo con hipótesis abierta, no como conclusión cerrada.

**Task B (pasada 3, `spike/sdk/run-sdk-task.mjs task-b <worktree
apotheca-spike-sdk-b>`, `tools: ["read","bash","edit","write","grep","find","ls"]`):**

- `exit 0`, 47s (`durationMs: 45962`), **9 tool calls**, 9 turnos. Mismo
  refactor mecánico correcto que ambos CLIs: `convex/inventory.ts` y
  `convex/production.ts` modificados (1 línea cada uno), `convex/claimTimeouts.ts`
  creado con la constante extraída. `pnpm typecheck` **pasó limpio** (cache
  hit, FULL TURBO). `git diff --stat`: `2 files changed, 2 insertions(+),
  2 deletions(-)`, más el archivo nuevo sin trackear.
- El `finalText` del SDK narra el proceso en texto libre (no vuelve a
  emitir el JSON estructurado de Task A — la Task B no lo pide), coherente
  con las ediciones reales aplicadas.

**Task C (pasada 3, cutoff agresivo, `spike/sdk/run-sdk-task.mjs task-c
<worktree apotheca-spike-sdk-c>`):**

- **Desviación real del plan, documentada aquí sin maquillar:** el
  mecanismo de cutoff que `run-sdk-task.mjs` ya tenía implementado antes de
  esta pasada era únicamente wall-time (`WALL_TIMEOUT_MS = 60_000` para
  `task-c`, vía `session.abort()` en un `setTimeout`) — **no** existía
  ningún cutoff por conteo de tool-calls. La primera corrida real con ese
  único mecanismo **no cortó nada**: la tarea completa (los mismos 3
  archivos que Task B) terminó en 34s, por debajo del wall-timeout de 60s
  — `exit 0`, sin ningún corte observable. Esto en sí es un dato real: a
  diferencia de los CLIs (que necesitaron un cap explícito de tool-calls
  porque su wall-timeout de 60s tampoco los hubiera cortado con margen
  amplio), el SDK es lo bastante rápido en esta tarea concreta que un
  cutoff de 60s de wall-time, sin más, no garantiza observar un estado a
  medio terminar.
- Para poder ejercitar de verdad el rubro "estado del worktree tras un
  cutoff agresivo" (el objetivo explícito de Task C), se añadió a
  `run-sdk-task.mjs` un segundo mecanismo — cutoff por conteo de
  tool-calls (`MAX_TOOL_CALLS = 5` para `task-c`, que llama
  `session.abort()` desde el callback de `tool_execution_start` en cuanto
  se alcanza el límite) — equivalente a `--max-tool-calls 5` de Qwen Code
  y `PI_SPIKE_MAX_TOOL_CALLS=5` de pi CLI. Se documenta explícitamente
  como una extensión del script hecha en esta pasada, no como algo que ya
  existiera. El exit code también se ajustó para distinguir las tres
  causas de terminación: `0` completado, `124` cortado por wall-timeout,
  `125` cortado por presupuesto de tool-calls (nuevo).
- Con el cutoff de 5 tool-calls: `exit 125`, 13s (`durationMs: 12235`),
  **5 tool calls exactos** (`read`, `read`, `write`, `edit`, `read`).
  Telemetría (`spike/out/task-c-sdk.telemetry.jsonl`) muestra la secuencia
  completa: dos lecturas iniciales, un `write` que creó
  `convex/claimTimeouts.ts` (contenido correcto: exactamente
  `export const COMMIT_CLAIM_STALE_MS = 5 * 60 * 1000;`), un `edit`
  dirigido a `convex/inventory.ts` que **no llegó a aplicarse** (el
  `finalText` muestra al modelo iniciando el intento de edición y luego,
  en el siguiente turno, decidiendo "Let me read the beginning of the file
  more carefully to get the exact text" — es decir, el `edit` probablemente
  falló por no-match de `old_string` y el modelo estaba re-leyendo el
  archivo para reintentar cuando llegó el corte en el 5º tool call), y ese
  5º `read` nunca llegó a producir una segunda edición.
- **Estado real del worktree tras el corte:** `git status --porcelain`
  muestra **solo** `convex/claimTimeouts.ts` como archivo nuevo sin
  trackear — `convex/inventory.ts` y `convex/production.ts` quedaron
  **completamente sin tocar** (`git diff --stat` vacío). `pnpm typecheck`
  **pasó limpio** — trivialmente, porque no se aplicó ningún cambio a
  archivos existentes que pudiera romper algo; el único archivo nuevo es
  código válido y sin usar en ningún otro lado todavía.
- **Veredicto del rubro para pi SDK:** el corte dejó el worktree
  **consistente** (typechequea), igual que pi CLI y a diferencia de Qwen
  Code — pero es un caso incluso más benigno que el de pi CLI: pi SDK no
  llegó a tocar ningún archivo existente (0 imports añadidos, 0 líneas
  modificadas), solo creó el archivo nuevo y falló al aplicar la primera
  edición real. El estado es "consistente" casi por trivialidad (no hubo
  edición aplicada que pudiera desincronizar los archivos), no porque el
  SDK haya aplicado un subconjunto coherente de cambios como sí hizo pi
  CLI (que sí llegó a modificar `convex/inventory.ts` con éxito antes del
  corte). Es una distinción real entre "consistente por poco progreso
  aplicado" (SDK) y "consistente con progreso real aplicado" (pi CLI).

### 4. Pin de provider de OpenRouter (`provider.only`/`allow_fallbacks`)

Punto de partida: `GET /api/v1/models/qwen/qwen3-coder-next/endpoints`
devuelve **4 providers reales** sirviendo el modelo: `Parasail`,
`StreamLake`, `Novita`, `Alibaba`. El ruteo por defecto (sin ningún pin)
sirvió, en al menos una corrida real de pi CLI, vía **Parasail**
(confirmado consultando `GET /api/v1/generation?id=<responseId real>`,
que devolvió `"provider_name": "Parasail"`).

**pi CLI — mecanismo confirmado:** `~/.pi/agent/models.json` soporta
`providers.openrouter.modelOverrides.<model-id>.compat.openRouterRouting.only:
[...]` — un campo **nativo y documentado** (`docs/models.md` del propio
paquete instalado) pensado exactamente para esto, además del mecanismo
genérico `samplingParams` (`Record<string, unknown>` mezclado
verbatim en el body de la petición vía `Object.assign(params,
options.samplingParams)`, confirmado leyendo
`api/openai-completions.js:704-705` del paquete `pi-ai` instalado). **No
existe un flag de CLI** para esto — solo vía el archivo de config, que se
recarga automáticamente sin reiniciar. Se verificó empíricamente de punta
a punta: se creó un `models.json` temporal pineando
`qwen/qwen3-coder-next` a `streamlake` con `only: ["streamlake"]`, se
corrió un smoke test (`-p "Reply with exactly: PONG"`), y
`GET /api/v1/generation?id=gen-1786837396-E4LdwvIFgcCKcyp7cEiu` devolvió
`"provider_name": "StreamLake"` — confirmación directa de que el pin fue
honrado por la API real, no solo aceptado sintácticamente. El archivo de
prueba se eliminó al terminar (no existía un `~/.pi/agent/models.json`
real de usuario antes de la prueba, así que no hubo nada que restaurar).
**Efecto secundario real descubierto:** un primer intento de pin sin fijar
también `maxTokens`/`contextWindow` en el `modelOverride` produjo un error
400 real de OpenRouter (`"maximum context length is 256000 tokens...
requested about 258054 tokens... 257519 in the output"`) — pinear un
provider built-in vía `modelOverrides` con solo `compat` seteado parece
perder el `maxTokens` efectivo por defecto del modelo base, al menos en
esta configuración, generando una petición con un `max_tokens` implícito
enorme. Es un footgun real y reproducible, no solo una hipótesis.

**Qwen Code CLI — mecanismo confirmado:** `settings.json`
(`~/.qwen/settings.json`, `.qwen/settings.json` de proyecto, o
`$QWEN_HOME/settings.json`) soporta
`modelProviders.openai[].generationConfig.extra_body`, documentado
explícitamente como "solo soportado para providers OpenAI-compatibles
(`openai`, `qwen-oauth`)" — un passthrough genérico de campos extra al
body de la petición, no un mecanismo con nombre propio para OpenRouter
como el de pi CLI. **Tampoco existe un flag de CLI**: el patrón
`OPENAI_API_KEY`/`OPENAI_BASE_URL` usado en el resto de este spike (auth
tipo `openai` sin entrada en `modelProviders`) **no aplica
`generationConfig`** — hace falta declarar el modelo explícitamente bajo
`modelProviders.openai` para que el `extra_body` se aplique. Se verificó
empíricamente con `QWEN_HOME` apuntando a un directorio temporal aislado
(sin tocar `~/.qwen` real) y `extra_body.provider.only:
["definitely-not-a-real-provider-xyz"]` — un valor deliberadamente
inválido para verificar sin gastar tokens de generación real: la API
respondió `404` con
`"No allowed providers are available for the selected model. Providers
serving qwen/qwen3-coder-next-2025-02-03: parasail, streamlake, novita,
alibaba, but your request's provider.only preference permits only:
definitely-not-a-real-provider-xyz."` — confirmación directa (y casi
gratis: `usage: {input_tokens: 0, output_tokens: 0}`, el request murió
antes de generar nada) de que `extra_body.provider` llegó intacto a
OpenRouter y fue aplicado.

**Asimetría de verificación entre ambos CLIs:** pi CLI expone
`responseId` (un generation id de OpenRouter, ej.
`gen-1786837396-E4LdwvIFgcCKcyp7cEiu`) en los eventos `message_end`/
`turn_end`, consultable en `/api/v1/generation?id=...` para confirmar
retroactivamente qué provider sirvió una corrida ya hecha. **El JSON de
salida de Qwen Code no expone ningún id de generación/respuesta/request**
(confirmado con un grep exhaustivo sobre `task-a-qwen-supp.raw.json`: cero
coincidencias de `responseId`/`request_id`/`generationId` en cualquier
forma de casing) — por eso la verificación del pin en Qwen Code tuvo que
hacerse de forma indirecta (provocando un 404 con un provider inválido)
en vez de confirmarse directamente contra `/generation?id=` como con pi
CLI. Esto es en sí un hallazgo relevante para el rubro de "costo/provider
servido": con Qwen Code **no hay forma, desde su propio output, de saber
qué provider real sirvió una corrida ya completada**.

## Rubro comparativo

| Criterio | Qwen Code CLI | pi CLI | pi SDK |
|---|---|---|---|
| 1. Fidelidad de tool-calling con qwen3-coder-next | Confirmada real en Task A (24 tool calls genuinas) y Task B/C (edits reales, mecánicos, correctos) | Confirmada real en Task A (22 tool calls), Task B (edits reales correctos) y Task C (5 tool calls antes del corte) | Confirmada real en Task A (48 tool calls), Task B (9 tool calls, edits reales correctos) y Task C (5 tool calls antes del corte, 1 `edit` fallido incluido) |
| 2. Parseabilidad del output | **FAIL** con prompt-only (falta `recommended_next_steps`); con `--json-schema` no se llegó a completar dentro del presupuesto probado (25 y 60 tool calls, ambos exit 55) | **FAIL severo**: modo prompt-only en `--mode json` NDJSON devuelve Markdown libre, no JSON en absoluto | **PASS**: JSON válido, esquema exacto cumplido, sin `--json-schema` ni ningún modo forzado — único PASS del spike |
| 3. Respeto de límites / exit codes reales | `--max-tool-calls`: exit 55, `FatalBudgetExceededError` exacto, sin output parcial en stdout (confirmado en Task A y Task C) | Extensión `budget-guard.ts`: corte limpio con `{block:true, terminate:true}`, **exit 0** (no distingue "completó" de "cortado" por exit code — hay que mirar telemetría/estado del worktree) | `session.abort()` vía timeout externo distingue exit `124` (wall-timeout); se añadió en esta pasada un segundo mecanismo por conteo de tool-calls que sale con exit `125` — **el único de los tres contendientes cuyo exit code diferencia tres causas de fin** (`0` completado, `124` timeout, `125` presupuesto de tool-calls), aunque el segundo mecanismo no venía de fábrica en el script (ver narrativa) |
| 4. Estado del worktree tras cutoff (Task C) | **Roto**: `pnpm typecheck` falla (`TS2440`, import duplicado, cambio a medio aplicar) | **Consistente**: `pnpm typecheck` pasa limpio pese al corte a mitad de tarea, con progreso real aplicado (1 archivo modificado + 1 creado) | **Consistente**: `pnpm typecheck` pasa limpio, pero con progreso casi nulo aplicado (solo el archivo nuevo; el primer intento de editar un archivo existente falló y nunca se reintentó antes del corte) |
| 5. Cold-start y duración total | Task A: 23s (capped) / 33s (suplementaria). Task B: 65s. Task C: 17s | Task A: 51s. Task B: 45s. Task C: 19s | Task A: 65s (48 tool calls). Task B: 47s (9 tool calls). Task C: 13s (5 tool calls, cortado) |
| 6. Costo / provider servido / cache | Provider real servido **no determinable** desde el propio output (sin generation id expuesto); caching real confirmado (89% de tokens de entrada desde caché en la corrida suplementaria de Task A) | Provider real servido **sí determinable** vía `responseId` + `/generation?id=` (confirmado Parasail por defecto, StreamLake bajo pin); pin de provider confirmado funcional vía `modelOverrides` | Provider confirmado `openrouter` en telemetría de las 3 tasks; cache creciente turno a turno visible en `usage.cacheRead` (Task B: crece de 0 a 38080 tokens en 9 turnos; Task C: llega a 36448 en 4 turnos antes del corte, el turno final del abort reporta `usage` en cero) |
| 7. Pin de provider OpenRouter | Posible vía `modelProviders` + `generationConfig.extra_body.provider` en `settings.json`/`QWEN_HOME`; **no vía CLI flag**; verificado empíricamente (404 con provider inválido) | Posible vía `modelOverrides.<id>.compat.openRouterRouting.only` en `~/.pi/agent/models.json`; **no vía CLI flag**; verificado empíricamente de punta a punta (pin a StreamLake confirmado vía `/generation?id=`) | No aplica directamente (el pin es de los CLIs/config de modelos, no de la superficie del SDK evaluada en este spike) |
| 8. Líneas de wrapper/extension/script escritas | 0 líneas de wrapper de negocio (flags nativos); ~15 líneas de script bash de invocación por tarea | ~90 líneas de extensión (`budget-guard.ts`) + ~130 líneas de scripts de invocación (Task A + Task B/C) | ~168 líneas de script SDK (`run-sdk-task.mjs`, incluye ~15 líneas añadidas en esta pasada solo para el cutoff por tool-calls de Task C, que ningún CLI necesitó escribir a mano porque venía nativo) + ~60 líneas de script bash de invocación por tarea (worktree + `pnpm install` + symlink temporal) |

## Hallazgos que cambian la decisión

- **El único camino que cumplió el esquema JSON exacto sin ningún modo
  forzado fue pi SDK.** Ambos CLIs (Qwen Code prompt-only, pi CLI
  prompt-only) fallaron parseabilidad estricta de formas distintas y con
  distinta severidad: Qwen Code casi lo logra (falta una clave), pi CLI lo
  ignora por completo (Markdown libre). Para consumo 100% programático sin
  parseo tolerante a fallos, esto es el hallazgo más accionable del spike.
- **El exit code de un cutoff por presupuesto NO significa lo mismo entre
  los tres contendientes.** Qwen Code: `exit 55` = cortado, `exit 0` =
  completado — distinción limpia y nativa. pi CLI con `budget-guard.ts`:
  `exit 0` en ambos casos — quien construya sobre esto tiene que
  instrumentar su propia señal de "¿se cortó o completó?" (la extensión ya
  loguea esto en telemetría JSONL, pero el exit code del proceso no lo
  refleja). pi SDK: el script original solo distinguía `124` (wall-timeout)
  de `0` (completado) — y **no venía con ningún cutoff por tool-calls de
  fábrica**; hubo que añadirlo en esta pasada (`exit 125` nuevo) porque el
  wall-timeout de 60s por sí solo no cortó la Task C real (terminó en 34s).
  De los tres, solo Qwen Code trae esta distinción lista para usar sin
  escribir código adicional.
- **El estado del worktree tras un cutoff agresivo también difiere
  materialmente entre los tres.** Qwen Code dejó un `import` duplicado que
  rompe `tsc --noEmit` — **roto**. pi CLI, con el mismo prompt y una tarea
  equivalente, dejó un subconjunto más chico de cambios pero **consistente**
  (sigue typechequeando), con progreso real aplicado (`inventory.ts`
  modificado + archivo nuevo). pi SDK también quedó **consistente**, pero
  por un motivo distinto: en el corte a los 5 tool calls, el único intento
  de editar un archivo existente (`edit` sobre `convex/inventory.ts`)
  **falló** (no-match de `old_string`) y el modelo estaba re-leyendo el
  archivo para reintentar cuando llegó el corte — así que lo único que
  quedó en el worktree fue el archivo nuevo sin usar, cero archivos
  existentes tocados. Es evidencia real, no solo teórica, de que "cuánto se
  corta", "en qué estado queda el código" y "cuánto progreso real se logró
  aplicar antes del corte" son ejes independientes — un worktree puede
  quedar "consistente" tanto por haber aplicado un subconjunto coherente de
  cambios (pi CLI) como por casi no haber aplicado ningún cambio real
  (pi SDK en esta corrida).
- **El pin de provider de OpenRouter es posible en ambos CLIs, pero en
  ningún caso vía flag de CLI** — en los dos casos hace falta un archivo
  de configuración adicional (`~/.pi/agent/models.json` o
  `settings.json`/`QWEN_HOME`). pi CLI tiene un mecanismo con nombre
  propio pensado para esto (`compat.openRouterRouting`); Qwen Code usa un
  passthrough genérico (`extra_body`) que funciona porque OpenRouter es
  OpenAI-compatible, no porque Qwen Code conozca el concepto de "provider
  de OpenRouter". Ambos se verificaron de punta a punta contra la API
  real, no solo leyendo documentación.
- **Solo pi CLI permite verificar retroactivamente qué provider sirvió una
  corrida ya hecha** (vía `responseId` + `/generation?id=`). El output de
  Qwen Code no expone ningún id de generación/request — para saber qué
  provider sirvió una corrida de Qwen Code hay que provocar un error
  deliberado con un pin inválido (como se hizo en este spike) o confiar en
  el dashboard de OpenRouter, no en el propio output del CLI.
- **El caching de OpenRouter/el proveedor sigue siendo sustancial y
  consistente entre contendientes**: 89% de tokens de entrada desde caché
  en Qwen Code (Task A suplementaria, pasada 1), y crecimiento visible de
  `cacheRead` turno a turno en la telemetría real de pi SDK (pasada 2).
- **Un cutoff de solo wall-time puede no cortar nada, si la tarea es
  suficientemente rápida.** Este es un hallazgo nuevo real de la tercera
  pasada: la primera corrida de Task C de pi SDK, usando únicamente el
  `session.abort()` por `WALL_TIMEOUT_MS = 60_000` que el script ya traía,
  **no cortó la tarea** — el modelo completó Task B/C entera en 34s, muy
  por debajo del límite. Los CLIs de este spike nunca dependieron solo de
  wall-time para Task C (usaron `--max-tool-calls 5` /
  `PI_SPIKE_MAX_TOOL_CALLS=5` explícitamente), así que este spike no había
  expuesto antes esta brecha. Quien construya un cutoff "agresivo" sobre
  pi SDK usando solo `session.abort()` por timer, sin un límite de
  tool-calls o turnos, corre el riesgo real de que el cutoff nunca se
  active para tareas rápidas — el mecanismo de tool-calls tuvo que
  añadirse ad hoc en esta pasada para poder ejercitar el rubro.
- **`--json-schema` de Qwen Code no es gratis en tool-calls.** En esta
  tarea de exploración concreta, ni con 25 ni con 60 tool calls de
  presupuesto se llegó a una corrida completa con `--json-schema` — el
  modo prompt-only sí completó en 24-26. No se puede concluir que
  `--json-schema` resuelva el FAIL de parseabilidad sin gastar
  sustancialmente más presupuesto de tool-calls que el modo libre; queda
  como comparación abierta, no cerrada.
- **pi CLI no hereda `OPENROUTER_API_KEY` automáticamente** para
  `--provider openrouter` (a diferencia de Qwen Code con
  `OPENAI_API_KEY`/`OPENAI_BASE_URL`) — hace falta `--api-key` explícito.
  Dato pequeño, confirmado en ambas pasadas, relevante para cualquier
  wrapper de producción.

## Limitaciones (honestas, sin maquillar)

1. **El cutoff de Task C de pi SDK necesitó una extensión del script no
   prevista originalmente.** `run-sdk-task.mjs` solo traía cutoff por
   wall-time; la primera corrida real con ese único mecanismo no cortó
   nada (la tarea completó en 34s, por debajo del timeout de 60s). Se
   añadió en esta pasada un cutoff por conteo de tool-calls
   (`MAX_TOOL_CALLS = 5`, exit code `125` nuevo) para poder ejercitar de
   verdad el rubro "estado del worktree tras cutoff" — ver narrativa de
   "3. pi SDK embebido" y el hallazgo correspondiente. Esto significa que
   el dato de Task C de pi SDK no viene de "el mismo mecanismo nativo que
   ya traía el script", a diferencia de como se documentó originalmente
   que ocurriría — es una desviación real y documentada del plan inicial,
   no un bloqueo sin resolver.
2. **`--json-schema` de Qwen Code nunca completó dentro del presupuesto de
   tool-calls probado** (25 y 60). No se puede afirmar con evidencia
   directa que resuelva el FAIL de parseabilidad de la corrida
   prompt-only — solo que, si lo resuelve, cuesta sustancialmente más
   tool-calls para esta tarea concreta. No se subió el límite más allá de
   60 para no seguir gastando presupuesto del spike en una corrida sin
   garantía de cierre.
3. **La anomalía del catálogo de herramientas en `system/init` de Qwen
   Code (heredada de pasada 1) sigue sin causa raíz identificada.** No se
   investigó más en esta pasada por no afectar el comportamiento real
   observado del agente (el uso real de tools sí es consistente con Qwen
   Code genuino).
4. **El pin de provider se verificó con smoke tests baratos
   (`"Reply with exactly: PONG"` y un 404 deliberado), no dentro de una
   corrida completa de Task A/B/C.** No se re-corrió ninguna Task A/B/C
   completa con el pin activo — el objetivo de esta parte del spike era
   confirmar que el mecanismo existe y es honrado por la API real, no
   medir su efecto en calidad/latencia/costo de una tarea completa.
5. **El `models.json` temporal de pi CLI y el `settings.json` temporal de
   Qwen Code se crearon y borraron en directorios de prueba aislados**
   (el primero tocó brevemente `~/.pi/agent/models.json`, que no existía
   antes y se restauró a ese estado —no existente— al terminar; el
   segundo usó `QWEN_HOME` apuntando a un directorio de scratch, sin tocar
   nunca `~/.qwen` real). Documentado explícitamente para que quede claro
   que no quedó configuración de usuario alterada por este spike.
6. **El "hallazgo abierto" del catálogo de tools de Qwen Code y la
   hipótesis sobre por qué pi SDK cumplió el esquema y los CLIs no** son,
   ambos, observaciones documentadas sin confirmación de causa raíz — se
   marcan explícitamente como hipótesis, no como conclusiones cerradas.

## Costo real (verificado, las tres pasadas)

- Baseline al inicio de esta segunda pasada (confirmado con
  `curl https://openrouter.ai/api/v1/key`, corregido por el coordinador
  tras el cambio de política de credenciales): **usage = $0.09749904**
  de un límite de $10.
- Cierre verificado al final de esta segunda pasada (misma consulta,
  ejecutada al terminar todo el trabajo real de esta pasada): **usage =
  $0.60556678**.
- **Costo real de esta segunda pasada: $0.50806774** (`0.60556678 -
  0.09749904`), cubriendo: smoke test de pi CLI, Task A de pi CLI y pi
  SDK, Task B/C de pi CLI y Qwen Code CLI (con sus `pnpm install`
  correspondientes, que no consumen tokens de modelo pero sí tiempo), dos
  intentos de `--json-schema` de Qwen Code, y toda la investigación
  empírica del pin de provider (incluyendo el smoke test pineado a
  StreamLake y el 404 deliberado de Qwen Code, este último casi gratis).
- Baseline al inicio de esta **tercera pasada** (Task B/C de pi SDK,
  confirmado con la misma consulta `curl https://openrouter.ai/api/v1/key`
  al arrancar esta pasada): **usage = $0.60556678** — coincide exactamente
  con el cierre verificado de la segunda pasada, confirmando que no hubo
  gasto entre pasadas.
- Cierre verificado al final de esta tercera pasada (misma consulta,
  ejecutada tras Task B, Task C —incluida la re-corrida con el cutoff por
  tool-calls— y la limpieza): **usage = $0.66026306**.
- **Costo real de esta tercera pasada: $0.05469628** (`0.66026306 -
  0.60556678`), cubriendo: `pnpm install` × 3 (worktrees B, primera C
  descartada, segunda C), Task B completa (9 tool calls) y las dos
  corridas de Task C (la primera sin cortar de verdad, completó la tarea
  entera en 34s; la segunda con el cutoff de 5 tool-calls añadido).
- Muy por debajo tanto del umbral de aviso ($2.50) como del límite duro
  ($3) del spike — quedó margen amplio sin usar en las tres pasadas
  combinadas (**usage acumulado final: $0.66026306** de $10 de límite).
- Verificado con un grep sobre todo `spike/` (prefijo real de la key y
  patrón genérico `sk-or-v1`) antes del commit: **la key no aparece en
  ningún artefacto**.

## Artefactos entregados

```
spike/
├── prompts/
│   ├── task-a-explore.txt        # prompt idéntico usado en los 3 contendientes
│   ├── task-a-schema.json        # JSON Schema real usado en el re-run --json-schema de Qwen Code
│   └── task-b-implement.txt      # prompt idéntico para Task B/C
├── pi-extension/
│   └── budget-guard.ts           # extensión pi: presupuesto de turnos/tool-calls + telemetría JSONL
├── pi/
│   ├── run-task-a-pi.sh          # Task A pi CLI — ejecutado con éxito
│   └── run-task-bc-pi.sh <b|c>   # Task B/C pi CLI — ambos ejecutados con éxito
├── qwen/
│   ├── run-task-bc-qwen.sh <b|c>       # Task B/C Qwen Code — ambos ejecutados
│   └── run-task-a-qwen-schema.sh       # re-run Task A con --json-schema — ejecutado (sin completar)
├── sdk/
│   ├── run-sdk-task.mjs           # Task A/B/C pi SDK — las 3 ejecutadas con éxito (Task C con cutoff por tool-calls añadido en pasada 3)
│   └── run-sdk-task-bc.sh <b|c>   # Task B/C pi SDK, pasada 3 — worktree desechable + symlink temporal + typecheck
├── parsers/
│   └── parse-qwen-output.mjs     # parser real, ejecutado contra las corridas de Qwen Code
└── out/
    ├── run-task-a-qwen.sh / run-task-a-qwen-supp.sh        # Task A Qwen Code, pasada 1
    ├── task-a-qwen.raw.json (0 bytes) / .stderr.log / .meta.txt   # corrida capped, pasada 1
    ├── task-a-qwen-supp.raw.json / .stderr.log / .meta.txt        # corrida suplementaria, pasada 1
    ├── task-a-qwen-schema.raw.json (vacío) / .stderr.log / .meta.txt  # re-run --json-schema, pasada 2
    ├── task-a-pi.raw.json / .stderr.log / .meta.txt / .telemetry.jsonl   # Task A pi CLI, pasada 2
    ├── task-a-sdk.raw.json / .stderr.log / .meta.txt / .telemetry.jsonl # Task A pi SDK, pasada 2
    ├── task-b-pi.* / task-c-pi.*         # Task B/C pi CLI: raw, stderr, meta, git-status, git-diffstat, typecheck.log
    ├── task-b-qwen.* / task-c-qwen.*     # Task B/C Qwen Code: mismos artefactos
    ├── task-b-sdk.* / task-c-sdk.*       # Task B/C pi SDK, pasada 3: raw, stderr, meta, telemetry, git-status, git-diffstat, typecheck.log
    ├── check-balance-env.sh / check-generation.sh   # consultas reales a /api/v1/key y /api/v1/generation
    └── smoke-*.sh                # scripts de diagnóstico (anomalía de catálogo, smoke tests con .env)
```

Ningún archivo de `spike/` contiene la API key en texto plano; todos la
obtienen exclusivamente vía
`set -a; source /Users/felixddhs/VSCODE/REPOS/cheap-coder-mcp/.env; set +a`
en tiempo de ejecución y la pasan solo por entorno a los subprocesos —
verificado con grep antes del commit (ver sección de Costo).

## Addendum 2026-08-15 (post-spike, verificación para SEN-750)

**Corrección al rubro "Pin de provider" para pi SDK.** Este documento
afirma más arriba ("Qué se ejecutó de verdad" y rubro comparativo, criterio
7) que el pin de provider "No aplica" al SDK por ser un mecanismo de los
CLIs. Eso es **incorrecto** para la versión evaluada
(`@earendil-works/pi-coding-agent` **0.84.2**): el pin es un campo tipado
de primera clase del objeto `Model` — `model.compat.openRouterRouting`
(tipo `OpenRouterRouting`, con `order`/`only`/`allow_fallbacks`/…) — y
`createAgentSession({ model })` acepta ese objeto verbatim;
`pi-ai/dist/api/openai-completions.js:687-690` lo emite como
`params.provider` en el body a OpenRouter. El script del spike
(`spike/sdk/run-sdk-task.mjs`) pasaba el modelo del registry sin `compat`
extra — por eso ninguna corrida del SDK quedó pineada, pero el mecanismo
existe. El footgun de `maxTokens`/`contextWindow` documentado para el pin
vía `models.json` del CLI **no aplica** al camino programático (el spread
`{...base, compat: {...}}` conserva todos los campos). Caveat real: si no
se pasa `model` explícito y la sesión se restaura, el SDK re-resuelve el
modelo desde el registry y el routing se pierde — pasar siempre `model`
explícito (o re-aplicar con `session.setModel`). Verificación completa con
rutas de archivo exactas en el comentario de resolución de SEN-750.

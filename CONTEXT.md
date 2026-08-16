# CONTEXT.md — glosario de cheap-coder-mcp

Vocabulario canónico del dominio. Solo términos; sin detalles de implementación.

## Términos

**Orquestador** — el agente premium (Claude Code o Codex) que delega tareas al
servidor MCP y veta sus resultados. Nunca es un worker.

**Worker** (genérico) — el modelo barato que ejecuta una tarea delegada dentro
de un harness. Se especializa en tres **roles**: Scout, Worker (rol) y Tester.

**Rol** — la especialización de una tarea delegada: `scout` (exploración
read-only), `worker` (implementación en worktree), `tester` (ejecución y
diagnóstico de tests). El rol determina permisos y contrato de resultado.

**Harness** — el runtime agéntico que envuelve al modelo barato y le da el
loop de tool-calling (p.ej. Qwen Code CLI, pi). Elegir harness es una decisión
aislada tras el seam `WorkerHarness`.

**WorkerHarness** — la interfaz (seam) única tras la que vive todo harness:
`runTask(TaskSpec) → TaskResult`. Las tres tools MCP la comparten; un adapter
por harness concreto.

**TaskSpec** — la descripción autocontenida de una tarea delegada: rol,
prompt/objetivo, rutas, restricciones, presupuesto y modelo/provider.

**TaskResult** — el contrato de resultado JSON que todo worker devuelve,
incluido el estado `escalated` cuando la tarea supera su presupuesto o
capacidad.

**Envelope** — la forma de respuesta común que las tres tools MCP devuelven al
orquestador: estado, escalación, report, worktree y telemetría. Una sola forma
que el orquestador aprende una vez.

**Report** — la sección del Envelope cuyo contenido varía por rol: lo que el
worker averiguó o cambió. Distingue campos **derivados** (los produce el
harness o git, siempre fiables) de campos **reportados** (los declara el
modelo; el contrato solo promete lo derivado).

**Repair** — el único turno extra que se le concede al worker para re-emitir
un report válido cuando su JSON no cumple el contrato; si falla, la tarea es
un error, nunca un contrato a medias.

**Spike** — experimento comparativo acotado cuyo entregable es evidencia para
una decisión, no código de producción.

**Delegación** — el acto del orquestador de enviar una tarea al MCP *antes* de
gastar contexto premium leyéndola él mismo; ahí vive el ahorro.

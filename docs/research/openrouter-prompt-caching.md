# Research — Prompt caching de Qwen3-Coder-Next en OpenRouter (SEN-747)

> Fecha de verificación: 2026-08-15. Fuentes primarias: API pública de
> OpenRouter (`openrouter.ai/api/v1/models*`) y documentación oficial
> (`openrouter.ai/docs/features/*`). Todo dato marcado **[VERIFICADO]** viene
> directo de esas fuentes con URL/comando; todo lo marcado **[ESTIMACIÓN]**
> es cálculo propio del agente, no un dato publicado.

## 1. Precios vigentes de `qwen/qwen3-coder-next`

**[VERIFICADO]** vía `GET https://openrouter.ai/api/v1/models` (endpoint
público, sin auth) y confirmado en <https://openrouter.ai/qwen/qwen3-coder-next>:

- Input: **$0.12 / M tokens**
- Output: **$0.80 / M tokens**
- Context length: 262,144 tokens

Esto **coincide exactamente** con lo registrado en el handoff el 2026-08-15.
El precio agregado que muestra la página del modelo es el del provider
**Parasail** (ver §2), que es el más barato de los cuatro que sirven este
modelo.

## 2. Providers que sirven el modelo y soporte de caching

**[VERIFICADO]** vía
`GET https://openrouter.ai/api/v1/models/qwen/qwen3-coder-next-2025-02-03/endpoints`.
Cuatro providers activos a la fecha:

| Provider | Input $/M | Output $/M | Cache read $/M | Cache write | `supports_implicit_caching` | Notas |
|---|---:|---:|---:|---|:---:|---|
| **Parasail** (bf16) | 0.12 | 0.80 | **0.07** (58% del input) | no publicado | `false` | Es el endpoint por defecto (el que muestra la página del modelo) |
| **StreamLake** | 0.18 | 0.90 | **0.036** (20% del input) | no publicado | `false` | Precio base ya trae 40% de descuento aplicado |
| **Novita** (fp8) | 0.20 | 1.50 | — (sin campo) | — | `false` | Sin caching |
| **Alibaba** (oficial) | 0.30–0.80 (tiers por tamaño de prompt) | 1.50–4.00 | — (sin campo) | — | `false` | Sin caching; precio sube en tiers ≥32k y ≥128k tokens |

### Hallazgo importante — discrepancia entre endpoints y docs oficiales

**[VERIFICADO]** La página de docs
<https://openrouter.ai/docs/features/prompt-caching> (sección "Alibaba
Qwen") dice textualmente:

> "Alibaba explicit caching is available on `deepseek/deepseek-v3.2`,
> `qwen/qwen3-max`, `qwen/qwen-plus`, `qwen/qwen3.6-plus`,
> `qwen/qwen3-coder-plus`, and `qwen/qwen3-coder-flash`."

**`qwen/qwen3-coder-next` NO está en esa lista.** El mecanismo documentado de
caching explícito de Alibaba (marcador `cache_control: {"type": "ephemeral"}`
en content blocks, igual que Anthropic) no está confirmado como soportado
para este modelo específico.

Sin embargo, dos de los cuatro endpoints (Parasail y StreamLake) sí exponen
un precio `input_cache_read` en la API — algo que la API de OpenRouter solo
puebla cuando el provider realmente soporta algún tipo de descuento por
cache hit.

**[ESTIMACIÓN / interpretación propia]** La lectura más plausible es que
Parasail y StreamLake corren el modelo sobre stacks de inferencia (vLLM/SGLang
o similar) con **prefix caching automático a nivel de servidor** — un
mecanismo distinto del "prompt caching" opt-in que documenta OpenRouter para
Anthropic/Alibaba. Esto explicaría por qué:
- `supports_implicit_caching` es `false` (no es el mecanismo "implicit" que
  OpenRouter reconoce oficialmente — ese label se reserva para OpenAI,
  Gemini 2.5, DeepSeek, etc.)
- El ratio cache_read/input no seogue ninguno de los multiplicadores
  documentados por OpenRouter para Alibaba (0.1x según el texto genérico de
  la página) — Parasail da 0.58x, StreamLake 0.20x — cada provider tiene su
  propio ratio, consistente con que cada host implementa su propio caching,
  no un mecanismo unificado de OpenRouter.

**Conclusión práctica para el ticket:** el caching en `qwen/qwen3-coder-next`
**no está garantizado ni documentado oficialmente**. Puede que exista un
descuento por prefix-cache automático en Parasail/StreamLake sin necesidad de
marcadores, pero esto **debe verificarse empíricamente** (dos requests
consecutivos con el mismo prefijo largo, revisando el campo `usage` de la
respuesta por `cache_read_input_tokens` o similar) antes de construir
cualquier lógica de costos sobre este supuesto. No enviar `cache_control`
markers a este modelo asumiendo que funcionan igual que en
`qwen3-coder-plus`/`qwen3-coder-flash` — no hay garantía documentada.

## 3. Cómo fijar/preferir un provider en la request

**[VERIFICADO]** vía <https://openrouter.ai/docs/features/provider-routing>.
El campo `provider` va en el body de la request, top-level, junto a `model` y
`messages`:

```json
{
  "model": "qwen/qwen3-coder-next",
  "messages": [{ "role": "user", "content": "..." }],
  "provider": {
    "order": ["parasail"],
    "allow_fallbacks": false
  }
}
```

Campos relevantes:
- **`order`** (`string[]`): providers a intentar en ese orden; si
  `allow_fallbacks` es `true` (default) cae a otros si el primero falla.
- **`only`** (`string[]`): restringe exclusivamente a esos providers, sin
  fallback fuera de la lista.
- **`allow_fallbacks`** (`boolean`, default `true`): si `false`, la request
  falla en vez de usar otro provider.
- Slugs específicos de variante: el slug base `"parasail"` matchea todos sus
  endpoints; para un tag exacto (ej. cuantización) se puede usar
  `"parasail/bf16"` tal como aparece en el campo `tag` del endpoint.
- **`ignore`**: excluye providers puntuales sin restringir al resto.
- **`session_id`**: para controlar explícitamente el *sticky routing* que
  OpenRouter usa para mantener el cache caliente entre turnos de una misma
  conversación (por defecto lo deriva hasheando el primer mensaje de sistema
  + primer mensaje no-sistema; con `session_id` explícito se controla
  directamente). El sticky routing solo se activa cuando el precio de
  cache-read del provider pegado es más barato que el precio normal de
  input, y expira tras 10 minutos de inactividad.

**Para forzar Parasail (el único con el mejor cache_read ratio documentado
por la API)**: `"provider": {"order": ["parasail"], "allow_fallbacks": false}`.

## 4. Estimación de impacto: tarea agéntica ~15 turnos, 300–500k tokens acumulados

**[ESTIMACIÓN — cálculo propio, no dato publicado]**

Interpretación adoptada (coincide con el framing del handoff, riesgo #2: "sin
cache el costo se multiplica ~3-5×"): los 300–500k tokens son el tamaño de
contexto **acumulado al final de la tarea** (todo lo leído/generado en 15
turnos), no la suma de tokens facturados. Como las APIs de chat completions
son *stateless*, cada turno reenvía el historial completo como input — por lo
tanto el total de tokens **facturados** a lo largo de la tarea es mucho mayor
que el tamaño final del contexto.

Modelo usado (punto medio, contexto final = 400k tokens, crecimiento lineal
en 15 turnos, turno 1 ≈ 20k tokens de contexto inicial):

- Incremento promedio por turno: Δ ≈ (400,000 − 20,000) / 14 ≈ 27,143 tokens
- Tokens de input **facturados sin cache** = Σ(contexto en cada turno) ≈
  **3.15M tokens** (15 requests, cada uno reenviando el contexto acumulado
  hasta ese punto)
- Output asumido: ~3k tokens/turno × 15 turnos = 45k tokens

### Costo sin caching (qwen3-coder-next, Parasail, $0.12/$0.80 por M)

```
input:  3,150,000 tokens × $0.12/M = $0.378
output:    45,000 tokens × $0.80/M = $0.036
TOTAL ≈ $0.414 por tarea
```

### Costo con caching — escenario A: ratio real de Parasail (0.58x, no oficial)

Solo lo "nuevo" de cada turno (≈400k tokens en total, la suma de los
incrementos Δ) paga precio full; el resto (≈2.75M tokens, contenido
repetido de turnos anteriores) paga el precio de cache_read de Parasail
($0.07/M):

```
input nuevo:    400,000 tokens × $0.12/M = $0.048
input cacheado: 2,750,000 tokens × $0.07/M = $0.1925
output:            45,000 tokens × $0.80/M = $0.036
TOTAL ≈ $0.277 por tarea → ahorro de ~1.5x (33% menos), no 3-5x
```

### Costo con caching — escenario B: si aplicara el ratio "0.1x" genérico que documenta OpenRouter para Alibaba

```
input nuevo:    400,000 tokens × $0.12/M = $0.048
input cacheado: 2,750,000 tokens × $0.012/M (0.1x) = $0.033
output:            45,000 tokens × $0.80/M = $0.036
TOTAL ≈ $0.117 por tarea → ahorro de ~3.5x, consistente con el rango 3-5x del handoff
```

**Conclusión:** el rango "3-5x de ahorro" del handoff solo se sostiene si el
caching de `qwen3-coder-next` diera el descuento típico de ~90% (0.1x) que
OpenRouter documenta para el mecanismo oficial de Alibaba. Con el descuento
*real* verificado en la API para Parasail (0.58x) el ahorro es mucho más
modesto (~1.5x). Y como el modelo no figura en la lista oficial de modelos
con caching soportado, ni siquiera ese ahorro modesto está garantizado — hay
que medirlo en producción con telemetría (tal como ya recomienda el plan V1
del handoff, paso 4).

## 5. Alternativa Qwen coder con caching oficialmente documentado

Si `qwen3-coder-next` resulta no tener caching viable en la práctica, la
mejor alternativa **[VERIFICADO]** es **`qwen/qwen3-coder-flash`** — está en
la lista oficial de modelos con "Alibaba explicit caching" soportado.

Pricing verificado (`GET /api/v1/models`, tier base <32k tokens de prompt):

| | $/M tokens |
|---|---:|
| Input | 0.195 |
| Output | 0.975 |
| Cache read (0.2x) | 0.039 |
| Cache write (1.25x, TTL 5 min) | 0.24375 |

Tiene tiers de precio por tamaño de prompt (se activan automáticamente según
`min_prompt_tokens`):

| Tier | Input $/M | Output $/M | Cache read $/M | Cache write $/M |
|---|---:|---:|---:|---:|
| <32k tokens | 0.195 | 0.975 | 0.039 | 0.24375 |
| ≥32k tokens | 0.325 | 1.625 | 0.065 | 0.40625 |
| ≥128k tokens | 0.52 | 2.60 | 0.104 | 0.65 |

Context length: 1,000,000 tokens (vs 262k de qwen3-coder-next).

**Caching se activa explícitamente** con `cache_control: {"type": "ephemeral"}`
en los content blocks del mensaje, mismo formato que Anthropic:

```json
{
  "model": "qwen/qwen3-coder-flash",
  "messages": [{
    "role": "user",
    "content": [
      { "type": "text", "text": "Instrucciones..." },
      { "type": "text", "text": "CONTEXTO GRANDE A CACHEAR", "cache_control": { "type": "ephemeral" } },
      { "type": "text", "text": "Pregunta específica..." }
    ]
  }]
}
```

Es ~1.6x más caro en input que qwen3-coder-next sin cache, pero con caching
confirmado y garantizado. Para la misma tarea (contexto final 400k, tier
≥128k para la mayoría del volumen dado el crecimiento del contexto),
**[ESTIMACIÓN]** usando precios del tier ≥128k y el mismo modelo de tokens
que en §4 (400k nuevos, 2.75M cacheados a 0.2x, output 45k):

```
input nuevo:    400,000 × $0.52/M  = $0.208
input cacheado: 2,750,000 × $0.104/M = $0.286
output:            45,000 × $2.60/M = $0.117
TOTAL ≈ $0.611 por tarea
```

Más caro en términos absolutos que qwen3-coder-next incluso con cache (por el
tier de contexto largo), pero con la garantía documentada de que el
descuento por cache realmente aplica — un trade-off explícito
costo-garantizado vs costo-más-bajo-pero-no-verificado.

`qwen/qwen3-coder-plus` es la otra opción documentada (mismo mecanismo de
caching, mismos ratios 0.2x/1.25x) pero ~3.3x más cara en input base
($0.65/M) — no se recomienda salvo que se necesite más capacidad que flash.

## Fuentes primarias citadas

- <https://openrouter.ai/qwen/qwen3-coder-next> (página del modelo)
- `https://openrouter.ai/api/v1/models` (API pública de listado de modelos)
- `https://openrouter.ai/api/v1/models/qwen/qwen3-coder-next-2025-02-03/endpoints` (API pública de endpoints/providers por modelo)
- <https://openrouter.ai/docs/features/prompt-caching> (docs oficiales de prompt caching, incl. sección "Alibaba Qwen")
- <https://openrouter.ai/docs/features/provider-routing> (docs oficiales de provider routing, campo `provider`)

// src/harness/runner/build-model.ts
//
// Fallback para modelos que el catalogo built-in de pi no conoce.
// `ModelRuntime.getModel("openrouter", "stealth/ox-alpha")` devuelve undefined
// (verificado empiricamente), asi que el runner construye el objeto Model a
// mano desde la `definition` del TaskSpec, con el mismo shape que devuelve
// getModel() para un modelo del catalogo.
//
// El pin de proveedor NO se pone aqui: lo estampa el runner desde
// spec.model.providerRouting, para que sea el unico camino del pin tanto para
// modelos del catalogo como para los definidos a mano.

import type { ModelSpec } from "../types.js";

/**
 * Construye el objeto Model del pi SDK desde la definicion del TaskSpec.
 * Devuelve null si el spec no trae `definition` (modelo que se esperaba
 * resolver por catalogo).
 */
export function buildModelFromDefinition(
  spec: Pick<ModelSpec, "provider" | "model" | "definition">,
): Record<string, unknown> | null {
  const definition = spec.definition;
  if (!definition) {
    return null;
  }

  return {
    id: spec.model,
    provider: spec.provider,
    name: definition.name,
    api: definition.api,
    baseUrl: definition.baseUrl,
    reasoning: definition.reasoning,
    input: [...definition.input],
    cost: { ...definition.cost },
    contextWindow: definition.contextWindow,
    maxTokens: definition.maxTokens,
    compat: { ...(definition.compat ?? {}) },
  };
}

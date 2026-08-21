import { describe, expect, it } from "vitest";
import { buildModelFromDefinition } from "../src/harness/runner/build-model.js";
import type { ModelSpec } from "../src/harness/types.js";

const DEFINITION: NonNullable<ModelSpec["definition"]> = {
  name: "Ox Alpha",
  api: "openai-completions",
  baseUrl: "https://openrouter.ai/api/v1",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1048576,
  maxTokens: 131072,
  compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
};

describe("buildModelFromDefinition", () => {
  it("arma el Model con id y provider tomados del spec", () => {
    const model = buildModelFromDefinition({
      provider: "openrouter",
      model: "stealth/ox-alpha",
      definition: DEFINITION,
    });

    expect(model).toEqual({
      id: "stealth/ox-alpha",
      provider: "openrouter",
      name: "Ox Alpha",
      api: "openai-completions",
      baseUrl: "https://openrouter.ai/api/v1",
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1048576,
      maxTokens: 131072,
      compat: { supportsDeveloperRole: false, thinkingFormat: "openrouter" },
    });
  });

  it("devuelve null si el spec no trae definicion", () => {
    expect(
      buildModelFromDefinition({ provider: "openrouter", model: "conocido/por-pi" }),
    ).toBeNull();
  });

  it("no comparte referencias con la definicion (el runner muta compat)", () => {
    const model = buildModelFromDefinition({
      provider: "openrouter",
      model: "stealth/ox-alpha",
      definition: DEFINITION,
    });

    (model as { compat: Record<string, unknown> }).compat.openRouterRouting = {
      order: ["stealth"],
      allow_fallbacks: false,
    };

    expect(DEFINITION.compat).not.toHaveProperty("openRouterRouting");
    expect(model!.cost).not.toBe(DEFINITION.cost);
    expect(model!.input).not.toBe(DEFINITION.input);
  });

  it("tolera una definicion sin compat", () => {
    const { compat: _compat, ...sinCompat } = DEFINITION;

    const model = buildModelFromDefinition({
      provider: "openrouter",
      model: "stealth/ox-alpha",
      definition: sinCompat,
    });

    expect(model!.compat).toEqual({});
  });
});

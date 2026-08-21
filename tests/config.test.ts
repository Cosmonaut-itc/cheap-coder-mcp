import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MODELS_CONFIG_PATH, loadModelsConfig } from "../src/config.js";

describe("loadModelsConfig", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "cheap-coder-config-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("carga y valida config/models.json real del proyecto", () => {
    const config = loadModelsConfig(DEFAULT_MODELS_CONFIG_PATH);

    expect(config.roles.scout.model).toBe("stealth/ox-alpha");
    expect(config.roles.scout.providerRouting).toEqual({
      order: ["stealth"],
      allow_fallbacks: false,
    });
    expect(config.roles.scout.budget).toEqual({
      maxToolCalls: 60,
      maxWallTimeMs: 300000,
    });
    expect(config.roles.worker.budget).toEqual({
      maxToolCalls: 120,
      maxWallTimeMs: 600000,
    });
    expect(config.roles.tester.budget).toEqual({
      maxToolCalls: 80,
      maxWallTimeMs: 600000,
    });
  });

  it("adjunta a cada rol la definicion del catalogo que coincide con su modelo", () => {
    const config = loadModelsConfig(DEFAULT_MODELS_CONFIG_PATH);

    // stealth/ox-alpha no esta en el catalogo built-in de pi: sin definition
    // el runner saldria con fatal_error.
    for (const role of [config.roles.scout, config.roles.worker, config.roles.tester]) {
      expect(role.definition).toBeDefined();
      expect(role.definition?.contextWindow).toBe(1048576);
      expect(role.definition?.cost).toEqual({
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      });
      // El pin de proveedor NUNCA se duplica dentro de la definicion: lo
      // estampa el runner desde providerRouting.
      expect(role.definition?.compat).not.toHaveProperty("openRouterRouting");
    }
  });

  it("deja definition ausente cuando el modelo del rol no esta en el catalogo", () => {
    const filePath = path.join(dir, "models.json");
    const role = {
      provider: "openrouter",
      model: "otro/modelo",
      temperature: 0.1,
      providerRouting: { order: ["x"], allow_fallbacks: false },
      budget: { maxToolCalls: 1, maxWallTimeMs: 1000 },
    };
    writeFileSync(
      filePath,
      JSON.stringify({
        modelDefinitions: {
          "stealth/ox-alpha": {
            name: "Ox Alpha",
            api: "openai-completions",
            baseUrl: "https://openrouter.ai/api/v1",
            reasoning: true,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 1048576,
            maxTokens: 131072,
          },
        },
        roles: { scout: role, worker: role, tester: role },
      }),
    );

    const config = loadModelsConfig(filePath);

    expect(config.roles.scout.definition).toBeUndefined();
  });

  it("acepta una config sin catalogo de modelos", () => {
    const filePath = path.join(dir, "models.json");
    const role = {
      provider: "openrouter",
      model: "conocido/por-pi",
      temperature: 0.1,
      providerRouting: { order: ["x"], allow_fallbacks: false },
      budget: { maxToolCalls: 1, maxWallTimeMs: 1000 },
    };
    writeFileSync(filePath, JSON.stringify({ roles: { scout: role, worker: role, tester: role } }));

    const config = loadModelsConfig(filePath);

    expect(config.modelDefinitions).toBeUndefined();
    expect(config.roles.worker.definition).toBeUndefined();
  });

  it("falla con un error claro si falta un rol requerido", () => {
    const filePath = path.join(dir, "models.json");
    writeFileSync(
      filePath,
      JSON.stringify({ roles: { scout: { provider: "openrouter" } } }),
    );

    expect(() => loadModelsConfig(filePath)).toThrow();
  });

  it("falla con un error claro si el JSON esta malformado", () => {
    const filePath = path.join(dir, "models.json");
    writeFileSync(filePath, "{ not valid json");

    expect(() => loadModelsConfig(filePath)).toThrow(/JSON valido/);
  });

  it("falla con un error claro si el archivo no existe", () => {
    const filePath = path.join(dir, "no-existe.json");

    expect(() => loadModelsConfig(filePath)).toThrow(/No se pudo leer/);
  });
});

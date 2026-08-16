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

    expect(config.roles.scout.model).toBe("qwen/qwen3-coder-next");
    expect(config.roles.scout.providerRouting).toEqual({
      order: ["parasail"],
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

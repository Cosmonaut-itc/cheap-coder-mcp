import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendTelemetry, telemetryEventSchema } from "../src/telemetry/usage.js";

describe("appendTelemetry", () => {
  let dir: string;
  let filePath: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "cheap-coder-telemetry-"));
    filePath = path.join(dir, "nested", "usage.jsonl");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("crea el directorio contenedor y hace append de una linea JSON valida", () => {
    appendTelemetry(
      {
        timestamp: new Date().toISOString(),
        tool: "cheap_coder_ping",
        role: "worker",
        model: "qwen/qwen3-coder-next",
        provider: "openrouter",
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        costUsd: 0.001,
        durationMs: 42,
        toolCalls: 1,
        turns: 1,
        accepted: true,
      },
      filePath,
    );

    const raw = readFileSync(filePath, "utf-8");
    const lines = raw.trim().split("\n");
    expect(lines).toHaveLength(1);

    const parsed = JSON.parse(lines[0]);
    const result = telemetryEventSchema.safeParse(parsed);
    expect(result.success).toBe(true);
  });

  it("acumula multiples eventos, uno por linea (JSONL)", () => {
    for (let i = 0; i < 3; i += 1) {
      appendTelemetry(
        {
          timestamp: new Date().toISOString(),
          tool: "cheap_coder_ping",
          role: null,
          model: null,
          provider: null,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          costUsd: null,
          durationMs: null,
          toolCalls: null,
          turns: null,
          accepted: null,
        },
        filePath,
      );
    }

    const raw = readFileSync(filePath, "utf-8");
    const lines = raw.trim().split("\n");
    expect(lines).toHaveLength(3);

    for (const line of lines) {
      const result = telemetryEventSchema.safeParse(JSON.parse(line));
      expect(result.success).toBe(true);
    }
  });

  it("rechaza un evento invalido (falta tool) antes de escribir", () => {
    expect(() =>
      appendTelemetry(
        // @ts-expect-error -- falta el campo requerido "tool" a proposito
        {
          timestamp: new Date().toISOString(),
          accepted: null,
        },
        filePath,
      ),
    ).toThrow();
  });

  it("acepta y persiste un taskId cuando se reporta", () => {
    appendTelemetry(
      {
        timestamp: new Date().toISOString(),
        tool: "cheap_coder_explore",
        taskId: "task-1755300000000-ab12cd",
        role: "scout",
        model: "qwen/qwen3-coder-next",
        provider: "openrouter",
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 0,
        costUsd: 0.0005,
        durationMs: 1200,
        toolCalls: 3,
        turns: 2,
        accepted: true,
      },
      filePath,
    );

    const raw = readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw.trim());
    expect(parsed.taskId).toBe("task-1755300000000-ab12cd");
  });

  it("acepta taskId null cuando la tarea no llego a asignarse", () => {
    appendTelemetry(
      {
        timestamp: new Date().toISOString(),
        tool: "cheap_coder_explore",
        taskId: null,
        accepted: false,
      },
      filePath,
    );

    const raw = readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw.trim());
    expect(parsed.taskId).toBeNull();
  });

  it("rechaza un evento con tipo incorrecto (accepted como string)", () => {
    expect(() =>
      appendTelemetry(
        {
          timestamp: new Date().toISOString(),
          tool: "cheap_coder_ping",
          // @ts-expect-error -- accepted debe ser boolean | null
          accepted: "yes",
        },
        filePath,
      ),
    ).toThrow();
  });
});

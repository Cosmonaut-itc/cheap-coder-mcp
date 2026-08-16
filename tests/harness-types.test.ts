import { describe, expect, it } from "vitest";
import {
  scoutReportSchema,
  taskResultSchema,
  taskSpecSchema,
  workerReportSchema,
} from "../src/harness/types.js";

const validSpec = {
  taskId: "task-1-abc",
  role: "scout" as const,
  task: "Entender como se resuelven permisos.",
  paths: ["src/auth"],
  constraints: ["No modificar archivos"],
  cwd: "/repo",
  tools: ["read", "grep", "find", "ls"],
  budget: { maxToolCalls: 60, maxWallTimeMs: 300000 },
  model: {
    provider: "openrouter",
    model: "qwen/qwen3-coder-next",
    temperature: 0.1,
    providerRouting: { order: ["parasail"], allow_fallbacks: false },
  },
  prompt: "explora esto",
};

describe("taskSpecSchema", () => {
  it("acepta un TaskSpec completo y valido", () => {
    expect(taskSpecSchema.safeParse(validSpec).success).toBe(true);
  });

  it("rechaza un TaskSpec sin taskId", () => {
    const { taskId, ...rest } = validSpec;
    expect(taskSpecSchema.safeParse(rest).success).toBe(false);
  });

  it("rechaza un rol fuera del enum", () => {
    expect(
      taskSpecSchema.safeParse({ ...validSpec, role: "admin" }).success,
    ).toBe(false);
  });

  it("rechaza providerRouting sin order", () => {
    expect(
      taskSpecSchema.safeParse({
        ...validSpec,
        model: { ...validSpec.model, providerRouting: { allow_fallbacks: false } },
      }).success,
    ).toBe(false);
  });
});

describe("taskResultSchema", () => {
  const validResult = {
    status: "completed" as const,
    escalationReason: null,
    modelOutput: null,
    filesRead: ["src/auth/permissions.ts"],
    toolCalls: 5,
    turns: 2,
    durationMs: 1234,
    usage: {
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 0,
      costUsd: 0.001,
      provider: "openrouter",
    },
    rawOutput: "{}",
    errorMessage: null,
  };

  it("acepta un TaskResult completed valido", () => {
    expect(taskResultSchema.safeParse(validResult).success).toBe(true);
  });

  it("acepta status escalated con escalationReason", () => {
    expect(
      taskResultSchema.safeParse({
        ...validResult,
        status: "escalated",
        escalationReason: "wall_timeout",
      }).success,
    ).toBe(true);
  });

  it("rechaza un status fuera del enum", () => {
    expect(
      taskResultSchema.safeParse({ ...validResult, status: "weird" }).success,
    ).toBe(false);
  });

  it("acepta usage con todos los campos null (nunca inventar 0)", () => {
    expect(
      taskResultSchema.safeParse({
        ...validResult,
        usage: {
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          costUsd: null,
          provider: null,
        },
      }).success,
    ).toBe(true);
  });
});

describe("scoutReportSchema", () => {
  it("acepta un reporte sin escalada", () => {
    expect(
      scoutReportSchema.safeParse({
        summary: "resumen",
        importantSymbols: ["resolvePermissions"],
        findings: [],
        recommendedNextSteps: [],
        escalation: null,
      }).success,
    ).toBe(true);
  });

  it("acepta un reporte con bloque de escalada", () => {
    expect(
      scoutReportSchema.safeParse({
        summary: "resumen parcial",
        importantSymbols: [],
        findings: ["ambiguedad critica"],
        recommendedNextSteps: [],
        escalation: { reason: "ambiguedad", detail: "requiere decision" },
      }).success,
    ).toBe(true);
  });

  it("acepta un reporte que omite importantSymbols/findings/recommendedNextSteps/escalation (defaults, sin disparar repair)", () => {
    const parsed = scoutReportSchema.safeParse({ summary: "resumen minimo" });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.importantSymbols).toEqual([]);
      expect(parsed.data.findings).toEqual([]);
      expect(parsed.data.recommendedNextSteps).toEqual([]);
      expect(parsed.data.escalation).toBeNull();
    }
  });

  it("rechaza un reporte sin summary", () => {
    expect(
      scoutReportSchema.safeParse({
        importantSymbols: [],
        findings: [],
        recommendedNextSteps: [],
        escalation: null,
      }).success,
    ).toBe(false);
  });
});

describe("workerReportSchema", () => {
  it("acepta un reporte completo con tests pasados y sin escalada", () => {
    const parsed = workerReportSchema.safeParse({
      summary: "Se implemento el filtro por departamento.",
      tests: { command: "npm test", passed: true },
      warnings: [],
      escalation: null,
    });
    expect(parsed.success).toBe(true);
  });

  it("acepta tests: null (no se corrieron)", () => {
    const parsed = workerReportSchema.safeParse({
      summary: "resumen",
      tests: null,
      warnings: ["no se corrieron tests: no encontre script de test"],
      escalation: null,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.tests).toBeNull();
  });

  it("acepta un reporte que omite tests/warnings/escalation (defaults tolerantes, sin disparar repair)", () => {
    const parsed = workerReportSchema.safeParse({ summary: "resumen minimo" });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.tests).toBeNull();
      expect(parsed.data.warnings).toEqual([]);
      expect(parsed.data.escalation).toBeNull();
    }
  });

  it("acepta un reporte con bloque de escalada", () => {
    const parsed = workerReportSchema.safeParse({
      summary: "no pude completar de forma segura",
      tests: null,
      warnings: ["comando prohibido detectado: git push"],
      escalation: { reason: "comando prohibido", detail: "la tarea requeria git push" },
    });
    expect(parsed.success).toBe(true);
  });

  it("rechaza un reporte sin summary", () => {
    expect(
      workerReportSchema.safeParse({
        tests: null,
        warnings: [],
        escalation: null,
      }).success,
    ).toBe(false);
  });

  it("rechaza tests con 'passed' faltante", () => {
    expect(
      workerReportSchema.safeParse({
        summary: "resumen",
        tests: { command: "npm test" },
        warnings: [],
        escalation: null,
      }).success,
    ).toBe(false);
  });
});

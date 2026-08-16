import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildScoutPrompt,
  generateTaskId,
  MAX_LIST_ITEMS,
  MAX_SUMMARY_CHARS,
  registerExploreTool,
  SCOUT_TOOL_ALLOWLIST,
  truncateList,
  truncateString,
} from "../src/tools/explore.js";
import type { TaskResult, TaskSpec, WorkerHarness } from "../src/harness/types.js";
import type { TelemetryEvent } from "../src/telemetry/usage.js";

const roleConfig = {
  provider: "openrouter",
  model: "qwen/qwen3-coder-next",
  temperature: 0.1,
  providerRouting: { order: ["parasail"], allow_fallbacks: false },
  budget: { maxToolCalls: 60, maxWallTimeMs: 300000 },
};

function baseTaskResult(overrides: Partial<TaskResult> = {}): TaskResult {
  return {
    status: "completed",
    escalationReason: null,
    modelOutput: {
      summary: "resumen de la exploracion",
      importantSymbols: ["resolvePermissions"],
      findings: ["hallazgo 1"],
      recommendedNextSteps: ["paso 1"],
      escalation: null,
    },
    filesRead: ["src/auth/permissions.ts"],
    toolCalls: 5,
    turns: 2,
    durationMs: 3000,
    usage: {
      inputTokens: 500,
      outputTokens: 80,
      cacheReadTokens: 0,
      costUsd: 0.002,
      provider: "parasail",
    },
    rawOutput: JSON.stringify({ summary: "resumen de la exploracion" }),
    errorMessage: null,
    ...overrides,
  };
}

class FakeHarness implements WorkerHarness {
  public lastSpec: TaskSpec | undefined;
  constructor(private readonly result: TaskResult | ((spec: TaskSpec) => TaskResult)) {}
  async runTask(spec: TaskSpec): Promise<TaskResult> {
    this.lastSpec = spec;
    return typeof this.result === "function" ? this.result(spec) : this.result;
  }
}

const DEFAULT_REPO_PATH = "/repo";

async function setupClient(deps: {
  harness: WorkerHarness;
  getRepoRoot?: (repoPath: string) => string;
  telemetrySink?: TelemetryEvent[];
}) {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  const telemetrySink = deps.telemetrySink ?? [];
  registerExploreTool(server, {
    harness: deps.harness,
    getRepoRoot: deps.getRepoRoot ?? ((repoPath) => repoPath),
    loadConfig: () => ({ roles: { scout: roleConfig, worker: roleConfig, tester: roleConfig } }),
    generateTaskId: () => "task-fixed-id",
    appendTelemetry: (event) => telemetrySink.push(event),
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, telemetrySink };
}

describe("buildScoutPrompt", () => {
  it("incluye task, paths y constraints, e instruye salida SOLO JSON", () => {
    const prompt = buildScoutPrompt({
      task: "Entender permisos",
      paths: ["src/auth"],
      constraints: ["No modificar archivos"],
    });
    expect(prompt).toContain("Entender permisos");
    expect(prompt).toContain("src/auth");
    expect(prompt).toContain("No modificar archivos");
    expect(prompt).toMatch(/summary/);
    expect(prompt).toMatch(/importantSymbols/);
    expect(prompt).toMatch(/findings/);
    expect(prompt).toMatch(/recommendedNextSteps/);
    expect(prompt.toLowerCase()).toMatch(/solo lectura|read-only|read only/);
  });

  it("maneja paths y constraints vacios sin romper el prompt", () => {
    const prompt = buildScoutPrompt({ task: "explora todo", paths: [], constraints: [] });
    expect(prompt).toContain("explora todo");
  });
});

describe("generateTaskId", () => {
  it("genera ids con formato task-<algo>", () => {
    const id = generateTaskId();
    expect(id).toMatch(/^task-/);
  });

  it("genera ids distintos en llamadas sucesivas", () => {
    const a = generateTaskId();
    const b = generateTaskId();
    expect(a).not.toBe(b);
  });
});

describe("truncateString / truncateList", () => {
  it("no modifica strings por debajo del limite", () => {
    expect(truncateString("hola", 10)).toBe("hola");
  });

  it("trunca strings por encima del limite con marcador", () => {
    const long = "a".repeat(MAX_SUMMARY_CHARS + 500);
    const result = truncateString(long, MAX_SUMMARY_CHARS);
    expect(result.length).toBeLessThan(long.length);
    expect(result).toMatch(/truncated/);
  });

  it("no modifica listas por debajo del limite", () => {
    expect(truncateList(["a", "b"], MAX_LIST_ITEMS)).toEqual(["a", "b"]);
  });

  it("trunca listas por encima del limite con marcador final", () => {
    const long = Array.from({ length: MAX_LIST_ITEMS + 10 }, (_, i) => `item-${i}`);
    const result = truncateList(long, MAX_LIST_ITEMS);
    expect(result).toHaveLength(MAX_LIST_ITEMS + 1);
    expect(result[result.length - 1]).toMatch(/truncated/);
  });
});

describe("cheap_coder_explore (integracion via MCP client, harness falso)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(tmpdir(), "cheap-coder-explore-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("lista cheap_coder_explore en listTools", async () => {
    const { client } = await setupClient({ harness: new FakeHarness(baseTaskResult()) });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("cheap_coder_explore");
  });

  it("no expone 'model' en el input schema (config-only)", async () => {
    const { client } = await setupClient({ harness: new FakeHarness(baseTaskResult()) });
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "cheap_coder_explore")!;
    const props = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    expect(Object.keys(props)).not.toContain("model");
  });

  it("rechaza input sin 'task' (validacion de input)", async () => {
    const { client } = await setupClient({ harness: new FakeHarness(baseTaskResult()) });
    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { repoPath: DEFAULT_REPO_PATH },
    });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toMatch(/task/);
  });

  it("rechaza input sin 'repoPath' (validacion de input)", async () => {
    const { client } = await setupClient({ harness: new FakeHarness(baseTaskResult()) });
    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "explora" },
    });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toMatch(/repoPath/);
  });

  it("rechaza repoPath relativo (no absoluto), sin invocar al harness", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "explora", repoPath: "repo-relativo" },
    });

    expect(result.isError).toBe(true);
    expect(harness.lastSpec).toBeUndefined();
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toMatch(/absoluta/);
    expect((result as { structuredContent?: unknown }).structuredContent).toBeUndefined();
  });

  it("rechaza cuando repoPath no es un repo git (non-repo rejection), sin invocar al harness", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const { client } = await setupClient({
      harness,
      getRepoRoot: () => {
        throw new Error("no es un repo git");
      },
    });

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "explora", repoPath: DEFAULT_REPO_PATH },
    });

    expect(result.isError).toBe(true);
    expect(harness.lastSpec).toBeUndefined();
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toMatch(/repo git/);
    expect((result as { structuredContent?: unknown }).structuredContent).toBeUndefined();
  });

  it("mapea status completed a Envelope status completed, taskId top-level, sin clave escalation, isError false, structuredContent/text espejados", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const { client, telemetrySink } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "Entender permisos", repoPath: DEFAULT_REPO_PATH, paths: ["src/auth"] },
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      taskId: string;
      status: string;
      escalation?: unknown;
      worktree: unknown;
      report: { summary: string; filesRead: string[] };
      telemetry: Record<string, unknown>;
    };
    expect(structured.taskId).toBe("task-fixed-id");
    expect(structured.status).toBe("completed");
    expect("escalation" in structured).toBe(false);
    expect(structured.worktree).toBeNull();
    expect(structured.report.summary).toBe("resumen de la exploracion");
    expect(structured.report.filesRead).toEqual(["src/auth/permissions.ts"]);
    expect(Object.keys(structured.telemetry).sort()).toEqual(
      [
        "cacheReadTokens",
        "costUsd",
        "durationMs",
        "inputTokens",
        "outputTokens",
        "provider",
        "toolCalls",
        "turns",
      ].sort(),
    );

    const content = result.content as Array<{ type: string; text?: string }>;
    expect(JSON.parse(content[0]!.text!)).toEqual(structured);

    expect(harness.lastSpec?.role).toBe("scout");
    expect(harness.lastSpec?.tools).toEqual(SCOUT_TOOL_ALLOWLIST);

    expect(telemetrySink).toHaveLength(1);
    expect(telemetrySink[0]!.taskId).toBe("task-fixed-id");
    expect(telemetrySink[0]!.provider).toBe("parasail");
  });

  it("un override parcial de budget (solo maxToolCalls) conserva el maxWallTimeMs del rol", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const { client } = await setupClient({ harness });

    await client.callTool({
      name: "cheap_coder_explore",
      arguments: {
        task: "explora",
        repoPath: DEFAULT_REPO_PATH,
        budget: { maxToolCalls: 5 },
      },
    });

    expect(harness.lastSpec?.budget).toEqual({
      maxToolCalls: 5,
      maxWallTimeMs: roleConfig.budget.maxWallTimeMs,
    });
  });

  it("mapea escalationReason wall_timeout a Envelope status escalated con isError false", async () => {
    const harness = new FakeHarness(
      baseTaskResult({
        status: "escalated",
        escalationReason: "wall_timeout",
        modelOutput: null,
        rawOutput: "texto parcial sin JSON final",
      }),
    );
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "explora", repoPath: DEFAULT_REPO_PATH },
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      status: string;
      escalation: { reason: string; detail: string };
    };
    expect(structured.status).toBe("escalated");
    expect(structured.escalation.reason).toBe("wall_timeout");
    expect(typeof structured.escalation.detail).toBe("string");
    expect(structured.escalation.detail.length).toBeGreaterThan(0);
  });

  it("mapea escalationReason tool_call_budget a Envelope status escalated con isError false", async () => {
    const harness = new FakeHarness(
      baseTaskResult({ status: "escalated", escalationReason: "tool_call_budget", modelOutput: null }),
    );
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "explora", repoPath: DEFAULT_REPO_PATH },
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { escalation: { reason: string; detail: string } };
    expect(structured.escalation.reason).toBe("tool_call_budget");
    expect(typeof structured.escalation.detail).toBe("string");
  });

  it("mapea escalationReason worker_declared (bloque de escalada del modelo) preservando el reporte parcial", async () => {
    const harness = new FakeHarness(
      baseTaskResult({
        status: "escalated",
        escalationReason: "worker_declared",
        modelOutput: {
          summary: "no pude completar de forma segura",
          importantSymbols: [],
          findings: ["riesgo de seguridad detectado"],
          recommendedNextSteps: [],
          escalation: { reason: "seguridad", detail: "requiere revision humana" },
        },
      }),
    );
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "explora auth", repoPath: DEFAULT_REPO_PATH },
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      escalation: { reason: string; detail: string };
      report: { findings: string[] };
    };
    expect(structured.escalation.reason).toBe("worker_declared");
    expect(structured.escalation.detail).toMatch(/revision humana/);
    expect(structured.report.findings).toEqual(["riesgo de seguridad detectado"]);
  });

  it("status error del worker (repair fallido) produce isError true sin structuredContent, con rawOutput truncado", async () => {
    const harness = new FakeHarness(
      baseTaskResult({
        status: "error",
        escalationReason: null,
        modelOutput: null,
        rawOutput: "a".repeat(MAX_SUMMARY_CHARS + 1000),
        errorMessage: "El modelo no emitio JSON valido tras el turno de repair.",
      }),
    );
    const { client, telemetrySink } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "explora", repoPath: DEFAULT_REPO_PATH },
    });

    expect(result.isError).toBe(true);
    expect((result as { structuredContent?: unknown }).structuredContent).toBeUndefined();
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]!.text).toMatch(/repair/);
    expect(content[0]!.text!.length).toBeLessThan(MAX_SUMMARY_CHARS + 1000);

    expect(telemetrySink).toHaveLength(1);
    expect(telemetrySink[0]!.taskId).toBe("task-fixed-id");
  });

  it("la escritura de telemetria nunca rompe la respuesta de la tool (appendTelemetry lanza)", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const server = new McpServer({ name: "test", version: "0.0.0" });
    registerExploreTool(server, {
      harness,
      getRepoRoot: (repoPath) => repoPath,
      loadConfig: () => ({ roles: { scout: roleConfig, worker: roleConfig, tester: roleConfig } }),
      generateTaskId: () => "task-x",
      appendTelemetry: () => {
        throw new Error("disco lleno");
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "c", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const result = await client.callTool({
      name: "cheap_coder_explore",
      arguments: { task: "x", repoPath: DEFAULT_REPO_PATH },
    });
    expect(result.isError).toBeFalsy();
  });
});

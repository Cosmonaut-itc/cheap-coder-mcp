import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildTesterPrompt,
  registerTestTool,
  TESTER_TOOL_ALLOWLIST,
} from "../src/tools/test.js";
import type { TaskResult, TaskSpec, WorkerHarness } from "../src/harness/types.js";
import type { TelemetryEvent } from "../src/telemetry/usage.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
}

function initRepoWithCommit(dir: string): void {
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  writeFileSync(path.join(dir, "README.md"), "hola\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "commit inicial"]);
}

const roleConfig = {
  provider: "openrouter",
  model: "qwen/qwen3-coder-next",
  temperature: 0.1,
  providerRouting: { order: ["parasail"], allow_fallbacks: false },
  budget: { maxToolCalls: 80, maxWallTimeMs: 600000 },
};

function baseTaskResult(overrides: Partial<TaskResult> = {}): TaskResult {
  return {
    status: "completed",
    escalationReason: null,
    modelOutput: {
      summary: "reproduje el fallo: la hipotesis es que el fixture esta desactualizado",
      tests: { command: "npm test", passed: true },
      warnings: [],
      escalation: null,
    },
    filesRead: [],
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
    rawOutput: JSON.stringify({ summary: "reproduje el fallo" }),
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

async function setupClient(deps: { harness: WorkerHarness; telemetrySink?: TelemetryEvent[] }) {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  const telemetrySink = deps.telemetrySink ?? [];
  registerTestTool(server, {
    harness: deps.harness,
    loadConfig: () => ({ roles: { scout: roleConfig, worker: roleConfig, tester: roleConfig } }),
    generateTaskId: () => "task-fixed-id",
    appendTelemetry: (event) => telemetrySink.push(event),
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, telemetrySink };
}

describe("buildTesterPrompt", () => {
  it("incluye task, paths, constraints, hipotesis de causa, resumen de logs, no tocar produccion, no commits y politica de shell", () => {
    const prompt = buildTesterPrompt({
      task: "Reproducir el bug de duplicados en payroll",
      paths: ["src/payroll"],
      constraints: ["No cambiar comportamiento de produccion"],
    });
    expect(prompt).toContain("Reproducir el bug de duplicados en payroll");
    expect(prompt).toContain("src/payroll");
    expect(prompt).toContain("No cambiar comportamiento de produccion");
    expect(prompt).toMatch(/summary/);
    expect(prompt).toMatch(/tests/);
    expect(prompt).toMatch(/warnings/);
    // Hipotesis de causa dentro de summary.
    expect(prompt.toLowerCase()).toMatch(/hipotesis/);
    // Logs largos: analizar localmente, nunca pegar el log entero.
    expect(prompt.toLowerCase()).toMatch(/log/);
    expect(prompt.toLowerCase()).toMatch(/nunca.*(log|pegues)|(log|pegues).*nunca/);
    // No tocar produccion salvo autorizacion expresa de la tarea.
    expect(prompt.toLowerCase()).toMatch(/produccion/);
    // No commits.
    expect(prompt.toLowerCase()).toMatch(/no hagas commits|no commit/);
    // Politica de shell (misma que el worker).
    expect(prompt).toMatch(/git push/);
    expect(prompt).toMatch(/rm -rf/);
  });

  it("maneja paths y constraints vacios sin romper el prompt", () => {
    const prompt = buildTesterPrompt({ task: "reproduce un bug", paths: [], constraints: [] });
    expect(prompt).toContain("reproduce un bug");
  });
});

describe("cheap_coder_test (integracion via MCP client, harness falso, repo git real)", () => {
  let reposRoot: string;
  let repoRoot: string;

  beforeEach(() => {
    reposRoot = mkdtempSync(path.join(tmpdir(), "cheap-coder-test-"));
    repoRoot = path.join(reposRoot, "repo");
    mkdirSync(repoRoot);
    initRepoWithCommit(repoRoot);
  });

  afterEach(() => {
    rmSync(reposRoot, { recursive: true, force: true });
  });

  it("lista cheap_coder_test en listTools", async () => {
    const { client } = await setupClient({ harness: new FakeHarness(baseTaskResult()) });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("cheap_coder_test");
  });

  it("rechaza input sin 'task'", async () => {
    const { client } = await setupClient({ harness: new FakeHarness(baseTaskResult()) });
    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { repoPath: repoRoot },
    });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toMatch(/task/);
  });

  it("rechaza input sin 'repoPath'", async () => {
    const { client } = await setupClient({ harness: new FakeHarness(baseTaskResult()) });
    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "reproduce un bug" },
    });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toMatch(/repoPath/);
  });

  it("rechaza repoPath relativo (no absoluto), sin invocar al harness", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const { client } = await setupClient({ harness });
    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "reproduce", repoPath: "repo-relativo" },
    });
    expect(result.isError).toBe(true);
    expect(harness.lastSpec).toBeUndefined();
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]?.text).toMatch(/absoluta/);
  });

  it("rechaza repoPath que no es un repo git, sin invocar al harness", async () => {
    const nonRepoDir = mkdtempSync(path.join(tmpdir(), "cheap-coder-nonrepo-"));
    const harness = new FakeHarness(baseTaskResult());
    const { client } = await setupClient({ harness });
    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "reproduce", repoPath: nonRepoDir },
    });
    expect(result.isError).toBe(true);
    expect(harness.lastSpec).toBeUndefined();
    rmSync(nonRepoDir, { recursive: true, force: true });
  });

  it("rechaza paths invalidos (con '..'), sin invocar al harness", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const { client } = await setupClient({ harness });
    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "reproduce", repoPath: repoRoot, paths: ["../fuera"] },
    });
    expect(result.isError).toBe(true);
    expect(harness.lastSpec).toBeUndefined();
  });

  it("flujo completed: crea worktree real, cwd del spec = worktree (nunca repoRoot), rol tester, allowlist correcta, Envelope con worktree no-null", async () => {
    const harness = new FakeHarness((spec) => {
      writeFileSync(path.join(spec.cwd, "nuevo.test.ts"), "test('x', () => {});\n");
      return baseTaskResult();
    });
    const { client, telemetrySink } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "agrega nuevo.test.ts", repoPath: repoRoot },
    });

    expect(result.isError).toBeFalsy();
    expect(harness.lastSpec?.role).toBe("tester");
    expect(harness.lastSpec?.tools).toEqual(TESTER_TOOL_ALLOWLIST);
    expect(harness.lastSpec?.cwd).not.toBe(repoRoot);
    expect(harness.lastSpec?.cwd).toContain("task-fixed-id");

    const structured = result.structuredContent as {
      taskId: string;
      status: string;
      worktree: { path: string; branch: string; diffSummary: string };
      report: {
        summary: string;
        changedFiles: string[];
        tests: { command: string; passed: boolean } | null;
        warnings: string[];
        needsPremiumReview: true;
      };
    };
    expect(structured.taskId).toBe("task-fixed-id");
    expect(structured.status).toBe("completed");
    expect("escalation" in structured).toBe(false);
    expect(structured.worktree).not.toBeNull();
    expect(structured.worktree.path).toBe(harness.lastSpec?.cwd);
    expect(structured.worktree.branch).toBe("cheap-coder/task-fixed-id");
    expect(structured.report.changedFiles).toEqual(["nuevo.test.ts"]);
    expect(structured.report.tests).toEqual({ command: "npm test", passed: true });
    expect(structured.report.needsPremiumReview).toBe(true);

    // El working tree del usuario NUNCA se toco.
    expect(existsSync(path.join(repoRoot, "nuevo.test.ts"))).toBe(false);

    const content = result.content as Array<{ type: string; text?: string }>;
    expect(JSON.parse(content[0]!.text!)).toEqual(structured);

    expect(telemetrySink).toHaveLength(1);
    expect(telemetrySink[0]!.taskId).toBe("task-fixed-id");
    expect(telemetrySink[0]!.role).toBe("tester");
  });

  it("changedFiles/diffSummary se derivan de git, NUNCA del reporte del modelo", async () => {
    const harness = new FakeHarness((spec) => {
      writeFileSync(path.join(spec.cwd, "real.test.ts"), "test('y', () => {});\n");
      return baseTaskResult({
        modelOutput: {
          summary: "el modelo no reporta changedFiles: no es parte de workerReportSchema",
          tests: null,
          warnings: [],
          escalation: null,
        },
      });
    });
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "algo", repoPath: repoRoot },
    });

    const structured = result.structuredContent as { report: { changedFiles: string[] } };
    expect(structured.report.changedFiles).toEqual(["real.test.ts"]);
  });

  it("worktree preservado tras completed: el directorio y el archivo modificado siguen existiendo tras la llamada", async () => {
    let worktreePath = "";
    const harness = new FakeHarness((spec) => {
      worktreePath = spec.cwd;
      writeFileSync(path.join(spec.cwd, "persistido.test.ts"), "test('z', () => {});\n");
      return baseTaskResult();
    });
    const { client } = await setupClient({ harness });

    await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "algo", repoPath: repoRoot },
    });

    expect(existsSync(path.join(worktreePath, "persistido.test.ts"))).toBe(true);
  });

  it("si el tester hizo commits por su cuenta, se agrega un warning de servidor y los archivos commiteados entran en changedFiles", async () => {
    const harness = new FakeHarness((spec) => {
      writeFileSync(path.join(spec.cwd, "feature.test.ts"), "test('a', () => {});\n");
      git(spec.cwd, ["add", "-A"]);
      git(spec.cwd, ["commit", "-q", "-m", "commit del tester"]);
      return baseTaskResult();
    });
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "algo", repoPath: repoRoot },
    });

    const structured = result.structuredContent as {
      report: { warnings: string[]; changedFiles: string[] };
    };
    expect(structured.report.warnings.some((w) => /commit/i.test(w))).toBe(true);
    expect(structured.report.changedFiles).toContain("feature.test.ts");
  });

  it("escalationReason worker_declared: preserva worktree, Envelope status escalated, isError false", async () => {
    const harness = new FakeHarness(
      baseTaskResult({
        status: "escalated",
        escalationReason: "worker_declared",
        modelOutput: {
          summary: "no puedo arreglarlo sin tocar codigo de produccion",
          tests: null,
          warnings: [],
          escalation: { reason: "requiere cambio de produccion", detail: "el fix requeriria cambiar codigo de produccion en src/payroll/calc.ts" },
        },
      }),
    );
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "algo riesgoso", repoPath: repoRoot },
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      status: string;
      escalation: { reason: string; detail: string };
      worktree: { path: string };
    };
    expect(structured.status).toBe("escalated");
    expect(structured.escalation.reason).toBe("worker_declared");
    expect(structured.escalation.detail).toMatch(/produccion/);
    expect(existsSync(structured.worktree.path)).toBe(true);
  });

  it("escalationReason wall_timeout produce Envelope escalated con detail sintetico, preservando el worktree", async () => {
    const harness = new FakeHarness(
      baseTaskResult({ status: "escalated", escalationReason: "wall_timeout", modelOutput: null }),
    );
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "algo", repoPath: repoRoot },
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      escalation: { reason: string; detail: string };
      worktree: { path: string };
    };
    expect(structured.escalation.reason).toBe("wall_timeout");
    expect(structured.escalation.detail.length).toBeGreaterThan(0);
    expect(existsSync(structured.worktree.path)).toBe(true);
  });

  it("status error del tester con worktree limpio: se limpia el worktree (borrado) y no aparece structuredContent", async () => {
    const harness = new FakeHarness(
      baseTaskResult({
        status: "error",
        escalationReason: null,
        modelOutput: null,
        errorMessage: "El modelo no emitio JSON valido tras el turno de repair.",
      }),
    );
    const { client, telemetrySink } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "algo", repoPath: repoRoot },
    });

    expect(result.isError).toBe(true);
    expect((result as { structuredContent?: unknown }).structuredContent).toBeUndefined();
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]!.text).toMatch(/repair/);

    const worktreePath = path.join(reposRoot, ".cheap-coder", "worktrees", "task-fixed-id");
    expect(existsSync(worktreePath)).toBe(false);

    expect(telemetrySink).toHaveLength(1);
    expect(telemetrySink[0]!.accepted).toBe(false);
  });

  it("status error del tester con cambios sin commitear: preserva el worktree y menciona la ruta en el texto de error", async () => {
    const harness = new FakeHarness((spec) => {
      writeFileSync(path.join(spec.cwd, "sucio.test.ts"), "test('s', () => {});\n");
      return baseTaskResult({
        status: "error",
        escalationReason: null,
        modelOutput: null,
        errorMessage: "El subproceso runner crasheo.",
      });
    });
    const { client } = await setupClient({ harness });

    const result = await client.callTool({
      name: "cheap_coder_test",
      arguments: { task: "algo", repoPath: repoRoot },
    });

    expect(result.isError).toBe(true);
    const worktreePath = path.join(reposRoot, ".cheap-coder", "worktrees", "task-fixed-id");
    expect(existsSync(worktreePath)).toBe(true);
    const content = result.content as Array<{ type: string; text?: string }>;
    expect(content[0]!.text).toContain(worktreePath);
  });

  it("un override parcial de budget (solo maxToolCalls) conserva el maxWallTimeMs del rol tester", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const { client } = await setupClient({ harness });

    await client.callTool({
      name: "cheap_coder_test",
      arguments: {
        task: "algo",
        repoPath: repoRoot,
        budget: { maxToolCalls: 7 },
      },
    });

    expect(harness.lastSpec?.budget).toEqual({
      maxToolCalls: 7,
      maxWallTimeMs: roleConfig.budget.maxWallTimeMs,
    });
  });

  it("la escritura de telemetria nunca rompe la respuesta de la tool (appendTelemetry lanza)", async () => {
    const harness = new FakeHarness(baseTaskResult());
    const server = new McpServer({ name: "test", version: "0.0.0" });
    registerTestTool(server, {
      harness,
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
      name: "cheap_coder_test",
      arguments: { task: "x", repoPath: repoRoot },
    });
    expect(result.isError).toBeFalsy();
  });
});

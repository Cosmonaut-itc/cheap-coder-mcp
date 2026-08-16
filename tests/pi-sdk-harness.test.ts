import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PiSdkHarness } from "../src/harness/pi-sdk-harness.js";
import type { TaskSpec } from "../src/harness/types.js";

const baseSpec: TaskSpec = {
  taskId: "task-1",
  role: "scout",
  task: "explora esto",
  paths: [],
  constraints: [],
  cwd: "/repo",
  tools: ["read", "grep", "find", "ls"],
  budget: { maxToolCalls: 60, maxWallTimeMs: 300000 },
  model: {
    provider: "openrouter",
    model: "qwen/qwen3-coder-next",
    temperature: 0.1,
    providerRouting: { order: ["parasail"], allow_fallbacks: false },
  },
  prompt: "explora esto por favor",
};

const validRunnerPayload = {
  outcome: "completed",
  modelOutput: {
    summary: "resumen",
    importantSymbols: ["foo"],
    findings: [],
    recommendedNextSteps: [],
    escalation: null,
  },
  filesRead: ["src/a.ts"],
  toolCalls: 4,
  turns: 2,
  durationMs: 1500,
  usage: {
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 0,
    costUsd: 0.0004,
    provider: "parasail",
  },
  rawOutput: JSON.stringify({ summary: "resumen" }),
  errorMessage: null,
};

/** Child process falso: EventEmitter con stdout/stderr/stdin y kill() stub. */
function createFakeChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { write: vi.fn(), end: vi.fn() };
  child.kill = vi.fn();
  return child;
}

describe("PiSdkHarness", () => {
  const originalEnv = process.env.OPENROUTER_API_KEY;

  beforeEach(() => {
    process.env.OPENROUTER_API_KEY = "test-key-never-logged";
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalEnv;
    vi.useRealTimers();
  });

  function makeHarness(spawnFn: ReturnType<typeof vi.fn>) {
    return new PiSdkHarness({
      runnerPath: "/dist/harness/runner/run-scout-task.js",
      spawnFn: spawnFn as never,
      wallTimeSafetyMarginMs: 5000,
    });
  }

  it("falla sin llegar a spawnear si falta OPENROUTER_API_KEY", async () => {
    delete process.env.OPENROUTER_API_KEY;
    const spawnFn = vi.fn();
    const harness = makeHarness(spawnFn);

    const result = await harness.runTask(baseSpec);

    expect(spawnFn).not.toHaveBeenCalled();
    expect(result.status).toBe("error");
    expect(result.errorMessage).toMatch(/OPENROUTER_API_KEY/);
  });

  it("pasa la API key solo por env del spawn, nunca en argv", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(validRunnerPayload) + "\n"));
    child.emit("close", 0);
    await promise;

    const [, argv, spawnOptions] = spawnFn.mock.calls[0]!;
    expect(JSON.stringify(argv)).not.toContain("test-key-never-logged");
    expect((spawnOptions as { env: Record<string, string> }).env.OPENROUTER_API_KEY).toBe(
      "test-key-never-logged",
    );
  });

  it("escribe el TaskSpec como JSON en stdin del subproceso", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(validRunnerPayload) + "\n"));
    child.emit("close", 0);
    await promise;

    expect(child.stdin.write).toHaveBeenCalledWith(JSON.stringify(baseSpec));
    expect(child.stdin.end).toHaveBeenCalled();
  });

  it("mapea exit 0 sin escalation a status completed", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(validRunnerPayload) + "\n"));
    child.emit("close", 0);
    const result = await promise;

    expect(result.status).toBe("completed");
    expect(result.escalationReason).toBeNull();
    expect(result.filesRead).toEqual(["src/a.ts"]);
    expect(result.usage.provider).toBe("parasail");
  });

  it("mapea exit 0 con bloque escalation del modelo a status escalated/worker_declared", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);
    const payload = {
      ...validRunnerPayload,
      modelOutput: {
        ...validRunnerPayload.modelOutput,
        escalation: { reason: "ambiguo", detail: "requiere decision" },
      },
    };

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(payload) + "\n"));
    child.emit("close", 0);
    const result = await promise;

    expect(result.status).toBe("escalated");
    expect(result.escalationReason).toBe("worker_declared");
  });

  it("mapea exit 124 a escalated/wall_timeout", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);
    const payload = { ...validRunnerPayload, outcome: "wall_timeout", modelOutput: null };

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(payload) + "\n"));
    child.emit("close", 124);
    const result = await promise;

    expect(result.status).toBe("escalated");
    expect(result.escalationReason).toBe("wall_timeout");
  });

  it("mapea exit 125 a escalated/tool_call_budget", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);
    const payload = { ...validRunnerPayload, outcome: "tool_call_budget", modelOutput: null };

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(payload) + "\n"));
    child.emit("close", 125);
    const result = await promise;

    expect(result.status).toBe("escalated");
    expect(result.escalationReason).toBe("tool_call_budget");
  });

  it("mapea exit 126 (repair fallido) a status error", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);
    const payload = {
      ...validRunnerPayload,
      outcome: "invalid_output",
      modelOutput: null,
      errorMessage: "El modelo no emitio JSON valido tras el turno de repair.",
    };

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(payload) + "\n"));
    child.emit("close", 126);
    const result = await promise;

    expect(result.status).toBe("error");
    expect(result.errorMessage).toMatch(/repair/);
  });

  it("mapea un exit code fatal generico (1) a status error usando el payload", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);
    const payload = {
      ...validRunnerPayload,
      outcome: "fatal_error",
      modelOutput: null,
      errorMessage: "modelRuntime.getModel devolvio undefined",
    };

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(payload) + "\n"));
    child.emit("close", 1);
    const result = await promise;

    expect(result.status).toBe("error");
    expect(result.errorMessage).toMatch(/getModel/);
  });

  it("trata un evento 'error' de spawn (p.ej. ENOENT) como fallo de infra", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.emit("error", new Error("spawn ENOENT"));
    const result = await promise;

    expect(result.status).toBe("error");
    expect(result.errorMessage).toMatch(/ENOENT/);
  });

  it("trata stdout no parseable como JSON como fallo de infra, preservando la salida cruda", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from("esto no es json en absoluto"));
    child.emit("close", 0);
    const result = await promise;

    expect(result.status).toBe("error");
    expect(result.rawOutput).toContain("esto no es json");
  });

  it("sin runnerPath explicito, usa run-scout-task.js por defecto para role scout", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = new PiSdkHarness({ spawnFn: spawnFn as never, wallTimeSafetyMarginMs: 5000 });

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(validRunnerPayload) + "\n"));
    child.emit("close", 0);
    await promise;

    const [, argv] = spawnFn.mock.calls[0]!;
    expect((argv as string[])[0]).toMatch(/run-scout-task\.js$/);
  });

  it("sin runnerPath explicito, usa run-worker-task.js por defecto para role worker", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = new PiSdkHarness({ spawnFn: spawnFn as never, wallTimeSafetyMarginMs: 5000 });
    const workerSpec: TaskSpec = { ...baseSpec, role: "worker", tools: ["read", "bash", "edit", "write", "grep", "find", "ls"] };

    const promise = harness.runTask(workerSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(validRunnerPayload) + "\n"));
    child.emit("close", 0);
    await promise;

    const [, argv] = spawnFn.mock.calls[0]!;
    expect((argv as string[])[0]).toMatch(/run-worker-task\.js$/);
  });

  it("sin runnerPath explicito, usa run-tester-task.js por defecto para role tester", async () => {
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = new PiSdkHarness({ spawnFn: spawnFn as never, wallTimeSafetyMarginMs: 5000 });
    const testerSpec: TaskSpec = { ...baseSpec, role: "tester", tools: ["read", "bash", "edit", "write", "grep", "find", "ls"] };

    const promise = harness.runTask(testerSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;
    child.stdout.emit("data", Buffer.from(JSON.stringify(validRunnerPayload) + "\n"));
    child.emit("close", 0);
    await promise;

    const [, argv] = spawnFn.mock.calls[0]!;
    expect((argv as string[])[0]).toMatch(/run-tester-task\.js$/);
  });

  it("mata el subproceso si excede maxWallTimeMs + margen de seguridad", async () => {
    vi.useFakeTimers();
    const spawnFn = vi.fn(() => createFakeChild());
    const harness = makeHarness(spawnFn);

    const promise = harness.runTask(baseSpec);
    const child = spawnFn.mock.results[0]!.value as ReturnType<typeof createFakeChild>;

    await vi.advanceTimersByTimeAsync(baseSpec.budget.maxWallTimeMs + 5000 + 1);

    expect(child.kill).toHaveBeenCalled();

    // El close eventual (tras el kill) resuelve la promesa pendiente.
    child.emit("close", null);
    const result = await promise;
    expect(result.status).toBe("error");
  });
});

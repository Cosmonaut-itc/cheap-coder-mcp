import { describe, expect, it } from "vitest";
import { deriveFilesRead } from "../src/harness/runner/derive-files-read.js";

describe("deriveFilesRead", () => {
  const repoRoot = "/repo";

  it("extrae args.path de eventos tool_execution_start con toolName read", () => {
    const events = [
      { toolName: "read", args: { path: "/repo/src/a.ts" } },
      { toolName: "read", args: { path: "/repo/src/b.ts" } },
    ];
    expect(deriveFilesRead(events, repoRoot)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("ignora eventos de tools que no son read (grep, find, ls)", () => {
    const events = [
      { toolName: "grep", args: { path: "/repo/src" } },
      { toolName: "find", args: { path: "/repo" } },
      { toolName: "ls", args: { path: "/repo/src" } },
      { toolName: "read", args: { path: "/repo/src/a.ts" } },
    ];
    expect(deriveFilesRead(events, repoRoot)).toEqual(["src/a.ts"]);
  });

  it("deduplica rutas repetidas preservando el primer orden", () => {
    const events = [
      { toolName: "read", args: { path: "/repo/src/a.ts" } },
      { toolName: "read", args: { path: "/repo/src/b.ts" } },
      { toolName: "read", args: { path: "/repo/src/a.ts" } },
    ];
    expect(deriveFilesRead(events, repoRoot)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("mantiene rutas ya relativas tal cual", () => {
    const events = [{ toolName: "read", args: { path: "src/a.ts" } }];
    expect(deriveFilesRead(events, repoRoot)).toEqual(["src/a.ts"]);
  });

  it("mantiene rutas absolutas fuera del repoRoot sin modificar", () => {
    const events = [{ toolName: "read", args: { path: "/other/place/x.ts" } }];
    expect(deriveFilesRead(events, repoRoot)).toEqual(["/other/place/x.ts"]);
  });

  it("ignora eventos read sin args.path string valido", () => {
    const events = [
      { toolName: "read", args: {} },
      { toolName: "read", args: { path: 123 } },
      { toolName: "read", args: { path: "/repo/src/a.ts" } },
    ];
    expect(deriveFilesRead(events, repoRoot)).toEqual(["src/a.ts"]);
  });

  it("devuelve lista vacia sin eventos", () => {
    expect(deriveFilesRead([], repoRoot)).toEqual([]);
  });
});

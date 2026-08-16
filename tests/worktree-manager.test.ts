import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupWorktreeOnError,
  createWorktree,
  deriveWorktreeDiff,
} from "../src/worktree/manager.js";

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

describe("worktree/manager", () => {
  let reposRoot: string;
  let repoRoot: string;

  beforeEach(() => {
    reposRoot = mkdtempSync(path.join(tmpdir(), "cheap-coder-worktree-mgr-"));
    repoRoot = path.join(reposRoot, "repo");
    mkdirSync(repoRoot);
    initRepoWithCommit(repoRoot);
  });

  afterEach(() => {
    rmSync(reposRoot, { recursive: true, force: true });
  });

  describe("createWorktree", () => {
    it("crea el worktree con el taskId verbatim como directorio y branch cheap-coder/<taskId>", () => {
      const handle = createWorktree(repoRoot, "task-abc123");

      const expectedPath = path.join(reposRoot, ".cheap-coder", "worktrees", "task-abc123");
      expect(handle.path).toBe(expectedPath);
      expect(handle.branch).toBe("cheap-coder/task-abc123");
      expect(existsSync(handle.path)).toBe(true);
      expect(existsSync(path.join(handle.path, "README.md"))).toBe(true);
    });

    it("el baseSha capturado coincide con el HEAD del repo objetivo en el momento de la creacion", () => {
      const headSha = git(repoRoot, ["rev-parse", "HEAD"]);
      const handle = createWorktree(repoRoot, "task-base-sha");
      expect(handle.baseSha).toBe(headSha);
      expect(git(handle.path, ["rev-parse", "HEAD"])).toBe(headSha);
    });

    it("los cambios sin commitear del working tree del usuario NO son visibles en el worktree", () => {
      writeFileSync(path.join(repoRoot, "README.md"), "cambio local sin commitear\n");
      writeFileSync(path.join(repoRoot, "nuevo-sin-commitear.txt"), "contenido\n");

      const handle = createWorktree(repoRoot, "task-uncommitted");

      expect(readFileSync(path.join(handle.path, "README.md"), "utf-8")).toBe("hola\n");
      expect(existsSync(path.join(handle.path, "nuevo-sin-commitear.txt"))).toBe(false);

      // el working tree del usuario sigue intacto (no lo toco createWorktree)
      expect(readFileSync(path.join(repoRoot, "README.md"), "utf-8")).toBe(
        "cambio local sin commitear\n",
      );
    });

    it("es oportunista con `git worktree prune`: no falla si el registro de un worktree previo quedo obsoleto", () => {
      const first = createWorktree(repoRoot, "task-stale");
      // Simula un worktree "stale": se borra el directorio a mano, sin usar `git worktree remove`.
      rmSync(first.path, { recursive: true, force: true });

      expect(() => createWorktree(repoRoot, "task-after-stale")).not.toThrow();
    });
  });

  describe("deriveWorktreeDiff", () => {
    it("sin cambios: changedFiles vacio, workerCommitted false", () => {
      const handle = createWorktree(repoRoot, "task-clean");
      const diff = deriveWorktreeDiff(handle.path, handle.baseSha);

      expect(diff.changedFiles).toEqual([]);
      expect(diff.workerCommitted).toBe(false);
    });

    it("cambios sin commitear (incluye archivos nuevos untracked)", () => {
      const handle = createWorktree(repoRoot, "task-uncommitted-diff");
      writeFileSync(path.join(handle.path, "README.md"), "editado por el worker\n");
      writeFileSync(path.join(handle.path, "nuevo.ts"), "export const x = 1;\n");

      const diff = deriveWorktreeDiff(handle.path, handle.baseSha);

      expect(diff.changedFiles.sort()).toEqual(["README.md", "nuevo.ts"].sort());
      expect(diff.workerCommitted).toBe(false);
      expect(diff.diffSummary.length).toBeGreaterThan(0);
    });

    it("commits que el worker hizo por su cuenta se detectan comparando contra baseSha", () => {
      const handle = createWorktree(repoRoot, "task-committed");
      writeFileSync(path.join(handle.path, "feature.ts"), "export const feature = true;\n");
      git(handle.path, ["add", "-A"]);
      git(handle.path, ["commit", "-q", "-m", "el worker commiteo esto"]);

      const diff = deriveWorktreeDiff(handle.path, handle.baseSha);

      expect(diff.changedFiles).toContain("feature.ts");
      expect(diff.workerCommitted).toBe(true);
      expect(diff.diffSummary.length).toBeGreaterThan(0);
    });

    it("combina commits propios y cambios sin commitear posteriores sin duplicar archivos", () => {
      const handle = createWorktree(repoRoot, "task-mixed");
      writeFileSync(path.join(handle.path, "feature.ts"), "export const feature = true;\n");
      git(handle.path, ["add", "-A"]);
      git(handle.path, ["commit", "-q", "-m", "commit del worker"]);
      writeFileSync(path.join(handle.path, "feature.ts"), "export const feature = false;\n");
      writeFileSync(path.join(handle.path, "otro.ts"), "export const otro = 2;\n");

      const diff = deriveWorktreeDiff(handle.path, handle.baseSha);

      expect(diff.changedFiles.sort()).toEqual(["feature.ts", "otro.ts"].sort());
      expect(diff.workerCommitted).toBe(true);
    });
  });

  describe("cleanupWorktreeOnError", () => {
    it("elimina worktree y branch cuando esta limpio (sin cambios ni commits)", () => {
      const handle = createWorktree(repoRoot, "task-cleanup-clean");

      const result = cleanupWorktreeOnError(repoRoot, handle);

      expect(result.removed).toBe(true);
      expect(existsSync(handle.path)).toBe(false);
      const branches = git(repoRoot, ["branch", "--list", handle.branch]);
      expect(branches).toBe("");
    });

    it("conserva el worktree si tiene cambios sin commitear, y expone el motivo con la ruta", () => {
      const handle = createWorktree(repoRoot, "task-cleanup-dirty");
      writeFileSync(path.join(handle.path, "README.md"), "cambio sin commitear\n");

      const result = cleanupWorktreeOnError(repoRoot, handle);

      expect(result.removed).toBe(false);
      expect(result.reason).toContain(handle.path);
      expect(existsSync(handle.path)).toBe(true);
    });

    it("conserva el worktree si el worker hizo commits propios", () => {
      const handle = createWorktree(repoRoot, "task-cleanup-committed");
      writeFileSync(path.join(handle.path, "feature.ts"), "export const x = 1;\n");
      git(handle.path, ["add", "-A"]);
      git(handle.path, ["commit", "-q", "-m", "commit del worker"]);

      const result = cleanupWorktreeOnError(repoRoot, handle);

      expect(result.removed).toBe(false);
      expect(existsSync(handle.path)).toBe(true);
    });
  });
});

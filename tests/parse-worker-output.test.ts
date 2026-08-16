import { describe, expect, it } from "vitest";
import { parseWorkerOutput } from "../src/harness/runner/parse-worker-output.js";

const validPayload = {
  summary: "Se implemento el filtro por departamento.",
  tests: { command: "npm test", passed: true },
  warnings: [],
  escalation: null,
};

describe("parseWorkerOutput", () => {
  it("parsea JSON valido y limpio", () => {
    const result = parseWorkerOutput(JSON.stringify(validPayload));
    expect(result).toEqual(validPayload);
  });

  it("tolera el JSON envuelto en fences de markdown ```json ... ```", () => {
    const text = "```json\n" + JSON.stringify(validPayload) + "\n```";
    const result = parseWorkerOutput(text);
    expect(result).toEqual(validPayload);
  });

  it("tolera texto antes/despues del bloque JSON extrayendo entre { y }", () => {
    const text = `Listo, esto es lo que hice:\n${JSON.stringify(validPayload)}\nFin.`;
    const result = parseWorkerOutput(text);
    expect(result).toEqual(validPayload);
  });

  it("devuelve null con JSON invalido (sintaxis rota)", () => {
    expect(parseWorkerOutput("{ esto no es json")).toBeNull();
  });

  it("devuelve null si falta un campo requerido (summary)", () => {
    const { summary, ...rest } = validPayload;
    expect(parseWorkerOutput(JSON.stringify(rest))).toBeNull();
  });

  it("devuelve null con string vacio", () => {
    expect(parseWorkerOutput("")).toBeNull();
  });

  it("acepta tests: null (no se corrieron)", () => {
    const withNullTests = { ...validPayload, tests: null };
    expect(parseWorkerOutput(JSON.stringify(withNullTests))).toEqual(withNullTests);
  });

  it("acepta un reporte con bloque de escalada", () => {
    const withEscalation = {
      ...validPayload,
      escalation: { reason: "comando prohibido", detail: "requiere git push" },
    };
    expect(parseWorkerOutput(JSON.stringify(withEscalation))).toEqual(withEscalation);
  });
});

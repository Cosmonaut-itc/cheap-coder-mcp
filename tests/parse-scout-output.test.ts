import { describe, expect, it } from "vitest";
import { parseScoutOutput } from "../src/harness/runner/parse-scout-output.js";

const validPayload = {
  summary: "resumen",
  importantSymbols: ["a"],
  findings: [],
  recommendedNextSteps: [],
  escalation: null,
};

describe("parseScoutOutput", () => {
  it("parsea JSON valido y limpio", () => {
    const result = parseScoutOutput(JSON.stringify(validPayload));
    expect(result).toEqual(validPayload);
  });

  it("tolera el JSON envuelto en fences de markdown ```json ... ```", () => {
    const text = "```json\n" + JSON.stringify(validPayload) + "\n```";
    const result = parseScoutOutput(text);
    expect(result).toEqual(validPayload);
  });

  it("tolera texto antes/despues del bloque JSON extrayendo entre { y }", () => {
    const text = `Aqui esta mi analisis:\n${JSON.stringify(validPayload)}\nFin.`;
    const result = parseScoutOutput(text);
    expect(result).toEqual(validPayload);
  });

  it("devuelve null con JSON invalido (sintaxis rota)", () => {
    expect(parseScoutOutput("{ esto no es json")).toBeNull();
  });

  it("devuelve null si falta un campo requerido (summary)", () => {
    const { summary, ...rest } = validPayload;
    expect(parseScoutOutput(JSON.stringify(rest))).toBeNull();
  });

  it("devuelve null con string vacio", () => {
    expect(parseScoutOutput("")).toBeNull();
  });

  it("acepta un reporte con bloque de escalada", () => {
    const withEscalation = {
      ...validPayload,
      escalation: { reason: "ambiguo", detail: "necesita decision" },
    };
    expect(parseScoutOutput(JSON.stringify(withEscalation))).toEqual(withEscalation);
  });
});

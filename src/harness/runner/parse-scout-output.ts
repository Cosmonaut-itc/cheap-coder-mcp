import { scoutReportSchema, type ScoutReport } from "../types.js";
import { parseJsonReport } from "./parse-json-report.js";

/**
 * Intenta parsear y validar la salida final del scout contra
 * scoutReportSchema. Ver parseJsonReport (parse-json-report.js) para el
 * detalle de tolerancia a fences de markdown / texto accesorio.
 */
export function parseScoutOutput(text: string): ScoutReport | null {
  return parseJsonReport(text, scoutReportSchema);
}

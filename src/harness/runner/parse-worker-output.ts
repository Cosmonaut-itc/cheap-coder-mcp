import { workerReportSchema, type WorkerReport } from "../types.js";
import { parseJsonReport } from "./parse-json-report.js";

/**
 * Intenta parsear y validar la salida final del worker contra
 * workerReportSchema. Ver parseJsonReport (parse-json-report.js) para el
 * detalle de tolerancia a fences de markdown / texto accesorio.
 */
export function parseWorkerOutput(text: string): WorkerReport | null {
  return parseJsonReport(text, workerReportSchema);
}

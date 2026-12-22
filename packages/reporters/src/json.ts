import type { AnyReport } from './common.js';

/** The report itself is the machine-readable format. Its shape is versioned by `schemaVersion`. */
export function renderJson(report: AnyReport, { pretty = true }: { pretty?: boolean } = {}): string {
  return `${JSON.stringify(report, null, pretty ? 2 : undefined)}\n`;
}

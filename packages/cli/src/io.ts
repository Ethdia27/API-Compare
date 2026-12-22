import type { TextStyle } from '@apicompare/reporters';
import picocolors from 'picocolors';

/** Everything a command needs from its surroundings, so that commands can be tested in-process. */
export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  out(text: string): void;
  err(text: string): void;
  /** Whether standard output is a terminal. */
  interactive: boolean;
  width: number;
}

/** Codes are part of the interface: CI scripts depend on them. */
export const EXIT = {
  ok: 0,
  /** The comparison worked and the result exceeds a threshold. */
  failed: 1,
  /** Wrong usage, an invalid configuration or an unreadable specification. */
  error: 2,
} as const;

export class UsageError extends Error {
  override readonly name = 'UsageError';
}

export function processIo(): Io {
  return {
    cwd: process.cwd(),
    env: process.env,
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    interactive: process.stdout.isTTY === true,
    width: process.stdout.columns ?? 100,
  };
}

/** Follows the usual conventions: `NO_COLOR` and `FORCE_COLOR`, otherwise colours on terminals only. */
export function styleFor(io: Io, option: boolean | undefined): TextStyle {
  const { NO_COLOR, FORCE_COLOR } = io.env;
  const enabled = option ?? (NO_COLOR ? false : FORCE_COLOR ? FORCE_COLOR !== '0' : io.interactive);
  const { bold, dim, red, yellow, blue, green } = picocolors.createColors(enabled);
  return { bold, dim, red, yellow, blue, green };
}

/** Lays out rows as columns. Cells must not contain colour codes. */
export function table(rows: readonly (readonly string[])[], indent = '  '): string {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows
    .map(
      (row) =>
        indent + row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]!) : cell)).join('  '),
    )
    .map((line) => `${line.trimEnd()}\n`)
    .join('');
}

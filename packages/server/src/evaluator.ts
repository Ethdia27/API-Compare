import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  ApiCompare,
  type ComparisonReport,
  type Diagnostic,
  type SpecBundle,
  SpecParseError,
  type VerdictSettings,
} from '@apicompare/sdk';
import { HttpError, invalid } from './errors.js';

export interface SpecFacts {
  title: string;
  apiVersion: string;
  format: string;
  formatVersion: string;
  operations: number;
  types: number;
  problems: number;
}

export type Job =
  | { type: 'describe'; bundle: SpecBundle }
  | { type: 'compare'; before: SpecBundle; after: SpecBundle; settings: VerdictSettings };

export type JobResult =
  | { ok: true; value: SpecFacts | ComparisonReport }
  | { ok: false; message: string; diagnostics: Diagnostic[] };

/** Parsing and comparing are CPU-bound and work on input from outside, so they run away from the event loop. */
export interface Evaluator {
  describe(bundle: SpecBundle): Promise<SpecFacts>;
  compare(before: SpecBundle, after: SpecBundle, settings: VerdictSettings): Promise<ComparisonReport>;
  close(): Promise<void>;
}

/** Runs one job. Shared by the worker threads and the in-process evaluator. */
export function createRunner(api = new ApiCompare()): (job: Job) => Promise<JobResult> {
  return async (job) => {
    try {
      if (job.type === 'describe') {
        const document = await api.parse(job.bundle);
        return {
          ok: true,
          value: {
            title: document.info.title,
            apiVersion: document.info.version,
            format: document.format,
            formatVersion: document.formatVersion,
            operations: document.operations.length,
            types: document.types.length,
            problems: document.diagnostics.filter((d) => d.severity === 'error').length,
          },
        };
      }
      return { ok: true, value: await api.compare(job.before, job.after, job.settings) };
    } catch (error) {
      const diagnostics = error instanceof SpecParseError ? error.diagnostics : [];
      return { ok: false, message: (error as Error).message, diagnostics };
    }
  };
}

function fromRunner(
  run: (job: Job) => Promise<JobResult>,
  close: () => Promise<void> = async () => {},
): Evaluator {
  const unwrap = async <T>(job: Job): Promise<T> => {
    const result = await run(job);
    if (result.ok) return result.value as T;
    const details = result.diagnostics.map(
      (d) => d.message + (d.line === undefined ? '' : ` (line ${d.line})`),
    );
    throw invalid(result.message, details.slice(0, 20));
  };
  return {
    describe: (bundle) => unwrap({ type: 'describe', bundle }),
    compare: (before, after, settings) => unwrap({ type: 'compare', before, after, settings }),
    close,
  };
}

export const createInlineEvaluator = (api?: ApiCompare): Evaluator => fromRunner(createRunner(api));

interface Task {
  job: Job;
  resolve: (result: JobResult) => void;
  reject: (error: Error) => void;
}

/** @param size Number of threads. @param timeout Milliseconds after which a job is abandoned. */
export function createWorkerEvaluator(size: number, timeout: number, maxQueue = 200): Evaluator {
  const file = fileURLToPath(new URL('./worker.js', import.meta.url));
  if (!existsSync(file)) throw new Error('Worker threads need the compiled package. Run the build first.');
  const queue: Task[] = [];
  const idle: Worker[] = [];
  const all = new Set<Worker>();
  let closed = false;

  const next = (): void => {
    const task = queue[0];
    if (!task || closed) return;
    const worker = idle.pop() ?? (all.size < size ? start() : undefined);
    if (!worker) return;
    queue.shift();
    let timer: NodeJS.Timeout;
    const finish = (settle: () => void, reusable: boolean): void => {
      clearTimeout(timer);
      worker.removeAllListeners('message');
      worker.removeAllListeners('exit');
      if (reusable) idle.push(worker);
      else {
        all.delete(worker);
        void worker.terminate();
      }
      settle();
      next();
    };
    timer = setTimeout(() => {
      const error = new HttpError(
        422,
        'too_complex',
        `The comparison did not finish within ${timeout / 1000} s.`,
      );
      finish(() => task.reject(error), false);
    }, timeout);
    worker.once('message', (result: JobResult) => finish(() => task.resolve(result), true));
    // Covers crashes such as running out of memory. The pool replaces the thread with the next job.
    worker.once('exit', () => {
      const error = new HttpError(
        422,
        'too_complex',
        'The specification needs more memory than is available.',
      );
      finish(() => task.reject(error), false);
    });
    worker.postMessage(task.job);
  };

  const start = (): Worker => {
    const worker = new Worker(file, { resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    worker.on('error', () => {}); // Followed by `exit`, which is where jobs are settled.
    worker.unref();
    all.add(worker);
    return worker;
  };

  return fromRunner(
    (job) =>
      new Promise((resolve, reject) => {
        if (queue.length >= maxQueue) {
          reject(new HttpError(503, 'busy', 'Too many comparisons are waiting. Try again later.'));
          return;
        }
        queue.push({ job, resolve, reject });
        next();
      }),
    async () => {
      closed = true;
      for (const task of queue.splice(0))
        task.reject(new HttpError(503, 'busy', 'The server is shutting down.'));
      await Promise.all([...all].map((worker) => worker.terminate()));
    },
  );
}

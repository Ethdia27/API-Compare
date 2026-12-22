import { parentPort } from 'node:worker_threads';
import { createRunner, type Job } from './evaluator.js';

const run = createRunner();
parentPort?.on('message', async (job: Job) => parentPort?.postMessage(await run(job)));

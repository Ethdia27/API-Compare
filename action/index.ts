import { runAction } from '@apicompare/github';

process.exitCode = await runAction({ env: process.env, out: (text) => void process.stdout.write(text) });

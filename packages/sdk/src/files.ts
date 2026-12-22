import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { type ParseContext, SpecParseError, type SpecSource } from '@apicompare/core';

const run = promisify(execFile);
const MAX_FILE_SIZE = 64 * 1024 * 1024;

const isRemote = (uri: string): boolean => /^https?:\/\//i.test(uri);

export interface FileLoaderOptions {
  /** References must stay below this directory. Defaults to the working directory. */
  root?: string;
  allowRemote?: boolean;
  /** Directories for imports, relative to the root. They may lie outside of it. */
  importRoots?: readonly string[] | undefined;
}

export interface LoadedSource {
  source: SpecSource & { uri: string };
  context: ParseContext;
}

/** The specification does not exist at the given place, as opposed to being unreadable or invalid. */
export class SpecNotFoundError extends SpecParseError {}

/** Reads a specification from disk or, when allowed, from a URL. */
export async function loadFile(file: string, options: FileLoaderOptions = {}): Promise<LoadedSource> {
  const base = path.resolve(options.root ?? '.');
  const allowRemote = options.allowRemote ?? false;
  const importRoots = (options.importRoots ?? []).map((dir) => path.resolve(base, dir));
  if (isRemote(file)) {
    // Naming a URL is consent to load it. References inside the document still need the option.
    return {
      source: { uri: file, content: await download(file) },
      context: { loadExternal: externalLoader(base, [], allowRemote) },
    };
  }
  const absolute = path.resolve(base, file);
  // A file outside the project may refer to its neighbours, but gives no access to anything else.
  const root = isInside(base, absolute) ? base : path.dirname(absolute);
  return {
    source: { uri: toUri(root, absolute), content: await readText(absolute, file) },
    context: {
      loadExternal: externalLoader(root, importRoots, allowRemote),
      importRoots: importRoots.map((dir) => toUri(root, dir)),
    },
  };
}

/** Relative to the root with forward slashes, so that reports are the same on every machine. */
export function toUri(root: string, absolute: string): string {
  const shown = isInside(root, absolute) ? path.relative(root, absolute) : absolute;
  return shown.split(path.sep).join('/');
}

function isInside(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function externalLoader(
  root: string,
  importRoots: readonly string[],
  allowRemote: boolean,
): NonNullable<ParseContext['loadExternal']> {
  return async (uri) => {
    if (isRemote(uri)) {
      if (!allowRemote) throw new SpecParseError('Remote references are not allowed.', [], uri);
      return { uri, content: await download(uri) };
    }
    if (/^[a-z][a-z0-9+.-]+:/i.test(uri)) throw new SpecParseError('Unsupported kind of reference.', [], uri);
    const absolute = path.resolve(root, uri);
    await assertAllowed([root, ...importRoots], absolute, uri);
    return { uri, content: await readText(absolute, uri) };
  };
}

/** A specification from elsewhere must not be able to read arbitrary files, not even through a symbolic link. */
async function assertAllowed(directories: string[], absolute: string, uri: string): Promise<void> {
  const allowed = directories.filter((directory) => isInside(directory, absolute));
  // A file that does not exist is reported by the read that follows.
  const real = await realpath(absolute).catch(() => undefined);
  const realDirectories = await Promise.all(allowed.map((directory) => realpath(directory)));
  if (allowed.length === 0 || (real !== undefined && !realDirectories.some((d) => isInside(d, real)))) {
    throw new SpecParseError('The reference leaves the project directory.', [], uri);
  }
}

async function readText(absolute: string, shown: string): Promise<string> {
  try {
    const info = await stat(absolute);
    if (info.isDirectory()) throw new SpecParseError(`${shown} is a directory.`, [], shown);
    if (info.size > MAX_FILE_SIZE) throw new SpecParseError(`${shown} is larger than 64 MiB.`, [], shown);
    return await readFile(absolute, 'utf8');
  } catch (error) {
    if (error instanceof SpecParseError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SpecNotFoundError(`${shown} does not exist.`, [], shown);
    }
    throw new SpecParseError((error as Error).message, [], shown);
  }
}

async function download(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    throw new SpecParseError(`${url} could not be downloaded: ${(error as Error).message}`, [], url);
  }
  if (!response.ok) throw new SpecParseError(`${url} answered with status ${response.status}.`, [], url);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_FILE_SIZE) throw new SpecParseError(`${url} is larger than 64 MiB.`, [], url);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Reads a specification as it was at a git revision, including the files it refers to. */
export async function loadFromGit(
  ref: string,
  file: string,
  options: Pick<FileLoaderOptions, 'root' | 'importRoots'> = {},
): Promise<LoadedSource> {
  const root = path.resolve(options.root ?? '.');
  // `git show` would take a leading dash for an option and a colon for the start of the path.
  if (!/^[\w./@{}^~+][\w./@{}^~+-]*$/.test(ref))
    throw new SpecParseError(`"${ref}" is not a valid git revision.`);
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]).catch(() => {
    throw new SpecParseError(
      `The git revision "${ref}" does not exist here. In CI, check that it was fetched.`,
    );
  });
  const show = async (uri: string): Promise<string> => {
    const inRepository = path.posix.join(prefix, uri);
    if (path.posix.isAbsolute(uri) || inRepository.startsWith('../')) {
      throw new SpecParseError('The reference leaves the repository.', [], uri);
    }
    const object = `${ref}:${inRepository}`;
    const type = await git(root, ['cat-file', '-t', '--end-of-options', object]).catch(() => undefined);
    if (type?.trim() !== 'blob') throw new SpecNotFoundError(`${uri} does not exist at ${ref}.`, [], uri);
    return git(root, ['cat-file', 'blob', '--end-of-options', object]);
  };
  const uri = toUri(root, path.resolve(root, file));
  return {
    source: { uri, content: await show(uri) },
    context: {
      importRoots: (options.importRoots ?? []).map((dir) => toUri(root, path.resolve(root, dir))),
      loadExternal: async (external) => {
        if (/^[a-z][a-z0-9+.-]+:/i.test(external)) {
          throw new SpecParseError('Only files of the repository can be loaded from git.', [], external);
        }
        return { uri: external, content: await show(external) };
      },
    },
  };
}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await run('git', args, { cwd, maxBuffer: MAX_FILE_SIZE, encoding: 'utf8' });
    return stdout;
  } catch (error) {
    const { stderr, code } = error as { stderr?: string; code?: string | number };
    if (code === 'ENOENT') throw new SpecParseError('git is not installed or the directory does not exist.');
    const reason = stderr
      ?.trim()
      .split('\n')[0]
      ?.replace(/^fatal: /, '');
    throw new SpecParseError(`git: ${reason || (error as Error).message}`);
  }
}

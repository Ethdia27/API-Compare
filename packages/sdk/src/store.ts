import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { compareStrings } from '@apicompare/core';
import { z } from 'zod';
import { bundleSchema, type SpecBundle } from './bundle.js';

const versionSchema = z.strictObject({
  label: z.string().min(1),
  /** Version stated in the specification. */
  apiVersion: z.string(),
  format: z.string(),
  digest: z.string(),
  savedAt: z.string(),
  file: z.string(),
});

const indexSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Label of the version that new specifications are compared with. */
  baseline: z.string().optional(),
  /** In the order in which they were saved. */
  versions: z.array(versionSchema),
});

export type StoredVersion = z.output<typeof versionSchema>;
type Index = z.output<typeof indexSchema>;

export class StoreError extends Error {
  override readonly name = 'StoreError';
}

export interface SaveOptions {
  label?: string;
  apiVersion: string;
  /** Makes the version the baseline. Defaults to true. */
  baseline?: boolean;
  /** Replaces a version with the same label and different content. */
  force?: boolean;
  now?: Date;
}

/**
 * Version history of specifications in a directory, meant to be committed. Each service has an index and one
 * file per version, both plain JSON, so that reviews show what changed.
 */
export class VersionStore {
  constructor(readonly directory: string) {}

  async services(): Promise<string[]> {
    const catalog = await this.readJson(path.join(this.directory, 'services.json'));
    return z.array(z.string()).catch([]).parse(catalog).sort(compareStrings);
  }

  async list(service: string): Promise<{ baseline?: string; versions: StoredVersion[] }> {
    const { baseline, versions } = await this.index(service);
    return { versions, ...(baseline !== undefined && { baseline }) };
  }

  /** Returns the stored version and whether it is new. Saving identical content again changes nothing. */
  async save(
    service: string,
    bundle: SpecBundle,
    options: SaveOptions,
  ): Promise<{ version: StoredVersion; created: boolean }> {
    const index = await this.index(service);
    const label = options.label ?? (options.apiVersion || `v${index.versions.length + 1}`);
    assertLabel(label);
    const digest = digestOf(bundle);
    const existing = index.versions.find((v) => v.label === label);
    if (existing && existing.digest !== digest && !options.force) {
      throw new StoreError(
        `Version "${label}" of ${service} already exists with different content. ` +
          'Choose another label or replace it explicitly.',
      );
    }
    const makeBaseline = options.baseline ?? true;
    if (existing?.digest === digest) {
      if (makeBaseline && index.baseline !== label)
        await this.writeIndex(service, { ...index, baseline: label });
      return { version: existing, created: false };
    }
    const version: StoredVersion = {
      label,
      apiVersion: options.apiVersion,
      format: bundle.format ?? 'unknown',
      digest,
      savedAt: (options.now ?? new Date()).toISOString(),
      file: `${fileName(label)}.json`,
    };
    const directory = this.serviceDirectory(service);
    await mkdir(directory, { recursive: true });
    await writeAtomically(path.join(directory, version.file), `${JSON.stringify(bundle, null, 2)}\n`);
    const versions = existing
      ? index.versions.map((v) => (v.label === label ? version : v))
      : [...index.versions, version];
    await this.writeIndex(service, {
      schemaVersion: 1,
      versions,
      ...(makeBaseline ? { baseline: label } : index.baseline !== undefined && { baseline: index.baseline }),
    });
    const services = await this.services();
    if (!services.includes(service)) {
      const next = [...services, service].sort(compareStrings);
      await writeAtomically(path.join(this.directory, 'services.json'), `${JSON.stringify(next, null, 2)}\n`);
    }
    return { version, created: true };
  }

  /** Loads a version by label, or the baseline. `undefined` when the service has no baseline yet. */
  async load(
    service: string,
    label?: string,
  ): Promise<{ version: StoredVersion; bundle: SpecBundle } | undefined> {
    const index = await this.index(service);
    const wanted = label ?? index.baseline;
    if (wanted === undefined) return undefined;
    const version = index.versions.find((v) => v.label === wanted);
    if (!version) {
      const known = index.versions.map((v) => v.label).join(', ') || 'none';
      throw new StoreError(`${service} has no stored version "${wanted}". Stored versions: ${known}.`);
    }
    const content = await this.readJson(
      path.join(this.serviceDirectory(service), path.basename(version.file)),
    );
    const bundle = bundleSchema.safeParse(content);
    if (!bundle.success) throw new StoreError(`The stored version "${wanted}" of ${service} is damaged.`);
    return { version, bundle: bundle.data as SpecBundle };
  }

  async setBaseline(service: string, label: string): Promise<void> {
    const index = await this.index(service);
    if (!index.versions.some((v) => v.label === label)) {
      throw new StoreError(`${service} has no stored version "${label}".`);
    }
    await this.writeIndex(service, { ...index, baseline: label });
  }

  async remove(service: string, label: string): Promise<void> {
    const index = await this.index(service);
    const version = index.versions.find((v) => v.label === label);
    if (!version) throw new StoreError(`${service} has no stored version "${label}".`);
    if (index.baseline === label) {
      throw new StoreError(`"${label}" is the baseline of ${service}. Choose another baseline first.`);
    }
    await this.writeIndex(service, { ...index, versions: index.versions.filter((v) => v !== version) });
    await rm(path.join(this.serviceDirectory(service), path.basename(version.file)), { force: true });
  }

  private serviceDirectory(service: string): string {
    return path.join(this.directory, fileName(service));
  }

  private async index(service: string): Promise<Index> {
    const file = path.join(this.serviceDirectory(service), 'index.json');
    const content = await this.readJson(file);
    if (content === undefined) return { schemaVersion: 1, versions: [] };
    const result = indexSchema.safeParse(content);
    if (!result.success) throw new StoreError(`${file} is not a valid version index.`);
    return result.data;
  }

  private writeIndex(service: string, index: Index): Promise<void> {
    const { schemaVersion, baseline, versions } = index;
    const ordered = { schemaVersion, ...(baseline !== undefined && { baseline }), versions };
    return writeAtomically(
      path.join(this.serviceDirectory(service), 'index.json'),
      `${JSON.stringify(ordered, null, 2)}\n`,
    );
  }

  private async readJson(file: string): Promise<unknown> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new StoreError(`${file} is not valid JSON.`);
    }
  }
}

export function digestOf(bundle: SpecBundle): string {
  const { uri, content, files, format = '' } = bundle;
  const hash = createHash('sha256');
  const names = Object.keys(files).sort(compareStrings);
  // Lengths keep the boundaries between the parts unambiguous.
  for (const part of [uri, format, content, ...names.flatMap((n) => [n, files[n]!])]) {
    hash.update(`${Buffer.byteLength(part)}:`).update(part);
  }
  return `sha256:${hash.digest('hex')}`;
}

function assertLabel(label: string): void {
  if (label.length > 200 || /[\p{Cc}]/u.test(label) || label.trim() !== label) {
    throw new StoreError(`"${label}" cannot be used as a label.`);
  }
}

/** Keeps readable names readable and distinct names distinct, also on case-insensitive file systems. */
function fileName(name: string): string {
  const safe = name
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .slice(0, 80);
  if (safe === name && safe === safe.toLowerCase() && safe !== 'index') return safe;
  return `${safe || 'x'}-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`;
}

/** Readers see the old file or the new one, never half of it. */
async function writeAtomically(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: 'wx' });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

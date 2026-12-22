import { type ParseContext, SpecParseError, type SpecSource } from '@apicompare/core';
import { resolveUri } from '@apicompare/json-schema';
import { z } from 'zod';

/**
 * A specification with every file it refers to, in source form. Bundles are what baselines and the server
 * store: they stay readable, and they survive changes of the internal representation.
 */
export interface SpecBundle {
  /** File name of the entry document. References resolve relative to it. */
  uri: string;
  content: string;
  /** Referenced files by the URI under which the adapter asked for them. */
  files: Record<string, string>;
  /** Adapter id, when it should not be detected. */
  format?: string;
  importRoots?: string[];
}

export const bundleSchema = z
  .strictObject({
    uri: z.string().min(1).max(1000),
    content: z.string().min(1),
    files: z.record(z.string().min(1).max(1000), z.string()).default({}),
    format: z.string().min(1).max(100).optional(),
    importRoots: z.array(z.string().max(1000)).max(50).optional(),
  })
  .meta({ id: 'SpecBundle' });

/** Loads a bundle from memory. Nothing outside the bundle can be reached. */
export function bundleContext(bundle: SpecBundle): ParseContext {
  return {
    ...(bundle.importRoots && { importRoots: bundle.importRoots }),
    loadExternal: async (uri) => {
      if (Object.hasOwn(bundle.files, uri)) return { uri, content: bundle.files[uri]! };
      const wanted = resolveUri('', uri);
      for (const [name, content] of Object.entries(bundle.files)) {
        if (resolveUri('', name) === wanted) return { uri, content };
      }
      throw new SpecParseError('The file is not part of the bundle.', [], uri);
    },
  };
}

/** Wraps a loader and records what passes through it. */
export function recordingContext(context: ParseContext, files: Record<string, string>): ParseContext {
  const { loadExternal } = context;
  if (!loadExternal) return context;
  return {
    ...context,
    loadExternal: async (uri): Promise<SpecSource> => {
      const source = await loadExternal(uri);
      files[uri] = source.content;
      return source;
    },
  };
}

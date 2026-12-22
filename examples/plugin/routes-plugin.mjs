// A plugin that adds a specification format and a rule. See docs/plugins.md.
import { createDocument, createOperation, definePlugin, SpecParseError } from '@apicompare/core';

const API = /^api (\w+) (\S+)$/;
const TYPE = /^type (\w+) \{(.*)\}$/;
const ROUTE = /^(GET|POST|PUT|DELETE) (\S+)(?: (\w+))? -> (\w+)$/;

/**
 * Reads a small line-based format:
 *
 *   api Warehouse 1.0
 *   type Shelf { id: string, weight?: number, _debug?: string }
 *   GET /shelves/{id} -> Shelf
 *   POST /shelves Shelf -> Shelf
 */
const routesAdapter = {
  id: 'routes',
  name: 'Route list',
  extensions: ['.routes'],

  // Between 0 and 1. The adapter with the highest confidence reads the file.
  detect: ({ uri = '', content }) => (uri.endsWith('.routes') ? 1 : /^api \w+ \S+$/m.test(content) ? 0.6 : 0),

  async parse({ content, uri }) {
    const document = createDocument({ format: 'routes', formatVersion: '1' });
    const problems = [];

    const typeOf = (name) =>
      ['string', 'integer', 'number', 'boolean'].includes(name)
        ? { kind: 'scalar', scalar: name }
        : { kind: 'ref', name };
    const body = (name) => [{ mediaType: 'application/json', type: typeOf(name) }];

    for (const [index, raw] of content.split(/\r?\n/).entries()) {
      const line = raw.replace(/#.*/, '').trim();
      // Reports link to this position. It can be anything that identifies the place in the file.
      const source = `#L${index + 1}`;
      if (line === '') continue;
      const [api, type, route] = [API.exec(line), TYPE.exec(line), ROUTE.exec(line)];
      if (api) {
        document.info = { title: api[1], version: api[2] };
      } else if (type) {
        const properties = [...type[2].matchAll(/(\w+)(\??): *(\w+)/g)].map(([, name, optional, of]) => ({
          name,
          type: typeOf(of),
          required: optional === '',
          source,
        }));
        document.types.push({
          name: type[1],
          type: { kind: 'object', properties, additional: true },
          source,
        });
      } else if (route) {
        const [, method, path, request, response] = route;
        document.operations.push(
          createOperation({
            // Renaming a path parameter does not affect clients, so its name is not part of the identity.
            id: `${method} ${path.replace(/\{\w+\}/g, '{}')}`,
            kind: 'http',
            label: `${method} ${path}`,
            group: path,
            source,
            ...(request && { request: { required: true, content: body(request) } }),
            responses: [{ status: '200', outcome: 'success', content: body(response), headers: [] }],
          }),
        );
      } else {
        problems.push({
          severity: 'error',
          code: 'syntax',
          message: `Cannot read "${line}".`,
          line: index + 1,
        });
      }
    }
    if (problems.length > 0) throw new SpecParseError(problems[0].message, problems, uri);
    return document;
  },
};

export default definePlugin({
  name: 'routes',
  adapters: [routesAdapter],
  // Consulted before the built-in rules, for every format.
  rules: [
    {
      id: 'internal-field-removed',
      codes: ['property.removed'],
      when: (fact) => fact.location.path.at(-1)?.startsWith('_') ?? false,
      compatibility: 'compatible',
      severity: 'info',
      summary: 'A field that is internal by convention was removed.',
      explanation: 'Fields starting with an underscore are not part of the contract.',
    },
  ],
});

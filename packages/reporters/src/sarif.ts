import { type Change, type Compatibility, VERSION } from '@apicompare/core';
import { type AnyReport, servicesOf, spans } from './common.js';

export interface SourceLocation {
  uri: string;
  line?: number;
  column?: number;
}

/** Finds the place in the specification files that belongs to a change. Provided by the host, which has the files. */
export type Locate = (service: string, change: Change) => SourceLocation | undefined;

const LEVELS: Record<Compatibility, string> = {
  breaking: 'error',
  risky: 'warning',
  behavioural: 'note',
  compatible: 'none',
};

/** SARIF 2.1.0, understood by GitHub code scanning and most editors. Compatible changes are left out. */
export function renderSarif(report: AnyReport, { locate }: { locate?: Locate } = {}): string {
  const rules = new Map<string, { id: string; shortDescription: { text: string }; helpUri: string }>();
  const results = servicesOf(report).flatMap((service) =>
    (service.report?.changes ?? [])
      .filter((change) => change.compatibility !== 'compatible')
      .map((change) => {
        if (!rules.has(change.ruleId)) {
          rules.set(change.ruleId, {
            id: change.ruleId,
            shortDescription: { text: change.ruleId.replaceAll('-', ' ') },
            helpUri: `https://github.com/Ethdia27/API-Compare/blob/main/docs/rules.md#${change.ruleId}`,
          });
        }
        const location = locate?.(service.name, change);
        return {
          ruleId: change.ruleId,
          level: LEVELS[change.compatibility],
          message: { text: `${plain(change.title)} (${change.path}). ${plain(change.explanation)}` },
          partialFingerprints: { 'apicompare/v1': change.id },
          properties: { service: service.name, severity: change.severity, risk: change.risk.score },
          ...(location && {
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: encodeURI(location.uri) },
                  region: {
                    startLine: location.line ?? 1,
                    ...(location.column && { startColumn: location.column }),
                  },
                },
              },
            ],
          }),
          ...(change.suppression && {
            suppressions: [{ kind: 'external', justification: change.suppression.reason }],
          }),
        };
      }),
  );
  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'APICompare',
            version: VERSION,
            informationUri: 'https://github.com/Ethdia27/API-Compare',
            rules: [...rules.values()],
          },
        },
        results,
      },
    ],
  };
  return `${JSON.stringify(sarif, null, 2)}\n`;
}

function plain(text: string): string {
  return spans(text)
    .map((s) => s.text)
    .join('');
}

import { type AnyReport, servicesOf } from './common.js';

/** JUnit XML, so that CI systems without a dedicated integration can display the outcome. */
export function renderJUnit(report: AnyReport): string {
  const suites = servicesOf(report).map((service) => {
    if (!service.report) {
      const body =
        service.status === 'failed' ? `<error message="${xml(service.message ?? '')}"/>` : '<skipped/>';
      return suite(service.name, 1, 0, [
        `<testcase classname="${xml(service.name)}" name="comparison">${body}</testcase>`,
      ]);
    }
    const { violations, changes } = service.report;
    const cases = changes.map((change) => {
      const open = `<testcase classname="${xml(service.name)}" name="${xml(`${change.title} (${change.path})`)}"`;
      if (change.suppression)
        return `${open}><skipped message="${xml(change.suppression.reason)}"/></testcase>`;
      if (change.compatibility !== 'breaking') return `${open}/>`;
      return `${open}><failure type="${xml(change.ruleId)}" message="${xml(change.explanation)}">${xml(change.suggestion ?? '')}</failure></testcase>`;
    });
    // Thresholds can fail a build without any single change being breaking.
    cases.push(
      violations.length === 0
        ? `<testcase classname="${xml(service.name)}" name="thresholds"/>`
        : `<testcase classname="${xml(service.name)}" name="thresholds"><failure message="${xml(violations.map((v) => v.message).join(' '))}"/></testcase>`,
    );
    const failures = cases.filter((c) => c.includes('<failure')).length;
    return suite(service.name, cases.length, failures, cases);
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="APICompare">\n${suites.join('\n')}\n</testsuites>\n`;
}

function suite(name: string, tests: number, failures: number, cases: string[]): string {
  return `  <testsuite name="${xml(name)}" tests="${tests}" failures="${failures}">\n${cases.map((c) => `    ${c}`).join('\n')}\n  </testsuite>`;
}

function xml(text: string): string {
  return text
    .replace(/(?![\t\n\r])\p{Cc}|[\uFFFE\uFFFF]|\p{Cs}/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

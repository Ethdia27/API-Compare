import type { Change, SemverBump, VersionAdvice } from './report.js';

const ORDER: SemverBump[] = ['none', 'patch', 'minor', 'major'];

/** Derives the smallest version bump that honours semantic versioning for the given changes. */
export function adviseVersion(changes: readonly Change[], before: string, after: string): VersionAdvice {
  const active = changes.filter((c) => c.suppression === undefined && c.code !== 'api.version.changed');
  const from = parse(before);
  const to = parse(after);
  let recommended: SemverBump = 'none';
  let why = 'Nothing in the contract changed.';
  if (active.some((c) => c.compatibility === 'breaking')) {
    recommended = 'major';
    why = 'Existing clients can break.';
  } else if (
    active.some(
      (c) => c.compatibility !== 'compatible' || /\.added$|^enum|\.relaxed$|became-optional$/.test(c.code),
    )
  ) {
    recommended = 'minor';
    why = 'The contract was extended or its behaviour changed.';
  } else if (active.length > 0) {
    recommended = 'patch';
    why = 'Only details that do not affect clients changed.';
  }
  // Before 1.0.0 semantic versioning reserves the minor number for breaking changes.
  if (from?.[0] === 0 && recommended === 'major') {
    recommended = 'minor';
    why += ' Versions below 1.0.0 signal this with a minor bump.';
  }
  if (!from || !to) return { recommended, explanation: why };

  const declared: SemverBump =
    to[0] !== from[0] ? 'major' : to[1] !== from[1] ? 'minor' : to[2] !== from[2] ? 'patch' : 'none';
  const downgraded =
    to[0] < from[0] || (to[0] === from[0] && (to[1] < from[1] || (to[1] === from[1] && to[2] < from[2])));
  const sufficient = !downgraded && ORDER.indexOf(declared) >= ORDER.indexOf(recommended);
  const verdict = downgraded
    ? ` The version went backwards from ${before} to ${after}.`
    : sufficient
      ? ''
      : declared === 'none'
        ? ` The version is still ${after}.`
        : ` ${before} to ${after} is only a ${declared} bump.`;
  return { recommended, declared, sufficient, explanation: why + verdict };
}

function parse(version: string): [number, number, number] | undefined {
  const match = /^v?(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?(?:[-+].*)?$/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)] : undefined;
}

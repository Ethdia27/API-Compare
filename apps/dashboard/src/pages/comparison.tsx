import {
  type Change,
  COMPATIBILITIES,
  type Compatibility,
  formatValue,
  type JsonValue,
} from '@apicompare/core';
import { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { type Comparison, enc, request, useApi, useCan, useSend } from '../api.js';
import {
  Button,
  count,
  Empty,
  Icon,
  LABELS,
  Loaded,
  Problem,
  Rich,
  Status,
  Verdict,
  When,
} from '../ui/basics.js';
import { ExceptionDialog } from './project.js';

const FORMATS = ['html', 'markdown', 'json', 'sarif', 'junit'];

export function ComparisonPage() {
  const { project = '', id = '' } = useParams();
  const path = `/projects/${enc(project)}/comparisons/${enc(id)}`;
  const comparison = useApi<Comparison>(path);
  const canEdit = useCan('editor');
  const evaluate = useSend(() => request('POST', `${path}/evaluate`));
  return (
    <Loaded query={comparison}>
      {(data) => (
        <>
          <p className="crumbs">
            <Link to="/">Projects</Link> / <Link to={`/projects/${project}`}>{project}</Link> /{' '}
            <Link to={`/projects/${project}/comparisons`}>Comparisons</Link>
          </p>
          <header className="page-head">
            <div>
              <h1>
                {data.old} → {data.new}
              </h1>
              <Provenance comparison={data} />
            </div>
            <div className="actions">
              <details className="menu">
                <summary className="button secondary">Download</summary>
                <ul>
                  {FORMATS.map((format) => (
                    <li key={format}>
                      <a href={`/api/v1${path}/report?format=${format}`} download>
                        {format === 'html'
                          ? 'HTML'
                          : format === 'markdown'
                            ? 'Markdown'
                            : format.toUpperCase()}
                      </a>
                    </li>
                  ))}
                </ul>
              </details>
              {canEdit && (
                <Button
                  busy={evaluate.isPending}
                  onClick={() => evaluate.mutate(undefined)}
                  title="Applies the current rules and exceptions"
                >
                  Evaluate again
                </Button>
              )}
            </div>
          </header>
          <Problem error={evaluate.error} />
          <Summary comparison={data} />
          <Changes comparison={data} onAccepted={() => evaluate.mutate(undefined)} />
        </>
      )}
    </Loaded>
  );
}

function Provenance({
  comparison: { origin, createdBy, createdAt, evaluatedAt, report },
}: {
  comparison: Comparison;
}) {
  const source = [
    origin.pullRequest && `pull request #${origin.pullRequest}`,
    origin.branch && `branch ${origin.branch}`,
    origin.commit && `commit ${origin.commit.slice(0, 8)}`,
  ].filter(Boolean);
  return (
    <p className="muted">
      {report.new.format} {report.new.formatVersion}, created by {createdBy} on{' '}
      <When date={createdAt} precise />
      {source.length > 0 && <> for {source.join(', ')}</>}
      {origin.url && (
        <>
          {' '}
          (
          <a href={origin.url} rel="noreferrer">
            open
          </a>
          )
        </>
      )}
      {evaluatedAt !== createdAt && (
        <>
          , evaluated again on <When date={evaluatedAt} precise />
        </>
      )}
    </p>
  );
}

function Summary({ comparison }: { comparison: Comparison }) {
  const { report } = comparison;
  const { summary, risk, version } = report;
  const errors = [report.old, report.new].flatMap((d) => d.diagnostics.filter((x) => x.severity === 'error'));
  return (
    <section className="summary">
      <div className="summary-risk">
        <p className="hero">
          {risk.score}
          <span className="muted">risk out of 100, {risk.level}</span>
        </p>
        <Verdict passed={report.passed} />
      </div>
      <div>
        <ul className="counts">
          {COMPATIBILITIES.map((c) => (
            <li key={c}>
              <Icon kind={c} />
              <b>{summary.compatibility[c]}</b> {LABELS[c]}
            </li>
          ))}
          {summary.suppressed > 0 && (
            <li className="muted">
              <b>{summary.suppressed}</b> Accepted
            </li>
          )}
        </ul>
        <p>
          <Rich text={risk.explanation} />
        </p>
        <p>
          Recommended version bump: <strong>{version.recommended}</strong>
          {version.sufficient === false && (
            <>
              . <Status kind="risky">{version.explanation}</Status>
            </>
          )}
        </p>
        {report.violations.map((v) => (
          <p key={v.threshold}>
            <Status kind="breaking">{v.message}</Status>
          </p>
        ))}
        {report.notices.map((notice) => (
          <p key={notice}>
            <Status kind="risky">{notice}</Status>
          </p>
        ))}
        {errors.length > 0 && (
          <details>
            <summary>
              <Status kind="risky">
                {count(errors.length, 'problem')} in the specifications. The comparison may be incomplete.
              </Status>
            </summary>
            <ul>
              {errors.map((d) => (
                <li key={`${d.pointer}${d.message}`}>
                  {d.message} {d.pointer && <code>{d.pointer}</code>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}

type Shown = Compatibility | 'accepted';

function Changes({ comparison, onAccepted }: { comparison: Comparison; onAccepted: () => void }) {
  const { changes } = comparison.report;
  const [params, setParams] = useSearchParams();
  const byEndpoint = params.get('view') === 'endpoints';
  const [text, setText] = useState('');
  const [hidden, setHidden] = useState<Shown[]>(['compatible']);
  const kindOf = (change: Change): Shown => (change.suppression ? 'accepted' : change.compatibility);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = changes.filter((change) => {
    if (hidden.includes(kindOf(change))) return false;
    const haystack = [
      change.title,
      change.path,
      change.ruleId,
      ...change.affectedOperations.map((o) => o.label),
    ]
      .join(' ')
      .toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
  const kinds = [...COMPATIBILITIES, 'accepted' as const].filter((k) => changes.some((c) => kindOf(c) === k));
  if (changes.length === 0) return <Empty title="The contract did not change" />;
  return (
    <section>
      <div className="toolbar filters">
        <fieldset className="segmented" aria-label="View">
          <button type="button" aria-pressed={!byEndpoint} onClick={() => setParams({}, { replace: true })}>
            Changes
          </button>
          <button
            type="button"
            aria-pressed={byEndpoint}
            onClick={() => setParams({ view: 'endpoints' }, { replace: true })}
          >
            By endpoint
          </button>
        </fieldset>
        <input
          type="search"
          aria-label="Filter changes"
          placeholder="Filter changes"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <div className="toggles">
          {kinds.map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={!hidden.includes(kind)}
              onClick={() =>
                setHidden(hidden.includes(kind) ? hidden.filter((k) => k !== kind) : [...hidden, kind])
              }
            >
              {kind === 'accepted' ? 'Accepted' : <Status kind={kind} />}
              <span className="muted">{changes.filter((c) => kindOf(c) === kind).length}</span>
            </button>
          ))}
        </div>
      </div>
      {visible.length === 0 ? (
        <Empty title="No change matches">
          <Button
            onClick={() => {
              setText('');
              setHidden([]);
            }}
          >
            Show everything
          </Button>
        </Empty>
      ) : byEndpoint ? (
        <Endpoints changes={visible} project={comparison.project} onAccepted={onAccepted} />
      ) : (
        <ChangeList changes={visible} project={comparison.project} onAccepted={onAccepted} />
      )}
    </section>
  );
}

interface Endpoint {
  key: string;
  label: string;
  worst: Compatibility;
  changes: { change: Change; compatibility: Compatibility }[];
}

const GENERAL = '\u0000general';

/** Turns the list around: what does each endpoint experience, including through shared types? */
function groupByEndpoint(changes: readonly Change[]): Endpoint[] {
  const endpoints = new Map<string, Endpoint>();
  const add = (key: string, label: string, change: Change, compatibility: Compatibility): void => {
    const endpoint = endpoints.get(key) ?? { key, label, worst: 'compatible', changes: [] };
    endpoint.changes.push({ change, compatibility });
    if (COMPATIBILITIES.indexOf(compatibility) < COMPATIBILITIES.indexOf(endpoint.worst)) {
      endpoint.worst = compatibility;
    }
    endpoints.set(key, endpoint);
  };
  for (const change of changes) {
    for (const op of change.affectedOperations) add(op.id, op.label, change, op.compatibility);
    if (change.affectedOperations.length > 0) continue;
    if (change.location.scope === 'operation') {
      add(change.location.owner, change.location.label, change, change.compatibility);
    } else {
      add(GENERAL, 'Not tied to an endpoint', change, change.compatibility);
    }
  }
  return [...endpoints.values()].sort(
    (a, b) =>
      Number(a.key === GENERAL) - Number(b.key === GENERAL) ||
      COMPATIBILITIES.indexOf(a.worst) - COMPATIBILITIES.indexOf(b.worst) ||
      b.changes.length - a.changes.length ||
      a.label.localeCompare(b.label),
  );
}

function Endpoints({
  changes,
  project,
  onAccepted,
}: {
  changes: Change[];
  project: string;
  onAccepted: () => void;
}) {
  const endpoints = useMemo(() => groupByEndpoint(changes), [changes]);
  const [selected, setSelected] = useState<string | null>(null);
  const current = endpoints.find((e) => e.key === selected) ?? endpoints[0]!;
  return (
    <div className="split">
      <ul className="endpoints">
        {endpoints.map((e) => (
          <li key={e.key}>
            <button type="button" aria-pressed={e === current} onClick={() => setSelected(e.key)}>
              <Icon kind={e.worst} />
              <span className="mono">{e.label}</span>
              <span className="muted">{e.changes.length}</span>
            </button>
          </li>
        ))}
      </ul>
      <div>
        <h2 className="mono">{current.label}</h2>
        <ChangeList
          key={current.key}
          changes={current.changes.map((c) => c.change)}
          project={project}
          onAccepted={onAccepted}
        />
      </div>
    </div>
  );
}

function ChangeList({
  changes,
  project,
  onAccepted,
}: {
  changes: Change[];
  project: string;
  onAccepted: () => void;
}) {
  const [dialog, setDialog] = useState<{ kind: 'accept' | 'annotate'; change: Change } | null>(null);
  return (
    <>
      <ol className="changes">
        {changes.map((change) => (
          <ChangeItem key={change.id} change={change} onAction={(kind) => setDialog({ kind, change })} />
        ))}
      </ol>
      {dialog && (
        <ExceptionDialog
          kind={dialog.kind}
          project={project}
          match={{ id: dialog.change.id }}
          subject={`${dialog.change.title.replaceAll('`', '')} (${dialog.change.path})`}
          onClose={() => setDialog(null)}
          onSaved={onAccepted}
        />
      )}
    </>
  );
}

function ChangeItem({
  change,
  onAction,
}: {
  change: Change;
  onAction: (kind: 'accept' | 'annotate') => void;
}) {
  const [open, setOpen] = useState(false);
  const canEdit = useCan('editor');
  return (
    <li className={change.suppression ? 'accepted' : undefined}>
      <button type="button" className="change-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon kind={change.compatibility} />
        <span className="change-title">
          <Rich text={change.title} />
          <span className="muted">{change.path}</span>
        </span>
        <span className="muted">{change.suppression ? 'accepted' : change.severity}</span>
      </button>
      {open && (
        <div className="change-body">
          {change.suppression && (
            <p className="notice">
              Accepted{change.suppression.approvedBy && ` by ${change.suppression.approvedBy}`}
              {change.suppression.expires && ` until ${change.suppression.expires}`}:{' '}
              {change.suppression.reason}
            </p>
          )}
          {change.annotations.map((a) => (
            <p className="notice" key={a.note}>
              {a.note} {a.author && <span className="muted">{a.author}</span>}
            </p>
          ))}
          {change.assessments.map((a) => (
            <p key={a.direction ?? ''}>
              {change.assessments.length > 1 && (
                <span className="direction">
                  <Status kind={a.compatibility} /> in {a.direction === 'input' ? 'requests' : 'responses'}
                </span>
              )}
              <Rich text={a.explanation} />
            </p>
          ))}
          {change.suggestion && change.compatibility !== 'compatible' && (
            <p>
              <strong>Suggestion:</strong> <Rich text={change.suggestion} />
            </p>
          )}
          {(change.before !== undefined || change.after !== undefined) && (
            <dl className="before-after">
              <dt>Before</dt>
              <dd>
                <Value value={change.before} />
              </dd>
              <dt>After</dt>
              <dd>
                <Value value={change.after} />
              </dd>
            </dl>
          )}
          {change.affectedOperations.length > 0 && change.location.scope !== 'operation' && (
            <details open={change.affectedOperations.length <= 6}>
              <summary>Used by {count(change.affectedOperations.length, 'endpoint')}</summary>
              <ul className="affected">
                {change.affectedOperations.map((op) => (
                  <li key={op.id}>
                    <Status kind={op.compatibility} /> <span className="mono">{op.label}</span>{' '}
                    <span className="muted">{op.usages.join(', ')}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {change.risk.factors.length > 0 && (
            <details>
              <summary>Risk {change.risk.score}</summary>
              <ul className="factors">
                {change.risk.factors.map((f) => (
                  <li key={f.factor}>
                    <span className="num">
                      {f.points > 0 && '+'}
                      {f.points}
                    </span>
                    {f.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <footer>
            <span className="muted">
              Rule <Link to={`/rules?q=${enc(change.ruleId)}`}>{change.ruleId}</Link>, id{' '}
              <code>{change.id}</code>
            </span>
            {canEdit && (
              <span className="actions">
                <Button variant="quiet" onClick={() => onAction('annotate')}>
                  Add a note
                </Button>
                {!change.suppression && change.compatibility !== 'compatible' && (
                  <Button onClick={() => onAction('accept')}>Accept</Button>
                )}
              </span>
            )}
          </footer>
        </div>
      )}
    </li>
  );
}

function Value({ value }: { value: JsonValue | undefined }) {
  if (value === undefined || value === null) return <span className="muted">none</span>;
  return <code>{typeof value === 'string' ? value : formatValue(value, 1000)}</code>;
}

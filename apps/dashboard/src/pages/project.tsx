import type { ChangeMatcher } from '@apicompare/core';
import { type FormEvent, useState } from 'react';
import { Link, Outlet, useNavigate, useOutletContext, useParams } from 'react-router';
import {
  type Comparison,
  type ComparisonSummary,
  enc,
  type IgnoreRule,
  type Page,
  type Project,
  request,
  type StoredAnnotation,
  useApi,
  useCan,
  useSend,
  type Version,
} from '../api.js';
import {
  Button,
  count,
  Dialog,
  Empty,
  Field,
  Loaded,
  Problem,
  Risk,
  Status,
  Tabs,
  Verdict,
  When,
} from '../ui/basics.js';
import { ReleaseChart } from '../ui/chart.js';
import { isEmptyMatcher, MatcherFields, MatcherText } from '../ui/matcher.js';
import { RulesEditor } from './rules.js';
import { SettingsForm } from './settings-form.js';

const useProject = (): Project => useOutletContext<Project>();

export function ProjectLayout() {
  const { project: slug = '' } = useParams();
  const project = useApi<Project>(`/projects/${enc(slug)}`);
  return (
    <Loaded query={project}>
      {(data) => (
        <>
          <p className="crumbs">
            <Link to="/">Projects</Link>
          </p>
          <header className="page-head">
            <div>
              <h1>{data.name}</h1>
              {data.description && <p className="muted">{data.description}</p>}
            </div>
          </header>
          <Tabs
            items={[
              { to: `/projects/${slug}`, label: 'Summary', end: true },
              { to: `/projects/${slug}/comparisons`, label: 'Comparisons' },
              { to: `/projects/${slug}/versions`, label: 'Versions' },
              { to: `/projects/${slug}/exceptions`, label: 'Exceptions' },
              { to: `/projects/${slug}/rules`, label: 'Rules' },
              { to: `/projects/${slug}/settings`, label: 'Settings' },
            ]}
          />
          <Outlet context={data} />
        </>
      )}
    </Loaded>
  );
}

// --- Summary ------------------------------------------------------------------------------------------------

export function SummaryTab() {
  const project = useProject();
  const releases = useApi<Page<ComparisonSummary>>(
    `/projects/${project.slug}/comparisons?kind=release&limit=30`,
  );
  const candidates = useApi<Page<ComparisonSummary>>(
    `/projects/${project.slug}/comparisons?kind=candidate&limit=5`,
  );
  if (project.versions === 0) return <FirstVersion project={project} />;
  return (
    <>
      <dl className="facts">
        <div>
          <dt>Baseline</dt>
          <dd>{project.baseline ?? 'none'}</dd>
        </div>
        <div>
          <dt>Versions</dt>
          <dd>{project.versions}</dd>
        </div>
        <div>
          <dt>Policy</dt>
          <dd>{project.settings.policy ?? 'team default'}</dd>
        </div>
        <div>
          <dt>Depends on</dt>
          <dd>
            {project.dependsOn.length === 0
              ? 'nothing recorded'
              : project.dependsOn.map(({ service }, i) => (
                  <span key={service}>
                    {i > 0 && ', '}
                    <Link to={`/projects/${service}`}>{service}</Link>
                  </span>
                ))}
          </dd>
        </div>
      </dl>
      <Loaded query={candidates}>
        {({ items }) =>
          items.length > 0 && (
            <section>
              <h2>Latest candidates</h2>
              <ComparisonTable items={items} />
            </section>
          )
        }
      </Loaded>
      <section>
        <h2>Release history</h2>
        <Loaded query={releases}>
          {({ items }) =>
            items.length === 0 ? (
              <p className="muted">The history starts with the second version.</p>
            ) : (
              <>
                {items.length > 1 && <ReleaseChart releases={[...items].reverse()} />}
                <ComparisonTable items={items} />
              </>
            )
          }
        </Loaded>
      </section>
    </>
  );
}

function FirstVersion({ project }: { project: Project }) {
  const [uploading, setUploading] = useState(false);
  const canPublish = useCan('publisher');
  return (
    <Empty title="Upload the specification your clients use today">
      <p>It becomes the baseline that later versions and pull requests are compared with.</p>
      {canPublish && (
        <Button variant="primary" onClick={() => setUploading(true)}>
          Upload a version
        </Button>
      )}
      <p className="muted">Or from the command line, in a directory with an APICompare configuration:</p>
      <pre>apicompare push --server {window.location.origin}</pre>
      {uploading && <Upload project={project} onClose={() => setUploading(false)} />}
    </Empty>
  );
}

function ComparisonTable({ items }: { items: ComparisonSummary[] }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Versions</th>
            <th>Result</th>
            <th className="num">Breaking</th>
            <th className="num">Review</th>
            <th className="num">Accepted</th>
            <th>Risk</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.id}>
              <td>
                <Link className="strong" to={`/projects/${c.project}/comparisons/${c.id}`}>
                  {c.old} → {c.new}
                </Link>
                {(c.origin.branch || c.origin.commit) && (
                  <div className="muted clip">
                    {[c.origin.branch, c.origin.commit?.slice(0, 8)].filter(Boolean).join(' at ')}
                  </div>
                )}
              </td>
              <td>
                <Verdict passed={c.passed} />
              </td>
              <td className="num">{c.counts.breaking}</td>
              <td className="num">{c.counts.risky}</td>
              <td className="num">{c.counts.suppressed}</td>
              <td>
                <Risk {...c.risk} />
              </td>
              <td>
                <When date={c.createdAt} />
                <div className="muted">{c.createdBy}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// --- Comparisons --------------------------------------------------------------------------------------------

const KINDS = [
  { value: '', label: 'All' },
  { value: 'candidate', label: 'Candidates' },
  { value: 'release', label: 'Releases' },
  { value: 'manual', label: 'Manual' },
];

export function ComparisonsTab() {
  const project = useProject();
  const [kind, setKind] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const canPublish = useCan('publisher');
  const query = new URLSearchParams({ limit: '25' });
  if (kind) query.set('kind', kind);
  if (cursors.length > 0) query.set('before', cursors.at(-1)!);
  const page = useApi<Page<ComparisonSummary>>(`/projects/${project.slug}/comparisons?${query}`);
  return (
    <>
      <div className="toolbar">
        <fieldset className="segmented" aria-label="Kind of comparison">
          {KINDS.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={kind === value}
              onClick={() => {
                setKind(value);
                setCursors([]);
              }}
            >
              {label}
            </button>
          ))}
        </fieldset>
        {canPublish && project.versions > 1 && (
          <Button onClick={() => setComparing(true)}>Compare two versions</Button>
        )}
      </div>
      <Loaded query={page}>
        {({ items, next }) =>
          items.length === 0 ? (
            <Empty title="No comparisons here">
              <p>
                Candidates come from <code>apicompare push --candidate</code>, releases from uploading a
                version.
              </p>
            </Empty>
          ) : (
            <>
              <ComparisonTable items={items} />
              {(cursors.length > 0 || next) && (
                <div className="pager">
                  <Button disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
                    Newer
                  </Button>
                  <Button disabled={!next} onClick={() => setCursors([...cursors, next!])}>
                    Older
                  </Button>
                </div>
              )}
            </>
          )
        }
      </Loaded>
      {comparing && <CompareVersions project={project} onClose={() => setComparing(false)} />}
    </>
  );
}

function CompareVersions({ project, onClose }: { project: Project; onClose: () => void }) {
  const versions = useApi<Page<Version>>(`/projects/${project.slug}/versions?limit=100`);
  const navigate = useNavigate();
  const [before, setBefore] = useState('');
  const [after, setAfter] = useState('');
  const compare = useSend((input: object) =>
    request<Comparison>('POST', `/projects/${project.slug}/comparisons`, input),
  );
  return (
    <Dialog title="Compare two versions" onClose={onClose}>
      <Loaded query={versions}>
        {({ items }) => {
          const oldLabel = before || items[1]!.label;
          const newLabel = after || items[0]!.label;
          const options = items.map((v) => <option key={v.label}>{v.label}</option>);
          return (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                compare.mutate(
                  { old: oldLabel, new: newLabel },
                  { onSuccess: ({ id }) => navigate(`/projects/${project.slug}/comparisons/${id}`) },
                );
              }}
            >
              <Field label="Version clients use">
                <select value={oldLabel} onChange={(e) => setBefore(e.target.value)}>
                  {options}
                </select>
              </Field>
              <Field label="Version that replaces it">
                <select value={newLabel} onChange={(e) => setAfter(e.target.value)}>
                  {options}
                </select>
              </Field>
              <Problem error={compare.error} />
              <footer>
                <Button onClick={onClose}>Cancel</Button>
                <Button type="submit" variant="primary" busy={compare.isPending}>
                  Compare
                </Button>
              </footer>
            </form>
          );
        }}
      </Loaded>
    </Dialog>
  );
}

// --- Versions -----------------------------------------------------------------------------------------------

export function VersionsTab() {
  const project = useProject();
  const versions = useApi<Page<Version>>(`/projects/${project.slug}/versions?limit=100`);
  const [uploading, setUploading] = useState(false);
  const canPublish = useCan('publisher');
  const canEdit = useCan('editor');
  const setBaseline = useSend((label: string) =>
    request('PUT', `/projects/${project.slug}/baseline`, { label }),
  );
  if (project.versions === 0) return <FirstVersion project={project} />;
  return (
    <>
      <div className="toolbar">
        <p className="muted">Pull requests and other candidates are compared with the baseline.</p>
        {canPublish && <Button onClick={() => setUploading(true)}>Upload a version</Button>}
      </div>
      <Problem error={setBaseline.error} />
      <Loaded query={versions}>
        {({ items, next }) => (
          <>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Format</th>
                    <th className="num">Operations</th>
                    <th className="num">Types</th>
                    <th>Uploaded</th>
                    <th>
                      <span className="sr">Baseline</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((v) => (
                    <tr key={v.label}>
                      <td>
                        <span className="strong">{v.label}</span>
                        {v.problems > 0 && (
                          <div>
                            <Status kind="risky">{count(v.problems, 'problem')} in the specification</Status>
                          </div>
                        )}
                      </td>
                      <td>
                        {v.format} <span className="muted">{v.formatVersion}</span>
                      </td>
                      <td className="num">{v.operations}</td>
                      <td className="num">{v.types}</td>
                      <td>
                        <When date={v.createdAt} />
                        <div className="muted">{v.createdBy}</div>
                      </td>
                      <td className="end">
                        {v.baseline ? (
                          <span className="tag">Baseline</span>
                        ) : (
                          canEdit && (
                            <Button
                              variant="quiet"
                              busy={setBaseline.isPending}
                              onClick={() => setBaseline.mutate(v.label)}
                            >
                              Make baseline
                            </Button>
                          )
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {next && <p className="muted">Only the latest 100 versions are shown.</p>}
          </>
        )}
      </Loaded>
      {uploading && <Upload project={project} onClose={() => setUploading(false)} />}
    </>
  );
}

function Upload({ project, onClose }: { project: Project; onClose: () => void }) {
  const [files, setFiles] = useState<File[]>([]);
  const [entry, setEntry] = useState('');
  const [label, setLabel] = useState('');
  const [baseline, setBaseline] = useState(true);
  const navigate = useNavigate();
  const upload = useSend(async () => {
    const contents = await Promise.all(files.map(async (f) => [f.name, await f.text()] as const));
    const uri = entry || files[0]!.name;
    const spec = {
      uri,
      content: contents.find(([name]) => name === uri)![1],
      files: Object.fromEntries(contents.filter(([name]) => name !== uri)),
    };
    return request<{ comparison: ComparisonSummary | null }>('POST', `/projects/${project.slug}/versions`, {
      spec,
      baseline,
      ...(label && { label }),
    });
  });
  return (
    <Dialog title="Upload a version" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          upload.mutate(undefined, {
            onSuccess: ({ comparison }) =>
              comparison ? navigate(`/projects/${project.slug}/comparisons/${comparison.id}`) : onClose(),
          });
        }}
      >
        <Field
          label="Specification"
          hint="OpenAPI, Swagger, GraphQL SDL, Protocol Buffers, JSON Schema or AsyncAPI. Select referenced files of the same directory too; for specifications spread over directories, use the command line."
        >
          <input type="file" required multiple onChange={(e) => setFiles([...(e.target.files ?? [])])} />
        </Field>
        {files.length > 1 && (
          <Field label="Main file">
            <select value={entry || files[0]!.name} onChange={(e) => setEntry(e.target.value)}>
              {files.map((f) => (
                <option key={f.name}>{f.name}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Label" hint="Defaults to the version stated in the specification.">
          <input value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={baseline} onChange={(e) => setBaseline(e.target.checked)} />
          Make it the baseline
        </label>
        <Problem error={upload.error} />
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={upload.isPending}>
            Upload
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

// --- Exceptions ---------------------------------------------------------------------------------------------

export function ExceptionsTab() {
  const project = useProject();
  const base = `/projects/${project.slug}`;
  const rules = useApi<Page<IgnoreRule>>(`${base}/ignore-rules`);
  const notes = useApi<Page<StoredAnnotation>>(`${base}/annotations`);
  const canEdit = useCan('editor');
  const [dialog, setDialog] = useState<'accept' | 'annotate' | null>(null);
  const remove = useSend((path: string) => request('DELETE', path));
  const today = new Date().toISOString().slice(0, 10);
  return (
    <>
      <section>
        <div className="toolbar">
          <h2>Accepted changes</h2>
          {canEdit && <Button onClick={() => setDialog('accept')}>Accept changes</Button>}
        </div>
        <Problem error={remove.error} />
        <Loaded query={rules}>
          {({ items }) =>
            items.length === 0 ? (
              <p className="muted">
                Nothing is accepted. Accepting a change keeps it in the reports without counting towards the
                result.
              </p>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Reason</th>
                      <th>Applies to</th>
                      <th>Expires</th>
                      <th>Approved by</th>
                      <th>
                        <span className="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((rule) => (
                      <tr key={rule.id}>
                        <td>
                          {rule.reason}
                          {rule.link && (
                            <div>
                              <a href={rule.link} rel="noreferrer">
                                Discussion
                              </a>
                            </div>
                          )}
                        </td>
                        <td>
                          <MatcherText match={rule.match} />
                        </td>
                        <td>
                          {rule.expires === null ? (
                            <span className="muted">never</span>
                          ) : rule.expires.slice(0, 10) < today ? (
                            <Status kind="risky">Expired {rule.expires.slice(0, 10)}</Status>
                          ) : (
                            rule.expires.slice(0, 10)
                          )}
                        </td>
                        <td>
                          {rule.approvedBy}
                          <div className="muted">
                            <When date={rule.createdAt} />
                          </div>
                        </td>
                        <td className="end">
                          {canEdit && (
                            <Button
                              variant="danger"
                              onClick={() => remove.mutate(`${base}/ignore-rules/${rule.id}`)}
                            >
                              Withdraw
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </Loaded>
      </section>
      <section>
        <div className="toolbar">
          <h2>Notes</h2>
          {canEdit && <Button onClick={() => setDialog('annotate')}>Add a note</Button>}
        </div>
        <Loaded query={notes}>
          {({ items }) =>
            items.length === 0 ? (
              <p className="muted">
                Notes appear next to the changes they match. They do not affect the result.
              </p>
            ) : (
              <ul className="notes">
                {items.map((note) => (
                  <li key={note.id}>
                    <p>{note.note}</p>
                    <p className="muted">
                      {note.author}, <When date={note.createdAt} /> · <MatcherText match={note.match} />
                    </p>
                    {canEdit && (
                      <Button
                        variant="danger"
                        onClick={() => remove.mutate(`${base}/annotations/${note.id}`)}
                      >
                        Delete
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      </section>
      {dialog && <ExceptionDialog kind={dialog} project={project.slug} onClose={() => setDialog(null)} />}
    </>
  );
}

/** Accepts or annotates changes. Opened with a matcher for one change, or empty to write a broader rule. */
export function ExceptionDialog({
  kind,
  project,
  match: initial = {},
  subject,
  onClose,
  onSaved,
}: {
  kind: 'accept' | 'annotate';
  project: string;
  match?: ChangeMatcher;
  subject?: string;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [match, setMatch] = useState<ChangeMatcher>(initial);
  const [text, setText] = useState('');
  const [expires, setExpires] = useState('');
  const [link, setLink] = useState('');
  const accept = kind === 'accept';
  const save = useSend((input: object) =>
    request('POST', `/projects/${project}/${accept ? 'ignore-rules' : 'annotations'}`, input),
  );
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const common = { match, ...(link && { link }) };
    const input = accept
      ? { ...common, reason: text, ...(expires && { expires }) }
      : { ...common, note: text };
    save.mutate(input, {
      onSuccess: () => {
        onSaved?.();
        onClose();
      },
    });
  };
  return (
    <Dialog title={accept ? 'Accept changes' : 'Add a note'} onClose={onClose}>
      <form onSubmit={submit}>
        {subject === undefined ? <MatcherFields value={match} onChange={setMatch} /> : <p>{subject}</p>}
        <Field
          label={accept ? 'Reason' : 'Note'}
          hint={accept ? 'Shown in every report, so that nobody has to ask again.' : undefined}
        >
          <textarea required rows={3} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {accept && (
          <Field label="Valid until" hint="Leave empty for a permanent exception.">
            <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </Field>
        )}
        <Field label="Link to a ticket or discussion">
          <input type="url" value={link} onChange={(e) => setLink(e.target.value)} />
        </Field>
        <Problem error={save.error} />
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={save.isPending} disabled={isEmptyMatcher(match)}>
            {accept ? 'Accept' : 'Add note'}
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

// --- Rules --------------------------------------------------------------------------------------------------

export function ProjectRulesTab() {
  const project = useProject();
  return (
    <RulesEditor
      settings={project.settings}
      path={`/projects/${project.slug}`}
      editable={useCan('editor')}
      inherited="As the team"
    />
  );
}

// --- Settings -----------------------------------------------------------------------------------------------

export function ProjectSettingsTab() {
  const project = useProject();
  const navigate = useNavigate();
  const canEdit = useCan('editor');
  const isAdmin = useCan('admin');
  const all = useApi<Page<Project>>('/projects');
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [dependsOn, setDependsOn] = useState(project.dependsOn);
  const [deleting, setDeleting] = useState(false);
  const save = useSend((input: object) => request('PATCH', `/projects/${project.slug}`, input));
  const remove = useSend(() => request('DELETE', `/projects/${project.slug}`));
  return (
    <>
      <section className="form-section">
        <h2>General</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ name, description, dependsOn });
          }}
        >
          <fieldset disabled={!canEdit}>
            <Field label="Name">
              <input required value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Description">
              <input value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <div className="field">
              <span className="label">Depends on</span>
              <p className="hint">
                When one of these projects changes incompatibly, this one is listed as an affected consumer.
              </p>
              <Loaded query={all}>
                {({ items }) => (
                  <div className="choices">
                    {items
                      .filter((p) => p.slug !== project.slug)
                      .map((p) => {
                        const current = dependsOn.find((d) => d.service === p.slug);
                        return (
                          <div key={p.slug}>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={current !== undefined}
                                onChange={(e) =>
                                  setDependsOn(
                                    e.target.checked
                                      ? [...dependsOn, { service: p.slug }]
                                      : dependsOn.filter((d) => d.service !== p.slug),
                                  )
                                }
                              />
                              {p.name}
                            </label>
                            {current && (
                              <input
                                aria-label={`Operations of ${p.name} in use`}
                                placeholder="Any operation, or for example GET /orders/*"
                                defaultValue={current.operations?.join(', ')}
                                onChange={(e) => {
                                  const operations = e.target.value
                                    .split(',')
                                    .map((o) => o.trim())
                                    .filter(Boolean);
                                  setDependsOn(
                                    dependsOn.map((d) =>
                                      d.service === p.slug
                                        ? { service: d.service, ...(operations.length > 0 && { operations }) }
                                        : d,
                                    ),
                                  );
                                }}
                              />
                            )}
                          </div>
                        );
                      })}
                    {items.length === 1 && <p className="muted">There are no other projects.</p>}
                  </div>
                )}
              </Loaded>
            </div>
          </fieldset>
          <Problem error={save.error} />
          {canEdit && (
            <div className="form-actions">
              <Button type="submit" variant="primary" busy={save.isPending}>
                Save
              </Button>
              {save.isSuccess && <span className="muted">Saved</span>}
            </div>
          )}
        </form>
      </section>
      <section className="form-section">
        <h2>Verdict</h2>
        <SettingsForm
          settings={project.settings}
          path={`/projects/${project.slug}`}
          editable={canEdit}
          inherited="team default"
        />
      </section>
      {isAdmin && (
        <section className="form-section">
          <h2>Delete</h2>
          <div>
            <p>
              Deletes the project with all versions, comparisons, exceptions and notes. This cannot be undone.
            </p>
            <Button variant="danger" onClick={() => setDeleting(true)}>
              Delete this project
            </Button>
          </div>
        </section>
      )}
      {deleting && (
        <Dialog title={`Delete ${project.name}?`} onClose={() => setDeleting(false)}>
          <p>
            {count(project.versions, 'version')} and every comparison based on them will be gone. Deleting
            cannot be undone.
          </p>
          <Problem error={remove.error} />
          <footer>
            <Button onClick={() => setDeleting(false)}>Keep project</Button>
            <Button
              variant="danger"
              busy={remove.isPending}
              onClick={() => remove.mutate(undefined, { onSuccess: () => navigate('/') })}
            >
              Delete project
            </Button>
          </footer>
        </Dialog>
      )}
    </>
  );
}

import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { type Overview, type Project, request, useApi, useCan, useSend } from '../api.js';
import {
  Button,
  count,
  Dialog,
  Empty,
  Field,
  Icon,
  Loaded,
  Problem,
  Risk,
  Verdict,
  When,
} from '../ui/basics.js';

export function OverviewPage() {
  const overview = useApi<Overview>('/overview');
  const [creating, setCreating] = useState(false);
  const canEdit = useCan('editor');
  return (
    <>
      <header className="page-head">
        <h1>Projects</h1>
        {canEdit && (
          <Button variant="primary" onClick={() => setCreating(true)}>
            New project
          </Button>
        )}
      </header>
      <Loaded query={overview}>
        {({ projects, downstream }) =>
          projects.length === 0 ? (
            <Empty title="No projects yet">
              <p>
                A project tracks the versions of one API. Create one here, or upload a specification from the
                command line:
              </p>
              <pre>apicompare push --create --server {window.location.origin}</pre>
            </Empty>
          ) : (
            <>
              <Headline projects={projects} />
              {downstream.length > 0 && (
                <section>
                  <h2>Affected consumers</h2>
                  <ul className="consumers">
                    {downstream.map((d) => (
                      <li key={`${d.provider}-${d.consumer}`}>
                        <Icon kind={d.worst} />
                        <span>
                          <Link to={`/projects/${d.consumer}`}>{d.consumer}</Link> uses{' '}
                          <Link to={`/projects/${d.provider}`}>{d.provider}</Link>, whose latest comparison
                          contains {count(d.changes.length, 'change')} it is affected by
                          {d.indirect.length > 0 &&
                            `. Through it, this also reaches ${d.indirect.join(', ')}`}
                          .
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <ProjectTable projects={projects} />
            </>
          )
        }
      </Loaded>
      {creating && <CreateProject onClose={() => setCreating(false)} />}
    </>
  );
}

function Headline({ projects }: { projects: Project[] }) {
  const compared = projects.flatMap((p) => p.latest ?? []);
  const failing = compared.filter((c) => !c.passed);
  const breaking = compared.reduce((sum, c) => sum + c.counts.breaking, 0);
  const review = compared.reduce((sum, c) => sum + c.counts.risky, 0);
  return (
    <p className="headline">
      <strong>
        {failing.length === 0
          ? 'Every project passes'
          : `${failing.length} of ${count(projects.length, 'project')} ${failing.length === 1 ? 'fails' : 'fail'}`}
      </strong>
      <span className="muted">
        {count(breaking, 'breaking change')} and {review} to review in the latest comparisons
      </span>
    </p>
  );
}

function ProjectTable({ projects }: { projects: Project[] }) {
  // What needs attention comes first; names decide the rest.
  const sorted = [...projects].sort(
    (a, b) =>
      Number(a.latest?.passed ?? true) - Number(b.latest?.passed ?? true) ||
      (b.latest?.risk.score ?? -1) - (a.latest?.risk.score ?? -1) ||
      a.name.localeCompare(b.name),
  );
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Project</th>
            <th>Latest comparison</th>
            <th>Result</th>
            <th className="num">Breaking</th>
            <th className="num">Review</th>
            <th>Risk</th>
            <th>Baseline</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map(({ slug, name, description, latest, baseline }) => (
            <tr key={slug}>
              <td>
                <Link className="strong" to={`/projects/${slug}`}>
                  {name}
                </Link>
                {description && <div className="muted clip">{description}</div>}
              </td>
              {latest ? (
                <>
                  <td>
                    <Link to={`/projects/${slug}/comparisons/${latest.id}`}>
                      {latest.old} → {latest.new}
                    </Link>
                    <div className="muted">
                      <When date={latest.createdAt} />
                    </div>
                  </td>
                  <td>
                    <Verdict passed={latest.passed} />
                  </td>
                  <td className="num">{latest.counts.breaking}</td>
                  <td className="num">{latest.counts.risky}</td>
                  <td>
                    <Risk {...latest.risk} />
                  </td>
                </>
              ) : (
                <td colSpan={5} className="muted">
                  {baseline === null ? 'Waiting for the first version' : 'Nothing compared yet'}
                </td>
              )}
              <td>{baseline ? <code>{baseline}</code> : <span className="muted">none</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CreateProject({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const derived = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const create = useSend((input: object) => request<Project>('POST', '/projects', input));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    create.mutate(
      { name, slug: slug ?? derived, description },
      { onSuccess: (project) => navigate(`/projects/${project.slug}`) },
    );
  };
  return (
    <Dialog title="New project" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Name">
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field
          label="Identifier"
          hint="Part of addresses and used by the command line. It cannot be changed later."
        >
          <input
            required
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            value={slug ?? derived}
            onChange={(e) => setSlug(e.target.value)}
          />
        </Field>
        <Field label="Description">
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Problem error={create.error} />
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={create.isPending}>
            Create project
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

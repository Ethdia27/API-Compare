import { type FormEvent, useState } from 'react';
import { Outlet } from 'react-router';
import {
  type AuditEvent,
  type Delivery,
  type Page,
  type Role,
  request,
  type Settings,
  type Token,
  useApi,
  useCan,
  useSend,
  type Webhook,
} from '../api.js';
import { Button, Dialog, Empty, Field, Loaded, Problem, Status, Tabs, When } from '../ui/basics.js';
import { SettingsForm } from './settings-form.js';

export function SettingsLayout() {
  const isAdmin = useCan('admin');
  return (
    <>
      <header className="page-head">
        <h1>Settings</h1>
      </header>
      {isAdmin && (
        <Tabs
          items={[
            { to: '/settings', label: 'Team', end: true },
            { to: '/settings/tokens', label: 'Access tokens' },
            { to: '/settings/integrations', label: 'Integrations' },
            { to: '/settings/audit', label: 'Audit log' },
          ]}
        />
      )}
      <Outlet />
    </>
  );
}

export function TeamTab() {
  const team = useApi<{ slug: string; name: string; settings: Settings }>('/team');
  const isAdmin = useCan('admin');
  return (
    <Loaded query={team}>{(data) => <TeamForm key={data.slug} team={data} editable={isAdmin} />}</Loaded>
  );
}

function TeamForm({ team, editable }: { team: { name: string; settings: Settings }; editable: boolean }) {
  const [name, setName] = useState(team.name);
  const save = useSend((input: object) => request('PATCH', '/team', input));
  return (
    <>
      <section className="form-section">
        <h2>Team</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ name });
          }}
        >
          <fieldset disabled={!editable}>
            <Field label="Name">
              <input required value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          </fieldset>
          <Problem error={save.error} />
          {editable && (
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
        <h2>Default verdict</h2>
        <SettingsForm
          settings={team.settings}
          path="/team"
          editable={editable}
          inherited="built-in default"
        />
      </section>
    </>
  );
}

// --- Tokens -------------------------------------------------------------------------------------------------

const ROLES: { value: Role; label: string }[] = [
  { value: 'viewer', label: 'Viewer: reads everything' },
  { value: 'publisher', label: 'Publisher: also uploads versions and candidates, for CI' },
  { value: 'editor', label: 'Editor: also manages projects and accepts changes' },
  { value: 'admin', label: 'Administrator: also manages rules, tokens and integrations' },
];

export function TokensTab() {
  const tokens = useApi<Page<Token>>('/tokens');
  const [creating, setCreating] = useState(false);
  const revoke = useSend((id: string) => request('DELETE', `/tokens/${id}`));
  return (
    <>
      <div className="toolbar">
        <p className="muted">
          A token identifies a person or a system. Its name appears next to everything it uploads or approves.
        </p>
        <Button variant="primary" onClick={() => setCreating(true)}>
          Create token
        </Button>
      </div>
      <Problem error={revoke.error} />
      <Loaded query={tokens}>
        {({ items }) => (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Starts with</th>
                  <th>Last used</th>
                  <th>Expires</th>
                  <th>
                    <span className="sr">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id}>
                    <td className="strong">{t.name}</td>
                    <td>{t.role}</td>
                    <td>
                      <code>{t.prefix}…</code>
                    </td>
                    <td>
                      {t.lastUsedAt ? <When date={t.lastUsedAt} /> : <span className="muted">never</span>}
                    </td>
                    <td>
                      {t.expiresAt === null ? (
                        <span className="muted">never</span>
                      ) : new Date(t.expiresAt) < new Date() ? (
                        <Status kind="risky">Expired</Status>
                      ) : (
                        <When date={t.expiresAt} />
                      )}
                    </td>
                    <td className="end">
                      <Button variant="danger" onClick={() => revoke.mutate(t.id)}>
                        Revoke
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Loaded>
      {creating && <CreateToken onClose={() => setCreating(false)} />}
    </>
  );
}

function CreateToken({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('publisher');
  const [expires, setExpires] = useState('');
  const create = useSend((input: object) => request<Token & { token: string }>('POST', '/tokens', input));
  if (create.data) {
    return (
      <Dialog title="Token created" onClose={onClose}>
        <Secret value={create.data.token} hint="Copy it now. It cannot be shown again." />
        <footer>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </footer>
      </Dialog>
    );
  }
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    create.mutate({ name, role, ...(expires && { expiresAt: `${expires}T23:59:59Z` }) });
  };
  return (
    <Dialog title="Create token" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Name" hint="A person, or a system such as “CI of the orders repository”.">
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Role">
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Valid until" hint="Leave empty for a token without an end date.">
          <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
        </Field>
        <Problem error={create.error} />
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={create.isPending}>
            Create token
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

function Secret({ value, hint }: { value: string; hint: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="secret">
      <code>{value}</code>
      <Button onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <p className="hint">{hint}</p>
    </div>
  );
}

// --- Integrations -------------------------------------------------------------------------------------------

const EVENTS = [
  { value: 'comparison.failed', label: 'A comparison failed' },
  { value: 'comparison.passed', label: 'A comparison passed' },
  { value: 'version.created', label: 'A version was uploaded' },
  { value: 'baseline.changed', label: 'The baseline changed' },
];

export function IntegrationsTab() {
  const webhooks = useApi<Page<Webhook>>('/webhooks');
  const [creating, setCreating] = useState(false);
  const [inspected, setInspected] = useState<Webhook | null>(null);
  const update = useSend(({ id, ...input }: { id: string; active: boolean }) =>
    request('PATCH', `/webhooks/${id}`, input),
  );
  const test = useSend((id: string) => request('POST', `/webhooks/${id}/test`));
  const remove = useSend((id: string) => request('DELETE', `/webhooks/${id}`));
  return (
    <>
      <section>
        <div className="toolbar">
          <h2>Webhooks</h2>
          <Button variant="primary" onClick={() => setCreating(true)}>
            Add webhook
          </Button>
        </div>
        <Problem error={update.error ?? test.error ?? remove.error} />
        <Loaded query={webhooks}>
          {({ items }) =>
            items.length === 0 ? (
              <Empty title="No webhooks">
                <p>Send events to a chat channel or to your own systems.</p>
              </Empty>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Events</th>
                      <th>State</th>
                      <th>
                        <span className="sr">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((hook) => (
                      <tr key={hook.id}>
                        <td>
                          <span className="strong">{hook.name}</span>{' '}
                          <span className="muted">{hook.type === 'slack' ? 'Slack' : 'JSON'}</span>
                          <div className="muted clip">{hook.url}</div>
                        </td>
                        <td>
                          {hook.events.map((e) => (
                            <div key={e}>{EVENTS.find((x) => x.value === e)?.label ?? e}</div>
                          ))}
                        </td>
                        <td>{hook.active ? 'Active' : <span className="muted">Paused</span>}</td>
                        <td className="end">
                          <Button variant="quiet" onClick={() => setInspected(hook)}>
                            Deliveries
                          </Button>
                          <Button
                            variant="quiet"
                            busy={test.isPending}
                            onClick={() => test.mutate(hook.id, { onSuccess: () => setInspected(hook) })}
                          >
                            Test
                          </Button>
                          <Button
                            variant="quiet"
                            onClick={() => update.mutate({ id: hook.id, active: !hook.active })}
                          >
                            {hook.active ? 'Pause' : 'Resume'}
                          </Button>
                          <Button variant="danger" onClick={() => remove.mutate(hook.id)}>
                            Delete
                          </Button>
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
        <h2>Continuous integration</h2>
        <p>
          Create a token with the role publisher, store it as the secret <code>APICOMPARE_TOKEN</code> and add
          these steps. The first gates pull requests, the second records releases.
        </p>
        <pre>
          {`- run: npx @apicompare/cli push --candidate --server ${window.location.origin}
  if: github.event_name == 'pull_request'
  env:
    APICOMPARE_TOKEN: \${{ secrets.APICOMPARE_TOKEN }}
- run: npx @apicompare/cli push --server ${window.location.origin}
  if: github.ref == 'refs/heads/main'
  env:
    APICOMPARE_TOKEN: \${{ secrets.APICOMPARE_TOKEN }}`}
        </pre>
      </section>
      {creating && <CreateWebhook onClose={() => setCreating(false)} />}
      {inspected && <Deliveries webhook={inspected} onClose={() => setInspected(null)} />}
    </>
  );
}

function CreateWebhook({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'generic' | 'slack'>('generic');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState(['comparison.failed']);
  const create = useSend((input: object) =>
    request<Webhook & { secret: string }>('POST', '/webhooks', input),
  );
  if (create.data) {
    return (
      <Dialog title="Webhook added" onClose={onClose}>
        {create.data.type === 'generic' ? (
          <>
            <p>Receivers verify deliveries with this secret.</p>
            <Secret value={create.data.secret} hint="Copy it now. It cannot be shown again." />
          </>
        ) : (
          <p>Messages will appear in the channel the address belongs to.</p>
        )}
        <footer>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </footer>
      </Dialog>
    );
  }
  return (
    <Dialog title="Add webhook" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate({ name, type, url, events });
        }}
      >
        <Field label="Name">
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Format">
          <select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="generic">Signed JSON</option>
            <option value="slack">Slack message</option>
          </select>
        </Field>
        <Field label="Address">
          <input
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://"
          />
        </Field>
        <fieldset>
          <legend>Send when</legend>
          {EVENTS.map(({ value, label }) => (
            <label className="check" key={value}>
              <input
                type="checkbox"
                checked={events.includes(value)}
                onChange={(e) =>
                  setEvents(e.target.checked ? [...events, value] : events.filter((x) => x !== value))
                }
              />
              {label}
            </label>
          ))}
        </fieldset>
        <Problem error={create.error} />
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={create.isPending} disabled={events.length === 0}>
            Add webhook
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

function Deliveries({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
  const deliveries = useApi<Page<Delivery>>(`/webhooks/${webhook.id}/deliveries`);
  return (
    <Dialog title={`Deliveries to ${webhook.name}`} onClose={onClose}>
      <Loaded query={deliveries}>
        {({ items }) =>
          items.length === 0 ? (
            <p className="muted">Nothing has been sent yet.</p>
          ) : (
            <ul className="notes">
              {items.map((d) => (
                <li key={d.id}>
                  <p>
                    <Status
                      kind={
                        d.status === 'delivered' ? 'compatible' : d.status === 'failed' ? 'breaking' : 'risky'
                      }
                    >
                      {d.status}
                    </Status>{' '}
                    {d.event}
                  </p>
                  <p className="muted">
                    <When date={d.createdAt} precise />,{' '}
                    {d.attempts === 1 ? '1 attempt' : `${d.attempts} attempts`}
                    {d.responseStatus !== null && `, status ${d.responseStatus}`}
                    {d.error && `. ${d.error}`}
                  </p>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
      <footer>
        <Button onClick={() => deliveries.refetch()}>Refresh</Button>
      </footer>
    </Dialog>
  );
}

// --- Audit log ----------------------------------------------------------------------------------------------

function Details({ of }: { of: Record<string, unknown> }) {
  return Object.entries(of).map(([name, value]) => (
    <div key={name}>
      {name} <code>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</code>
    </div>
  ));
}

export function AuditTab() {
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors.at(-1);
  const page = useApi<Page<AuditEvent>>(`/audit?limit=50${before ? `&before=${before}` : ''}`);
  return (
    <Loaded query={page}>
      {({ items, next }) => (
        <>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>What</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <When date={e.createdAt} precise />
                    </td>
                    <td>{e.actor}</td>
                    <td>
                      {e.action.replace('.', ' ').replaceAll('-', ' ')}{' '}
                      <span className="strong">{e.target}</span>
                    </td>
                    <td className="muted wrap">
                      <Details of={e.details} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
      )}
    </Loaded>
  );
}

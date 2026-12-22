import { type ChangeMatcher, COMPATIBILITIES, type Compatibility } from '@apicompare/core';
import { type FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  type CustomRule,
  type Page,
  type RuleInfo,
  request,
  type Settings,
  useApi,
  useCan,
  useSend,
} from '../api.js';
import { Button, count, Dialog, Empty, Field, LABELS, Loaded, Problem, Status } from '../ui/basics.js';
import { isEmptyMatcher, MatcherFields, MatcherText } from '../ui/matcher.js';

export function RulesPage() {
  const team = useApi<{ settings: Settings }>('/team');
  const isAdmin = useCan('admin');
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Rules</h1>
          <p className="muted">
            How each kind of change is judged for the whole team. A project can deviate from this under its
            own rules.
          </p>
        </div>
      </header>
      <Loaded query={team}>
        {({ settings }) => (
          <RulesEditor settings={settings} path="/team" editable={isAdmin} inherited="Default" />
        )}
      </Loaded>
    </>
  );
}

/** Custom rules and the classification of built-in ones, for a team or a project. */
export function RulesEditor({
  settings,
  path,
  editable,
  inherited,
}: {
  settings: Settings;
  path: string;
  editable: boolean;
  /** Label for leaving a rule as it is. */
  inherited: string;
}) {
  const rules = useApi<Page<RuleInfo>>('/rules');
  const save = useSend((next: Settings) => request('PATCH', path, { settings: next }));
  return (
    <>
      <Problem error={save.error} />
      <CustomRules settings={settings} editable={editable} save={save.mutate} />
      <Loaded query={rules}>
        {({ items }) => (
          <Catalogue
            rules={items}
            settings={settings}
            editable={editable}
            save={save.mutate}
            inherited={inherited}
          />
        )}
      </Loaded>
    </>
  );
}

interface EditorProps {
  settings: Settings;
  editable: boolean;
  save: (settings: Settings, options?: { onSuccess: () => void }) => void;
}

function CustomRules({ settings, editable, save }: EditorProps) {
  const [editing, setEditing] = useState<CustomRule | 'new' | null>(null);
  const rules = settings.customRules ?? [];
  const store = (customRules: CustomRule[], onSuccess?: () => void): void =>
    save({ ...settings, customRules }, onSuccess && { onSuccess });
  return (
    <section>
      <div className="toolbar">
        <h2>Custom rules</h2>
        {editable && <Button onClick={() => setEditing('new')}>Add a rule</Button>}
      </div>
      {rules.length === 0 ? (
        <p className="muted">
          Custom rules reclassify whatever they match, for example everything below <code>/internal/*</code>.
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Applies to</th>
                <th>Becomes</th>
                <th>
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule.id}>
                  <td>
                    <span className="strong">{rule.id}</span>
                    <div className="muted">{rule.reason}</div>
                  </td>
                  <td>
                    <MatcherText match={rule.match} />
                  </td>
                  <td>
                    {rule.set.compatibility && <Status kind={rule.set.compatibility} />} {rule.set.severity}
                  </td>
                  <td className="end">
                    {editable && (
                      <>
                        <Button variant="quiet" onClick={() => setEditing(rule)}>
                          Edit
                        </Button>
                        <Button variant="danger" onClick={() => store(rules.filter((r) => r !== rule))}>
                          Delete
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <CustomRuleDialog
          rule={editing === 'new' ? null : editing}
          taken={rules.filter((r) => r !== editing).map((r) => r.id)}
          onClose={() => setEditing(null)}
          onSave={(rule) =>
            store(editing === 'new' ? [...rules, rule] : rules.map((r) => (r === editing ? rule : r)), () =>
              setEditing(null),
            )
          }
        />
      )}
    </section>
  );
}

function CustomRuleDialog({
  rule,
  taken,
  onClose,
  onSave,
}: {
  rule: CustomRule | null;
  taken: string[];
  onClose: () => void;
  onSave: (rule: CustomRule) => void;
}) {
  const [id, setId] = useState(rule?.id ?? '');
  const [match, setMatch] = useState<ChangeMatcher>(rule?.match ?? {});
  const [compatibility, setCompatibility] = useState<Compatibility>(rule?.set.compatibility ?? 'compatible');
  const [reason, setReason] = useState(rule?.reason ?? '');
  const duplicate = taken.includes(id);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onSave({ id, match, reason, set: { ...rule?.set, compatibility } });
  };
  return (
    <Dialog title={rule ? 'Edit rule' : 'Add a rule'} onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Name" hint={duplicate ? 'Another rule has this name.' : undefined}>
          <input required value={id} onChange={(e) => setId(e.target.value)} placeholder="internal-api" />
        </Field>
        <MatcherFields value={match} onChange={setMatch} />
        <Field label="Classify as">
          <select value={compatibility} onChange={(e) => setCompatibility(e.target.value as Compatibility)}>
            {COMPATIBILITIES.map((c) => (
              <option key={c} value={c}>
                {LABELS[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Reason" hint="Added to the explanation of every change the rule matches.">
          <textarea required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={duplicate || isEmptyMatcher(match)}>
            Save rule
          </Button>
        </footer>
      </form>
    </Dialog>
  );
}

const describeOverride = (override: NonNullable<Settings['rules']>[string] | undefined): string =>
  override === undefined
    ? ''
    : typeof override === 'string'
      ? override
      : (override.compatibility ?? `severity ${override.severity}`);

function Catalogue({
  rules,
  settings,
  editable,
  save,
  inherited,
}: EditorProps & { rules: RuleInfo[]; inherited: string }) {
  const [params, setParams] = useSearchParams();
  const text = params.get('q') ?? '';
  const [onlyChanged, setOnlyChanged] = useState(false);
  const overrides = settings.rules ?? {};
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = rules.filter((rule) => {
    if (onlyChanged && !Object.hasOwn(overrides, rule.id)) return false;
    const haystack = `${rule.id} ${rule.summary} ${rule.formats?.join(' ') ?? ''}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
  const set = (id: string, value: string): void => {
    const { [id]: _, ...rest } = overrides;
    save({ ...settings, rules: value === '' ? rest : { ...rest, [id]: value as Compatibility | 'off' } });
  };
  const patterns = Object.keys(overrides).filter((key) => key.includes('*'));
  return (
    <section>
      <div className="toolbar">
        <h2>Catalogue</h2>
        <input
          type="search"
          aria-label="Filter rules"
          placeholder="Filter rules"
          value={text}
          onChange={(e) => setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })}
        />
        <label className="check">
          <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} />
          Only changed ones
        </label>
        <span className="muted">{count(visible.length, 'rule')}</span>
      </div>
      {patterns.length > 0 && (
        <p className="notice">
          Patterns also apply:{' '}
          {patterns.map((p) => (
            <span key={p}>
              <code>{p}</code> {describeOverride(overrides[p])}{' '}
            </span>
          ))}
        </p>
      )}
      {visible.length === 0 ? (
        <Empty title="No rule matches" />
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Rule</th>
                <th>Built-in</th>
                <th>Applied here</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((rule) => {
                const override = describeOverride(overrides[rule.id]);
                return (
                  <tr key={rule.id}>
                    <td>
                      <code className="strong">{rule.id}</code>
                      <div className="muted">
                        {rule.summary}
                        {rule.formats && ` Only ${rule.formats.join(', ')}.`}
                      </div>
                    </td>
                    <td>
                      <Status kind={rule.compatibility} />
                      <div className="muted">{rule.severity}</div>
                    </td>
                    <td>
                      <select
                        aria-label={`Classification of ${rule.id}`}
                        disabled={!editable}
                        value={override}
                        onChange={(e) => set(rule.id, e.target.value)}
                      >
                        <option value="">{inherited}</option>
                        {COMPATIBILITIES.map((c) => (
                          <option key={c} value={c}>
                            {LABELS[c]}
                          </option>
                        ))}
                        <option value="off">Do not report</option>
                        {override.startsWith('severity') && <option value={override}>{override}</option>}
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

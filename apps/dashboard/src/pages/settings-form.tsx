import type { Thresholds } from '@apicompare/core';
import { useState } from 'react';
import { type Page, request, type Settings, useApi, useSend } from '../api.js';
import { Button, Field, Problem } from '../ui/basics.js';

const LIMITS: { key: 'maxBreaking' | 'maxRisky' | 'maxBehavioural' | 'maxRiskScore'; label: string }[] = [
  { key: 'maxBreaking', label: 'Breaking changes allowed' },
  { key: 'maxRisky', label: 'Changes to review allowed' },
  { key: 'maxBehavioural', label: 'Behavioural changes allowed' },
  { key: 'maxRiskScore', label: 'Highest risk score' },
];

/** Policy and thresholds, for a team or a project. Rule overrides and custom rules are edited under Rules. */
export function SettingsForm({
  settings,
  path,
  editable,
  inherited,
}: {
  settings: Settings;
  path: string;
  editable: boolean;
  /** What applies when nothing is chosen. */
  inherited: string;
}) {
  const policies = useApi<Page<{ name: string; description: string }>>('/policies');
  const [policy, setPolicy] = useState(settings.policy ?? '');
  const [thresholds, setThresholds] = useState<Thresholds>(settings.thresholds ?? {});
  const [strict, setStrict] = useState(settings.strict ?? false);
  const save = useSend((input: object) => request('PATCH', path, input));
  const chosen = policies.data?.items.find((p) => p.name === policy);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const { policy: _policy, thresholds: _thresholds, strict: _strict, ...rest } = settings;
        save.mutate({
          settings: {
            ...rest,
            ...(policy && { policy }),
            ...(Object.keys(thresholds).length > 0 && { thresholds }),
            ...(strict && { strict }),
          },
        });
      }}
    >
      <fieldset disabled={!editable}>
        <Field label="Policy" hint={chosen?.description ?? `Uses the ${inherited}.`}>
          <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
            <option value="">{inherited}</option>
            {policies.data?.items.map((p) => (
              <option key={p.name}>{p.name}</option>
            ))}
          </select>
        </Field>
        <div className="limits">
          {LIMITS.map(({ key, label }) => (
            <Field key={key} label={label}>
              <input
                type="number"
                min={0}
                max={key === 'maxRiskScore' ? 100 : undefined}
                placeholder={thresholds[key] === null ? 'no limit' : inherited}
                value={thresholds[key] ?? ''}
                onChange={(e) => {
                  const next = { ...thresholds };
                  if (e.target.value === '') delete next[key];
                  else next[key] = Number(e.target.value);
                  setThresholds(next);
                }}
              />
            </Field>
          ))}
        </div>
        <label className="check">
          <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
          Refuse specifications that contain errors
        </label>
      </fieldset>
      <Problem error={save.error} />
      {editable && (
        <div className="form-actions">
          <Button type="submit" variant="primary" busy={save.isPending}>
            Save
          </Button>
          <span className="muted">
            {save.isSuccess ? 'Saved. ' : ''}Existing comparisons keep their result until they are evaluated
            again.
          </span>
        </div>
      )}
    </form>
  );
}

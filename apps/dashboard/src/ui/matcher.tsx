import { CATEGORIES, type ChangeMatcher, COMPATIBILITIES, SEVERITIES } from '@apicompare/core';
import { useState } from 'react';
import { Button } from './basics.js';

type FieldName = keyof ChangeMatcher;

const FIELDS: { name: FieldName; label: string; placeholder?: string; options?: readonly string[] }[] = [
  { name: 'rule', label: 'Rule', placeholder: 'response-*' },
  { name: 'operation', label: 'Operation', placeholder: 'GET /internal/*' },
  { name: 'type', label: 'Type', placeholder: 'Order' },
  { name: 'path', label: 'Path in the schema', placeholder: 'address.city' },
  { name: 'code', label: 'Change code', placeholder: 'property.removed' },
  { name: 'id', label: 'Change id', placeholder: '8cb0efcd8a93377c' },
  { name: 'category', label: 'Category', options: CATEGORIES },
  { name: 'compatibility', label: 'Compatibility', options: COMPATIBILITIES },
  { name: 'severity', label: 'Severity', options: SEVERITIES },
  { name: 'direction', label: 'Direction', options: ['input', 'output'] },
];

const labelOf = (name: string): string => FIELDS.find((f) => f.name === name)?.label ?? name;
const asList = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [String(value)]);

export function MatcherText({ match }: { match: ChangeMatcher }) {
  return (
    <span className="matcher">
      {Object.entries(match).map(([name, value]) => {
        const values = asList(value);
        return (
          <span key={name}>
            <span className="muted">{labelOf(name)}</span>{' '}
            {values.slice(0, 3).map((v) => (
              <code key={v}>{v}</code>
            ))}
            {values.length > 3 && <span className="muted">and {values.length - 3} more</span>}
          </span>
        );
      })}
    </span>
  );
}

/** Edits the conditions of a matcher. Several values for one field are separated by commas. */
export function MatcherFields({
  value,
  onChange,
}: {
  value: ChangeMatcher;
  onChange: (value: ChangeMatcher) => void;
}) {
  const [rows, setRows] = useState<{ name: FieldName; text: string }[]>(() => {
    const initial = Object.entries(value).map(([name, v]) => ({
      name: name as FieldName,
      text: asList(v).join(', '),
    }));
    return initial.length > 0 ? initial : [{ name: 'rule', text: '' }];
  });
  const update = (next: typeof rows): void => {
    setRows(next);
    const matcher: Record<string, string | string[]> = {};
    for (const { name, text } of next) {
      const values = text
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
      if (values.length > 0) matcher[name] = values.length === 1 ? values[0]! : values;
    }
    onChange(matcher as ChangeMatcher);
  };
  const unused = FIELDS.filter((f) => !rows.some((r) => r.name === f.name));
  return (
    <fieldset className="matcher-fields">
      <legend>Applies to changes where</legend>
      {rows.map((row, index) => {
        const field = FIELDS.find((f) => f.name === row.name)!;
        const set = (patch: Partial<typeof row>) =>
          update(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
        return (
          <div className="matcher-row" key={row.name}>
            <select
              aria-label="Field"
              value={row.name}
              onChange={(e) => set({ name: e.target.value as FieldName, text: '' })}
            >
              {[field, ...unused].map((f) => (
                <option key={f.name} value={f.name}>
                  {f.label}
                </option>
              ))}
            </select>
            {field.options ? (
              <select
                aria-label={field.label}
                value={row.text}
                onChange={(e) => set({ text: e.target.value })}
              >
                <option value="">Choose…</option>
                {field.options.map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            ) : (
              <input
                aria-label={field.label}
                value={row.text}
                placeholder={field.placeholder}
                onChange={(e) => set({ text: e.target.value })}
              />
            )}
            <Button
              variant="quiet"
              aria-label={`Remove the condition on ${field.label}`}
              disabled={rows.length === 1}
              onClick={() => update(rows.filter((_, i) => i !== index))}
            >
              ✕
            </Button>
          </div>
        );
      })}
      <Button variant="quiet" onClick={() => update([...rows, { name: unused[0]!.name, text: '' }])}>
        Add a condition
      </Button>
      <p className="hint">
        All conditions have to match. Use * as a wildcard and commas between alternatives.
      </p>
    </fieldset>
  );
}

export const isEmptyMatcher = (match: ChangeMatcher): boolean => Object.keys(match).length === 0;

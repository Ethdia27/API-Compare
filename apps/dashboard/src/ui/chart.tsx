// biome-ignore-all lint/a11y/useSemanticElements: a fieldset cannot be part of an image.
// biome-ignore-all lint/a11y/noNoninteractiveTabindex: arrow keys move through the releases.
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ComparisonSummary } from '../api.js';
import { Icon, LABELS } from './basics.js';

const SERIES = ['breaking', 'risky', 'behavioural'] as const;
const LEFT = 36;
const BARS = { top: 8, height: 130 };
const RISK = { top: 178, height: 90 };
const HEIGHT = 296;

/** Rounds the axis up to a value that divides into two or four whole steps. */
function niceMax(value: number): number {
  for (const step of [4, 8, 12, 20, 40, 60, 80, 100, 200, 400, 800, 1000]) if (value <= step) return step;
  return Math.ceil(value / 1000) * 1000;
}

/**
 * Changes and risk per release. The two measures have different units, so they get a plot each instead of two
 * axes in one. Expects the oldest release first.
 */
export function ReleaseChart({ releases }: { releases: ComparisonSummary[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);
  const navigate = useNavigate();
  const description = useId();
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(320, entry!.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const step = (width - LEFT) / releases.length;
  const barWidth = Math.min(24, step * 0.6);
  const center = (i: number): number => LEFT + step * (i + 0.5);
  const max = niceMax(Math.max(...releases.map((r) => SERIES.reduce((sum, s) => sum + r.counts[s], 0))));
  const barY = (value: number): number => BARS.top + BARS.height * (1 - value / max);
  const riskY = (value: number): number => RISK.top + RISK.height * (1 - value / 100);
  const line = releases.map((r, i) => `${i === 0 ? 'M' : 'L'}${center(i)},${riskY(r.risk.score)}`).join('');
  const labelEvery = Math.ceil(90 / step);
  const open = (release: ComparisonSummary) =>
    navigate(`/projects/${release.project}/comparisons/${release.id}`);
  const onKeyDown = (event: KeyboardEvent): void => {
    const last = releases.length - 1;
    if (event.key === 'ArrowRight') setActive((i) => Math.min(last, (i ?? -1) + 1));
    else if (event.key === 'ArrowLeft') setActive((i) => Math.max(0, (i ?? last + 1) - 1));
    else if (event.key === 'Enter' && active !== null) open(releases[active]!);
    else return;
    event.preventDefault();
  };
  const shown = active === null ? undefined : releases[active];

  return (
    <div className="chart" ref={box}>
      <ul className="legend">
        {SERIES.map((s) => (
          <li key={s}>
            <span className={`swatch ${s}`} />
            {LABELS[s]}
          </li>
        ))}
      </ul>
      <svg
        viewBox={`0 0 ${width} ${HEIGHT}`}
        height={HEIGHT}
        role="group"
        aria-roledescription="chart"
        aria-label="Changes and risk score per release"
        aria-describedby={description}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
      >
        {[0, max / 2, max].map((tick) => (
          <g key={tick}>
            <line
              className={tick === 0 ? 'baseline' : 'grid'}
              x1={LEFT}
              x2={width}
              y1={barY(tick)}
              y2={barY(tick)}
            />
            <text className="tick" x={LEFT - 8} y={barY(tick) + 4} textAnchor="end">
              {tick}
            </text>
          </g>
        ))}
        {releases.map((release, i) => {
          let base = 0;
          const top = SERIES.findLast((s) => release.counts[s] > 0);
          return SERIES.map((s) => {
            const value = release.counts[s];
            if (value === 0) return null;
            const y = barY(base + value);
            const gap = base === 0 ? 0 : 2;
            const height = Math.max(1, barY(base) - y - gap);
            base += value;
            const x = center(i) - barWidth / 2;
            const r = s === top ? Math.min(4, height) : 0;
            return (
              <path
                key={`${release.id}-${s}`}
                className={`bar ${s}`}
                d={`M${x},${y + height}V${y + r}q0,${-r} ${r},${-r}H${x + barWidth - r}q${r},0 ${r},${r}V${y + height}Z`}
              />
            );
          });
        })}

        <text className="plot-title" x={0} y={RISK.top - 14}>
          Risk score
        </text>
        {[0, 50, 100].map((tick) => (
          <g key={tick}>
            <line
              className={tick === 0 ? 'baseline' : 'grid'}
              x1={LEFT}
              x2={width}
              y1={riskY(tick)}
              y2={riskY(tick)}
            />
            <text className="tick" x={LEFT - 8} y={riskY(tick) + 4} textAnchor="end">
              {tick}
            </text>
          </g>
        ))}
        <path className="line" d={line} />
        {releases.map((release, i) => (
          <circle key={release.id} className="point" cx={center(i)} cy={riskY(release.risk.score)} r={4} />
        ))}
        {releases.map(
          (release, i) =>
            i % labelEvery === 0 && (
              <text key={release.id} className="tick" x={center(i)} y={HEIGHT - 6} textAnchor="middle">
                {release.new.length > 12 ? `${release.new.slice(0, 11)}…` : release.new}
              </text>
            ),
        )}
        {active !== null && (
          <line
            className="crosshair"
            x1={center(active)}
            x2={center(active)}
            y1={BARS.top}
            y2={RISK.top + RISK.height}
          />
        )}
        {releases.map((release, i) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: the keyboard is handled by the chart as a whole.
          <rect
            key={release.id}
            className="hit"
            x={LEFT + step * i}
            y={0}
            width={step}
            height={HEIGHT}
            onPointerEnter={() => setActive(i)}
            onClick={() => open(release)}
          />
        ))}
      </svg>
      <p id={description} className="sr" aria-live="polite">
        {shown
          ? `${shown.new}: ${SERIES.map((s) => `${shown.counts[s]} ${LABELS[s]}`).join(', ')}, risk ${shown.risk.score}`
          : 'Use the arrow keys to move through the releases. The table below has the same data.'}
      </p>
      {shown && active !== null && (
        <div className="tooltip" style={{ left: Math.min(Math.max(center(active), 100), width - 100) }}>
          <strong>
            {shown.old} → {shown.new}
          </strong>
          {SERIES.map((s) => (
            <span key={s}>
              <Icon kind={s} /> {LABELS[s]} <b>{shown.counts[s]}</b>
            </span>
          ))}
          <span>
            Risk <b>{shown.risk.score}</b>
          </span>
        </div>
      )}
    </div>
  );
}

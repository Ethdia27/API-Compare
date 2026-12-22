export const STYLES = `
:root{color-scheme:light;--page:#f9f9f9;--card:#fff;--ink:#191919;--muted:#666;--line:#e7e7e7;--accent:#1b64be;
--breaking:#dc3c3d;--risky:#fbb315;--behavioural:#257de0;--compatible:#0aac23;--soft:#f3f3f3}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--page:#0b0b0b;--card:#191919;--ink:#efefef;--muted:#9c9c9c;--line:#303030;--accent:#84b9f3;--behavioural:#338ced;--soft:#242424}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header.top,main,footer{max-width:1040px;margin:0 auto;padding:0 20px}
header.top{padding-top:32px}
.brand{margin:0;color:var(--muted);font-weight:600;font-size:13px}
h1{margin:4px 0 8px;font-size:26px;line-height:1.25;overflow-wrap:anywhere}
h2{font-size:18px;margin:0 0 12px}h3{font-size:15px;margin:20px 0 8px}
svg{width:1em;height:1em;fill:currentColor;vertical-align:-.12em;flex:none;align-self:center}
code{font:.92em/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--soft);border-radius:4px;padding:1px 4px;overflow-wrap:anywhere}
a{color:var(--accent)}
.muted{color:var(--muted)}.num{text-align:right;font-variant-numeric:tabular-nums}
.verdict{margin:0 0 20px;font-weight:600;font-size:17px}
.verdict.fail svg,.fail svg{color:var(--breaking)}.verdict.pass svg{color:var(--compatible)}.warn svg{color:var(--risky)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:20px;margin:0 0 20px}
.service{margin-top:28px}
.versions{margin:0 0 16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:16px;margin:0 0 16px}
.tiles dt{color:var(--muted);font-size:13px;display:flex;gap:6px;align-items:center}
.tiles dd{margin:2px 0 0;font-size:26px;font-weight:600;line-height:1.2}
.tiles small{display:block;font-size:13px;font-weight:400;color:var(--muted)}
.tiles div:nth-child(1) svg{color:var(--breaking)}.tiles div:nth-child(2) svg{color:var(--risky)}.tiles div:nth-child(3) svg{color:var(--behavioural)}.tiles div:nth-child(4) svg{color:var(--compatible)}
.segments{display:flex;gap:2px;height:8px;margin:0 0 16px}
.segments span{border-radius:4px;min-width:6px}
.segments .breaking{background:var(--breaking)}.segments .risky{background:var(--risky)}.segments .behavioural{background:var(--behavioural)}.segments .compatible{background:var(--compatible)}
.callout{background:var(--soft);border-radius:8px;padding:10px 12px;margin:8px 0}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
thead th{font-size:13px;color:var(--muted);font-weight:500}
tbody tr:last-child>*{border-bottom:0}
.plain{list-style:none;padding:0;margin:0}.plain li{padding:4px 0}
.badge,.chip{display:inline-flex;gap:5px;align-items:baseline;font-size:13px;font-weight:500;white-space:nowrap}
.breaking>svg{color:var(--breaking)}.risky>svg{color:var(--risky)}.behavioural>svg{color:var(--behavioural)}.compatible>svg{color:var(--compatible)}
.filters{position:sticky;top:0;z-index:1;display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:var(--page);padding:12px 0;border-bottom:1px solid var(--line)}
.filters[hidden]{display:none}
.filters input[type=search]{flex:1 1 220px}
.filters input[type=search],.filters select{font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:7px 10px}
fieldset{border:0;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.filters label{cursor:pointer}
.filters input[type=checkbox]{position:absolute;opacity:0}
.chip{border:1px solid var(--line);border-radius:99px;padding:5px 11px;background:var(--card)}
input:not(:checked)+.chip{opacity:.45;text-decoration:line-through}
input:focus-visible+.chip,summary:focus-visible,a:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.changes{list-style:none;padding:0;margin:0}
.change{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:0 0 10px}
.change[hidden]{display:none}
.change>details>summary{list-style:none;cursor:pointer;display:grid;grid-template-columns:118px 1fr auto;gap:12px;padding:12px 16px;align-items:start}
summary::-webkit-details-marker{display:none}
.title{font-weight:600;overflow-wrap:anywhere}.title code{font-weight:500}
.path{display:block;color:var(--muted);font-weight:400;font-size:13px;margin-top:2px}
.severity{color:var(--muted);font-size:13px}
.body{padding:0 16px 14px 146px}
.body p{margin:8px 0}
.directions{margin:8px 0}.directions dt{font-weight:600;font-size:13px;margin-top:8px}.directions dt .badge{margin-left:6px}.directions dd{margin:2px 0 0}
.diff th{width:80px;color:var(--muted);font-weight:500}.diff th,.diff td{padding:5px 0}
.nested{margin:8px 0}.nested summary{cursor:pointer;color:var(--accent)}.nested ul{margin:6px 0;padding-left:20px}
.points{display:inline-block;min-width:32px;font-variant-numeric:tabular-nums}
.meta{color:var(--muted);font-size:13px}
.suppressed{opacity:.75}
.empty{text-align:center;color:var(--muted);padding:32px 0}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
footer{color:var(--muted);font-size:13px;padding-top:12px;padding-bottom:40px}
@media (max-width:640px){.change>details>summary{grid-template-columns:1fr auto}.title{grid-column:1/-1;grid-row:2}.body{padding-left:16px}}
@media print{.filters{display:none!important}.change{break-inside:avoid}body{background:#fff}}
`;

/** Filters the list in place. Uses no data from the report beyond the attributes already in the page. */
export const SCRIPT = `
(() => {
  const form = document.getElementById('filters');
  if (!form) return;
  form.hidden = false;
  const items = [...document.querySelectorAll('.change')];
  const none = document.getElementById('no-match');
  const apply = () => {
    const data = new FormData(form);
    const kinds = data.getAll('compatibility');
    const words = String(data.get('q')).toLowerCase().split(/\\s+/).filter(Boolean);
    let visible = 0;
    for (const item of items) {
      const { compatibility, category, text } = item.dataset;
      item.hidden = !(kinds.includes(compatibility) && (!data.get('category') || data.get('category') === category) && words.every((w) => text.includes(w)));
      if (!item.hidden) visible++;
    }
    none.hidden = visible > 0;
  };
  form.addEventListener('input', apply);
  form.addEventListener('submit', (event) => event.preventDefault());
  if (location.hash) document.getElementById(location.hash.slice(1))?.querySelector('details')?.setAttribute('open', '');
})();
`;

import type { AnyReport } from './common.js';
import { type HtmlOptions, renderHtml } from './html.js';
import { renderJson } from './json.js';
import { renderJUnit } from './junit.js';
import { type MarkdownOptions, renderMarkdown } from './markdown.js';
import { type Locate, renderSarif } from './sarif.js';
import { renderText, type TextOptions } from './text.js';

export { type AnyReport, headline, isWorkspace, servicesOf } from './common.js';
export { type HtmlOptions, renderHtml } from './html.js';
export { renderJson } from './json.js';
export { renderJUnit } from './junit.js';
export { type MarkdownOptions, renderMarkdown } from './markdown.js';
export { type Locate, renderSarif, type SourceLocation } from './sarif.js';
export { renderText, type TextOptions, type TextStyle } from './text.js';

export const REPORT_FORMATS = ['text', 'json', 'html', 'markdown', 'sarif', 'junit'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export interface RenderOptions {
  text?: TextOptions;
  html?: HtmlOptions;
  markdown?: MarkdownOptions;
  locate?: Locate;
}

export function renderReport(report: AnyReport, format: ReportFormat, options: RenderOptions = {}): string {
  switch (format) {
    case 'text':
      return renderText(report, options.text);
    case 'json':
      return renderJson(report);
    case 'html':
      return renderHtml(report, options.html);
    case 'markdown':
      return renderMarkdown(report, options.markdown);
    case 'sarif':
      return renderSarif(report, options.locate ? { locate: options.locate } : {});
    case 'junit':
      return renderJUnit(report);
  }
}

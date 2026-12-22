import { randomUUID } from 'node:crypto';

/** Workflow commands are line based, so everything that could end a line or a field has to be encoded. */
const escapeData = (text: string): string =>
  text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (text: string): string => escapeData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');

export interface WorkflowAnnotation {
  level: 'error' | 'warning' | 'notice';
  title: string;
  message: string;
  file?: string | undefined;
  line?: number | undefined;
}

export function annotationCommand({ level, title, message, file, line }: WorkflowAnnotation): string {
  const properties = [
    file === undefined ? undefined : `file=${escapeProperty(file)}`,
    line === undefined ? undefined : `line=${line}`,
    `title=${escapeProperty(title)}`,
  ].filter(Boolean);
  return `::${level} ${properties.join(',')}::${escapeData(message)}\n`;
}

/** Content for the file behind `GITHUB_OUTPUT`. The delimiter is random, so a value cannot end its own block. */
export function outputBlock(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([name, value]) => {
      const delimiter = `ghadelimiter_${randomUUID()}`;
      return `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
    })
    .join('');
}

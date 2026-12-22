import { createHash, randomBytes } from 'node:crypto';

let last = 0;
let sequence = 0;

/** UUIDv7 with a counter in the bits after the timestamp, so that ids of one process never go backwards. */
export function newId(): string {
  const now = Date.now();
  if (now > last) {
    last = now;
    sequence = 0;
  } else if (++sequence > 0xfff) {
    last++;
    sequence = 0;
  }
  const time = last.toString(16).padStart(12, '0');
  const random = randomBytes(8);
  random[0] = (random[0]! & 0x3f) | 0x80;
  const tail = random.toString('hex');
  const counter = sequence.toString(16).padStart(3, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7${counter}-${tail.slice(0, 4)}-${tail.slice(4)}`;
}

/** The prefix lets secret scanners recognise leaked tokens. */
export const newToken = (): string => `apc_${randomBytes(32).toString('base64url')}`;
export const newSecret = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

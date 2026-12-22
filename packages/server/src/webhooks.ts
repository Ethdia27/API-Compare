import { createHmac } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Database } from './db/index.js';
import { deliveries, type EventName, webhooks } from './db/schema.js';
import { newId } from './ids.js';

const MAX_ATTEMPTS = 6;
const TIMEOUT = 10_000;

const privateAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  privateAddresses.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 127],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  privateAddresses.addSubnet(network, prefix, 'ipv6');
}

/** IPv4 addresses mapped into IPv6 are covered: `BlockList` checks them against the IPv4 rules. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  return family === 0 || privateAddresses.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

export interface DeliveryPayload {
  id: string;
  event: EventName | 'ping';
  createdAt: string;
  team: string;
  /** Sentence for chat integrations. */
  message: string;
  url?: string;
  data: Record<string, unknown>;
}

export function sign(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export interface WebhookOptions {
  /** Allows targets in private networks. Off by default, so that the server cannot be used to probe them. */
  allowPrivate: boolean;
  log: { warn(data: object, message: string): void };
}

/**
 * Delivers events at least once. Deliveries are rows, so they survive restarts, and several instances can share
 * the work: each claims rows with `SKIP LOCKED` and a lease.
 */
export class WebhookDispatcher {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly db: Database,
    private readonly options: WebhookOptions,
  ) {}

  start(interval = 5000): void {
    this.timer = setInterval(() => void this.flush(), interval);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** Queues an event for every webhook of the team that subscribed to it. */
  async emit(teamId: string, payload: Omit<DeliveryPayload, 'id' | 'createdAt'>): Promise<void> {
    const targets = await this.db
      .select({ id: webhooks.id, events: webhooks.events })
      .from(webhooks)
      .where(and(eq(webhooks.teamId, teamId), eq(webhooks.active, true)));
    for (const target of targets) {
      if (target.events.includes(payload.event as EventName)) await this.enqueue(target.id, payload);
    }
    // Not awaited: the request that caused the event must not wait for other people's servers.
    if (targets.length > 0) void this.flush();
  }

  async enqueue(webhookId: string, payload: Omit<DeliveryPayload, 'id' | 'createdAt'>): Promise<string> {
    const id = newId();
    const complete: DeliveryPayload = { id, createdAt: new Date().toISOString(), ...payload };
    await this.db.insert(deliveries).values({ id, webhookId, event: payload.event, payload: complete });
    return id;
  }

  /** Sends everything that is due. Calls while a run is in progress join it. */
  flush(): Promise<void> {
    this.running ??= this.run()
      .catch((error: Error) => this.options.log.warn({ error: error.message }, 'webhook run failed'))
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async run(): Promise<void> {
    for (;;) {
      const due = this.db
        .select({ id: deliveries.id })
        .from(deliveries)
        .where(and(eq(deliveries.status, 'pending'), lte(deliveries.nextAttemptAt, sql`now()`)))
        .orderBy(deliveries.id)
        .limit(10)
        .for('update', { skipLocked: true });
      const claimed = await this.db
        .update(deliveries)
        .set({ attempts: sql`${deliveries.attempts} + 1`, nextAttemptAt: sql`now() + interval '1 minute'` })
        .where(inArray(deliveries.id, due))
        .returning();
      if (claimed.length === 0) return;
      await Promise.all(claimed.map((delivery) => this.deliver(delivery)));
    }
  }

  private async deliver(delivery: typeof deliveries.$inferSelect): Promise<void> {
    const [webhook] = await this.db.select().from(webhooks).where(eq(webhooks.id, delivery.webhookId));
    if (!webhook) return;
    const payload = delivery.payload as DeliveryPayload;
    const body = JSON.stringify(webhook.type === 'slack' ? toSlack(payload) : payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    let status: number | null = null;
    let error: string | null = null;
    try {
      status = await this.post(webhook.url, body, {
        'content-type': 'application/json',
        'user-agent': 'APICompare-Webhook',
        'x-apicompare-event': payload.event,
        'x-apicompare-delivery': delivery.id,
        'x-apicompare-timestamp': timestamp,
        'x-apicompare-signature-256': sign(webhook.secret, timestamp, body),
      });
      if (status < 200 || status > 299) error = `The receiver answered with status ${status}.`;
    } catch (cause) {
      error = (cause as Error).message;
    }
    const exhausted = delivery.attempts >= MAX_ATTEMPTS;
    // 30 s, 2 min, 8 min, 32 min, 2 h
    const delay = 30 * 4 ** (delivery.attempts - 1);
    await this.db
      .update(deliveries)
      .set({
        status: error === null ? 'delivered' : exhausted ? 'failed' : 'pending',
        responseStatus: status,
        error,
        nextAttemptAt: new Date(Date.now() + delay * 1000),
      })
      .where(eq(deliveries.id, delivery.id));
    if (error !== null) this.options.log.warn({ delivery: delivery.id, error }, 'webhook delivery failed');
  }

  private post(target: string, body: string, headers: Record<string, string>): Promise<number> {
    const url = new URL(target);
    const { allowPrivate } = this.options;
    const refuse = (): Error => new Error('The address belongs to a private network.');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!allowPrivate && isIP(host) !== 0 && isPrivateAddress(host)) return Promise.reject(refuse());
    return new Promise((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http;
      const request = client.request(
        url,
        {
          method: 'POST',
          headers: { ...headers, 'content-length': Buffer.byteLength(body) },
          signal: AbortSignal.timeout(TIMEOUT),
          // Checked while connecting, so a name cannot resolve to something else after the check.
          lookup: (hostname, options, callback) => {
            dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
              const usable = allowPrivate
                ? addresses
                : addresses?.filter((a) => !isPrivateAddress(a.address));
              if (error) return callback(error, '', 4);
              if (usable.length === 0) return callback(refuse(), '', 4);
              if (options.all) return callback(null, usable);
              return callback(null, usable[0]!.address, usable[0]!.family);
            });
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      request.on('error', reject);
      request.end(body);
    });
  }
}

function toSlack({ message, url }: DeliveryPayload): unknown {
  const text = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return { text: url === undefined ? text : `${text} <${url}|Open report>` };
}

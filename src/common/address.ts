import { createHmac } from 'crypto';
import type { Request } from 'express';
import type { IncomingMessage } from 'http';
import { isIPv6 } from 'net';

/**
 * Who a request comes from, for limits. A home with IPv6 has billions of addresses that
 * all begin the same, so only that beginning counts.
 */
export function networkOf({ ip = '' }: Pick<Request, 'ip'>): string {
  const [address] = ip.split('%');
  if (!isIPv6(address)) return address;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (v4) return v4[1];
  const [start, end] = address.split('::');
  const parts = start ? start.split(':') : [];
  if (end !== undefined) {
    const rest = end ? end.split(':').length : 0;
    parts.push(...Array<string>(8 - parts.length - rest).fill('0'));
  }
  return [...parts, ...(end ? end.split(':') : [])]
    .slice(0, 4)
    .map((part) => part.replace(/^0+(?=.)/, '').toLowerCase())
    .join(':');
}

/** The same address that Express finds, for a request that does not go through it. */
export function addressOf(request: IncomingMessage, trustProxy: number) {
  const passed = String(request.headers['x-forwarded-for'] ?? '');
  const hops = [
    request.socket.remoteAddress ?? '',
    ...passed
      .split(',')
      .map((address) => address.trim())
      .filter(Boolean)
      .reverse(),
  ];
  return hops[Math.min(trustProxy, hops.length - 1)];
}

/** Something to compare later without keeping it: nobody can turn it back. */
export const hidden = (text: string, secret: string) =>
  createHmac('sha256', secret).update(text).digest('base64url').slice(0, 22);

export const hiddenNetwork = (request: Pick<Request, 'ip'>, secret: string) =>
  hidden(`network ${networkOf(request)}`, secret);

import { createHmac } from 'crypto';
import type { Request } from 'express';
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

/** The same without the address itself, for keeping: nobody can turn it back. */
export const hiddenNetwork = (request: Pick<Request, 'ip'>, secret: string) =>
  createHmac('sha256', secret)
    .update(`network ${networkOf(request)}`)
    .digest('base64url')
    .slice(0, 22);

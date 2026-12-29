import type { Request, Response } from 'express';
import { countProxies } from '../src/common/proxies';

const visit = (trusted: number, ...addresses: (string | undefined)[]) => {
  const logger = { log: jest.fn(), warn: jest.fn() };
  const next = jest.fn();
  const count = countProxies(trusted, logger as never);
  for (const address of addresses) {
    const headers = address ? { 'x-forwarded-for': address } : {};
    count({ headers } as unknown as Request, {} as Response, next);
  }
  expect(next).toHaveBeenCalledTimes(addresses.length);
  return logger;
};

it('says once how many proxies there are, without an address', () => {
  const { log, warn } = visit(
    1,
    undefined,
    '203.0.113.7, 10.0.0.1',
    '10.0.0.1',
  );
  expect(log).not.toHaveBeenCalled();
  expect(warn.mock.calls).toEqual([
    ['The first visit came through 2 of them, and TRUST_PROXY is 1'],
  ]);
});

it('does not warn when the setting is right', () => {
  const { log, warn } = visit(1, '203.0.113.7');
  expect(log).toHaveBeenCalledTimes(1);
  expect(warn).not.toHaveBeenCalled();
});

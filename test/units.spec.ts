import { Presence } from '../src/chat/presence';
import { RateLimiter } from '../src/chat/rate-limiter';
import { loadConfig } from '../src/config';
import { detectImageType } from '../src/images/image-type';
import { PNG } from './helpers';

describe('settings', () => {
  const secret = 'x'.repeat(32);

  it('refuses to start a live site without a strong secret', () => {
    expect(() => loadConfig({})).toThrow('JWT_SECRET');
    expect(() =>
      loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'short' }),
    ).toThrow('JWT_SECRET');
    expect(() =>
      loadConfig({ NODE_ENV: 'development', JWT_SECRET: 'short' }),
    ).toThrow('JWT_SECRET');
  });

  it('makes a new random secret on each start while developing', () => {
    const make = () => loadConfig({ NODE_ENV: 'development' }).jwtSecret;
    expect(make()).not.toBe(make());
  });

  it('reads several website addresses', () => {
    const { clientOrigins } = loadConfig({
      JWT_SECRET: secret,
      CLIENT_URL: 'https://a.example/, https://b.example',
    });
    expect(clientOrigins).toEqual(['https://a.example', 'https://b.example']);
  });

  it('rejects numbers that make no sense', () => {
    expect(() => loadConfig({ JWT_SECRET: secret, PORT: 'abc' })).toThrow(
      'PORT',
    );
    expect(() =>
      loadConfig({ JWT_SECRET: secret, SESSION_HOURS: '0' }),
    ).toThrow('SESSION_HOURS');
  });
});

describe('picture type', () => {
  it('comes from the content', () => {
    const pad = (start: string) =>
      Buffer.concat([Buffer.from(start, 'latin1'), Buffer.alloc(12)]);
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(pad('\xff\xd8\xff'))).toBe('image/jpeg');
    expect(detectImageType(pad('GIF89a'))).toBe('image/gif');
    expect(detectImageType(Buffer.from('RIFF0000WEBPVP8 '))).toBe('image/webp');
  });

  it('refuses everything else', () => {
    expect(detectImageType(Buffer.from('<svg onload="alert(1)"></svg>'))).toBe(
      null,
    );
    expect(detectImageType(Buffer.from('RIFF0000WAVEfmt '))).toBe(null);
    expect(detectImageType(Buffer.alloc(0))).toBe(null);
  });
});

describe('rate limiter', () => {
  it('blocks after the limit and opens again later, per person', () => {
    const limiter = new RateLimiter(2, 1000);
    expect([1, 2, 3].map(() => limiter.allow('ann', 0))).toEqual([
      true,
      true,
      false,
    ]);
    expect(limiter.allow('bob', 0)).toBe(true);
    expect(limiter.allow('ann', 1000)).toBe(true);
  });
});

describe('presence', () => {
  it('keeps someone online until their last tab closes', () => {
    const presence = new Presence();
    const ann = { username: 'ann', avatar: null };
    expect(presence.join('r', 'tab1', ann)).toBe(true);
    expect(presence.join('r', 'tab2', ann)).toBe(false);
    expect(presence.leave('r', 'tab1', 'ann')).toBe(false);
    expect(presence.count('r')).toBe(1);
    expect(presence.leave('r', 'tab2', 'ann')).toBe(true);
    expect(presence.count('r')).toBe(0);
    expect(presence.leave('r', 'tab2', 'ann')).toBe(false);
  });
});

import { weakness } from '../src/auth/passwords';
import { deviceName } from '../src/auth/session.schema';
import { namesIn } from '../src/chat/message-content';
import { addressOf } from '../src/common/address';
import { RateLimiter } from '../src/common/rate-limiter';
import { oneLine } from '../src/common/text';
import { loadConfig } from '../src/config';
import { detectImageType } from '../src/images/image-type';
import { Presence } from '../src/live/presence';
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
    presence.connect('ann', 'tab1');
    presence.connect('ann', 'tab2');
    expect(presence.addTo('r', 'ann')).toBe(true);
    expect(presence.addTo('r', 'ann')).toBe(false);
    expect(presence.disconnect('ann', 'tab1')).toEqual([]);
    expect(presence.count('r')).toBe(1);
    expect(presence.disconnect('ann', 'tab2')).toEqual(['r']);
    expect(presence.count('r')).toBe(0);
    expect(presence.disconnect('ann', 'tab2')).toEqual([]);
  });

  it('hides someone at once, also while an old connection is still closing', () => {
    const presence = new Presence();
    presence.connect('ann', 'phone');
    presence.addTo('r', 'ann');
    expect(presence.choose('ann', true)).toEqual(['r']);
    presence.connect('ann', 'laptop', true);
    expect(presence.addTo('r', 'ann')).toBe(false);
    presence.disconnect('ann', 'phone');
    presence.choose('ann', false);
    expect(presence.addTo('r', 'ann')).toBe(true);
  });

  it('never shows someone who is not connected', () => {
    const presence = new Presence();
    expect(presence.addTo('r', 'bob')).toBe(false);
    expect(presence.in('r')).toEqual([]);
  });
});

describe('passwords', () => {
  it.each(['password123', 'aaaaaaaaaa', '12345678', 'qwertyui', 'maryam12'])(
    'like "%s" are refused',
    (password) => expect(weakness(password, 'maryam')).not.toBe(''),
  );

  it('that bcrypt would cut are refused, counted in bytes', () => {
    expect(weakness('پاکستان زندہ باد '.repeat(3), 'maryam')).toMatch(/long/);
  });

  it('that are hard to guess are fine', () => {
    expect(weakness('correct horse', 'maryam')).toBe('');
    expect(weakness('maryam loves tea', 'maryam')).toBe('');
  });
});

describe('names in a message', () => {
  it('are found after an @, but not in email addresses', () => {
    expect(namesIn('Hi @ann. and (@bob-x) mail me@home.com @ab')).toEqual([
      'ann.',
      'ann',
      'bob-x',
    ]);
  });
});

describe('device names', () => {
  it('are easy to read', () => {
    expect(
      deviceName(
        'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
      ),
    ).toBe('Chrome on Windows');
    expect(deviceName('curl/8')).toBe('Unknown device');
  });
});

describe('a name on one line', () => {
  it.each([
    ['ann\u200b', 'ann'],
    ['a\u200dnn\ufe0e', 'ann'],
    ['\u2060ann\u00ad \u200c', 'ann'],
    ['ann\u202egpj.exe', 'ann gpj.exe'],
  ])('%j has nothing hidden in it', (typed, shown) => {
    expect(oneLine(typed)).toBe(shown);
  });

  it.each(['👨‍👩‍👧 family', '❤️ ann', 'می‌خواهم', 'क्‍ष', 'Zoë 🏳️‍🌈'])(
    '%s stays as it is',
    (name) => {
      expect(oneLine(name)).toBe(name);
    },
  );
});

it('finds the address behind the trusted proxies', () => {
  const from = (trusted: number, passed?: string) =>
    addressOf(
      {
        headers: { 'x-forwarded-for': passed },
        socket: { remoteAddress: '10.0.0.1' },
      } as never,
      trusted,
    );
  expect(from(0, '6.6.6.6')).toBe('10.0.0.1');
  expect(from(1, '6.6.6.6, 203.0.113.7')).toBe('203.0.113.7');
  expect(from(2, '203.0.113.7, 10.0.0.2')).toBe('203.0.113.7');
  expect(from(1)).toBe('10.0.0.1');
});

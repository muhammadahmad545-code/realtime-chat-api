import { isQuiet, isZone } from '../src/push/quiet';

const at = (time: string) => new Date(`2026-06-15T${time}:00Z`);

describe('Quiet hours', () => {
  it('can go past midnight', () => {
    const night = { from: 22 * 60, to: 7 * 60, zone: 'UTC' };
    expect(isQuiet(night, at('21:59'))).toBe(false);
    expect(isQuiet(night, at('22:00'))).toBe(true);
    expect(isQuiet(night, at('00:00'))).toBe(true);
    expect(isQuiet(night, at('06:59'))).toBe(true);
    expect(isQuiet(night, at('07:00'))).toBe(false);
  });

  it('can be on one day', () => {
    const lunch = { from: 12 * 60, to: 13 * 60, zone: 'UTC' };
    expect(isQuiet(lunch, at('11:59'))).toBe(false);
    expect(isQuiet(lunch, at('12:30'))).toBe(true);
    expect(isQuiet(lunch, at('13:00'))).toBe(false);
  });

  it('follow the clock where the person lives', () => {
    const night = { from: 22 * 60, to: 7 * 60, zone: 'Asia/Karachi' };
    expect(isQuiet(night, at('17:00'))).toBe(true);
    expect(isQuiet(night, at('02:00'))).toBe(false);
    // Summer time counts too.
    const berlin = { from: 14 * 60, to: 15 * 60, zone: 'Europe/Berlin' };
    expect(isQuiet(berlin, at('12:30'))).toBe(true);
    expect(isQuiet(berlin, new Date('2026-01-15T13:30:00Z'))).toBe(true);
  });

  it('knows real time zones', () => {
    expect(isZone('Asia/Karachi')).toBe(true);
    expect(isZone('Moon/Base')).toBe(false);
    expect(isQuiet({ from: 0, to: 1439, zone: 'Moon/Base' })).toBe(false);
  });
});

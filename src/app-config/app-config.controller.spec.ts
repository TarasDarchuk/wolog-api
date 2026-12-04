import { ClientConfigController, readFlag } from './app-config.controller';

describe('ClientConfigController', () => {
  const original = process.env.HOLIDAY_THEME;
  afterEach(() => {
    if (original === undefined) delete process.env.HOLIDAY_THEME;
    else process.env.HOLIDAY_THEME = original;
  });

  it('reads HOLIDAY_THEME', () => {
    const controller = new ClientConfigController();
    process.env.HOLIDAY_THEME = 'on';
    expect(controller.get()).toEqual({ holidayTheme: true });
    process.env.HOLIDAY_THEME = 'off';
    expect(controller.get()).toEqual({ holidayTheme: false });
    delete process.env.HOLIDAY_THEME;
    expect(controller.get()).toEqual({ holidayTheme: null });
  });

  it('parses flag values', () => {
    expect(readFlag(' TRUE ')).toBe(true);
    expect(readFlag('1')).toBe(true);
    expect(readFlag('no')).toBe(false);
    expect(readFlag('maybe')).toBeNull();
    expect(readFlag('')).toBeNull();
  });
});

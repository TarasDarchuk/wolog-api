import { Controller, Get, Header } from '@nestjs/common';
import { Public } from '../common/decorators/public.decorator.js';

/** Value of an on/off env flag: `true`/`false`, or `null` when unset (the app decides). */
export function readFlag(value: string | undefined): boolean | null {
  const v = value?.trim().toLowerCase();
  if (!v) return null;
  if (['on', 'true', '1', 'yes'].includes(v)) return true;
  if (['off', 'false', '0', 'no'].includes(v)) return false;
  return null;
}

/**
 * Remote switches for the apps, flipped with Railway variables (no release needed).
 * - `holidayTheme` (`HOLIDAY_THEME=on|off`): festive look in the iOS app (snow, holiday
 *   confetti). `null` when unset: the app falls back to its own date window (Dec 1 – Jan 7).
 */
@Controller('app-config')
export class ClientConfigController {
  @Public()
  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  get() {
    return { holidayTheme: readFlag(process.env.HOLIDAY_THEME) };
  }
}

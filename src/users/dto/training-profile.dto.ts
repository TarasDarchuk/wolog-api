import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';

export const TRAINING_GOALS = ['gainMuscle', 'getStronger', 'loseWeight'];
export const TRAINING_LEVELS = ['beginner', 'intermediate', 'advanced'];
export const TRAINING_EQUIPMENT = ['fullGym', 'dumbbells', 'bodyweight'];
export const MIN_DAYS_PER_WEEK = 2;
export const MAX_DAYS_PER_WEEK = 6;
export const SEXES = ['female', 'male', 'other'];
export const MIN_HEIGHT_CM = 100;
export const MAX_HEIGHT_CM = 250;
export const MAX_AGE_YEARS = 120;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `yyyy-MM-dd` in UTC. */
export function formatDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * A real calendar day (`yyyy-MM-dd`, no 2023-02-30), not in the future and at
 * most 120 years ago. "Today" is taken in the most advanced time zone
 * (UTC+14), so a client's local today is never rejected as the future.
 */
export function isValidBirthDate(value: unknown, now = new Date()): boolean {
  if (typeof value !== 'string') return false;
  const m = DAY_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== mo - 1 ||
    date.getUTCDate() !== d
  ) {
    return false;
  }
  const latest = formatDay(new Date(now.getTime() + 14 * 3600 * 1000));
  const earliest = new Date(now);
  earliest.setUTCFullYear(earliest.getUTCFullYear() - MAX_AGE_YEARS);
  return value <= latest && value >= formatDay(earliest);
}

function IsBirthDate(options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isBirthDate',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be a yyyy-MM-dd date, not in the future and at most ${MAX_AGE_YEARS} years ago`,
        ...options,
      },
      validator: { validate: (value: unknown) => isValidBirthDate(value) },
    });
}

/**
 * Full replace: every field is optional and an omitted field is stored as
 * null (`goals` as []), except sex/birthDate/heightCm, where an omitted key
 * keeps the stored value. `@IsOptional` also lets explicit nulls through.
 */
export class TrainingProfileDto {
  /** Ordered, primary goal first. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2)
  @ArrayUnique()
  @IsIn(TRAINING_GOALS, { each: true })
  goals?: string[] | null;

  @IsOptional()
  @IsIn(TRAINING_LEVELS)
  level?: string | null;

  @IsOptional()
  @IsIn(TRAINING_EQUIPMENT)
  equipment?: string | null;

  @IsOptional()
  @IsInt()
  @Min(MIN_DAYS_PER_WEEK)
  @Max(MAX_DAYS_PER_WEEK)
  daysPerWeek?: number | null;

  @IsOptional()
  @IsBoolean()
  useMetric?: boolean | null;

  /** Bundled catalog id of the starter program the user installed. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  starterProgramId?: string | null;

  @IsOptional()
  @IsDateString()
  onboardingCompletedAt?: string | null;

  // ─── "About you" step ───
  // Not full replace: an omitted key keeps the stored value, null clears it
  // (older app versions don't send these keys).

  @IsOptional()
  @IsIn(SEXES)
  sex?: string | null;

  /** Day only, `yyyy-MM-dd`. */
  @IsOptional()
  @IsBirthDate()
  birthDate?: string | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1, allowNaN: false, allowInfinity: false })
  @Min(MIN_HEIGHT_CM)
  @Max(MAX_HEIGHT_CM)
  heightCm?: number | null;
}

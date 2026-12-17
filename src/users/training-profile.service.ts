import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { formatDay, TrainingProfileDto } from './dto/training-profile.dto.js';

export const TRAINING_PROFILE_SELECT = {
  goals: true,
  level: true,
  equipment: true,
  daysPerWeek: true,
  useMetric: true,
  starterProgramId: true,
  onboardingCompletedAt: true,
  sex: true,
  birthDate: true,
  heightCm: true,
  updatedAt: true,
} as const;

type TrainingProfileRow = {
  birthDate: Date | null;
  [key: string]: unknown;
};

/** API shape: `birthDate` as a day (`yyyy-MM-dd`), not a timestamp. */
export function toApiTrainingProfile<T extends TrainingProfileRow>(
  row: T | null,
): (Omit<T, 'birthDate'> & { birthDate: string | null }) | null {
  if (!row) return null;
  return { ...row, birthDate: row.birthDate ? formatDay(row.birthDate) : null };
}

/** Whole years from a `yyyy-MM-dd` birth date to `now` (UTC). */
export function ageFromBirthDate(birthDate: string, now = new Date()): number {
  const [y, m, d] = birthDate.split('-').map(Number);
  let age = now.getUTCFullYear() - y;
  const month = now.getUTCMonth() + 1;
  if (month < m || (month === m && now.getUTCDate() < d)) age--;
  return age;
}

@Injectable()
export class TrainingProfileService {
  constructor(private readonly prisma: PrismaService) {}

  /** null when the user never sent one. */
  async get(userId: string) {
    const row = await this.prisma.trainingProfile.findUnique({
      where: { userId },
      select: TRAINING_PROFILE_SELECT,
    });
    return toApiTrainingProfile(row);
  }

  /** For AI connectors: the profile plus a computed `age` (null without birthDate). */
  async getForConnector(userId: string) {
    const profile = await this.get(userId);
    if (!profile) return null;
    return {
      ...profile,
      age: profile.birthDate ? ageFromBirthDate(profile.birthDate) : null,
    };
  }

  /**
   * Full replace — omitted fields are cleared — except the About-you fields
   * (sex, birthDate, heightCm): there an omitted key keeps the stored value
   * and only an explicit null clears it. Older app versions don't know these
   * keys, so their full-replace PUT must not wipe them.
   */
  async replace(userId: string, dto: TrainingProfileDto) {
    const data = {
      goals: dto.goals ?? [],
      level: dto.level ?? null,
      equipment: dto.equipment ?? null,
      daysPerWeek: dto.daysPerWeek ?? null,
      useMetric: dto.useMetric ?? null,
      starterProgramId: dto.starterProgramId ?? null,
      onboardingCompletedAt: dto.onboardingCompletedAt
        ? new Date(dto.onboardingCompletedAt)
        : null,
      ...(dto.sex !== undefined && { sex: dto.sex }),
      ...(dto.birthDate !== undefined && {
        birthDate: dto.birthDate
          ? new Date(`${dto.birthDate}T00:00:00Z`)
          : null,
      }),
      ...(dto.heightCm !== undefined && { heightCm: dto.heightCm }),
    };
    const row = await this.prisma.trainingProfile.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
      select: TRAINING_PROFILE_SELECT,
    });
    return toApiTrainingProfile(row);
  }
}

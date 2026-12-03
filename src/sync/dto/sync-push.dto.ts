import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsNumber,
  IsBoolean,
  IsDateString,
  IsUUID,
  IsIn,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import {
  ExerciseType,
  MuscleGroup,
  Equipment,
  SetType,
  MeasurementType,
} from '../../generated/prisma/client.js';
import { normalizeMuscleGroups } from '../helpers/normalize-muscle-group.js';

// ─── Size limits ────────────────────────────────────────────────────────────
// The iOS client sends ≤25 workouts or ≤100 flat records per push; these caps
// leave room for older/other clients while bounding one request's work.
// Over a cap → 400 "<path> must contain no more than N elements".

export const SYNC_PUSH_LIMITS = {
  workouts: 100,
  exercises: 500,
  templates: 50,
  folders: 200,
  measurements: 500,
  // Nested caps are generous on purpose: an over-cap workout fails its whole
  // batch, and released apps can't change what they send. The app uploads a
  // workout's heart rate un-thinned (Apple Watch can sample ~1/s, so 2 h is
  // ~7 000 samples); 100 000 ≈ 28 h at 1 Hz.
  exercisesPerWorkout: 200,
  setsPerExercise: 500,
  heartRateSamplesPerWorkout: 100_000,
} as const;

// ─── Heart Rate Sample DTO ──────────────────────────────────────────────────

export class HeartRateSampleDto {
  @IsDateString()
  timestamp: string;

  @IsNumber()
  bpm: number;
}

// ─── Exercise Set DTO ───────────────────────────────────────────────────────

export class ExerciseSetPushDto {
  @IsUUID()
  id: string;

  @IsNumber()
  setNumber: number;

  @IsOptional()
  @IsNumber()
  weight?: number;

  @IsOptional()
  @IsNumber()
  reps?: number;

  @IsOptional()
  @IsNumber()
  duration?: number;

  @IsOptional()
  @IsNumber()
  distance?: number;

  @IsBoolean()
  isCompleted: boolean;

  @IsIn(Object.values(SetType))
  type: string;

  @IsOptional()
  prRecords?: any;
}

// ─── Workout Exercise DTO ───────────────────────────────────────────────────

export class WorkoutExercisePushDto {
  @IsUUID()
  id: string;

  @IsUUID()
  exerciseId: string;

  @IsNumber()
  sortOrder: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsUUID()
  supersetId?: string;

  /** Rest between sets for this exercise in this workout; omitted = none. */
  @IsOptional()
  @IsInt()
  @Min(0)
  restTimerSeconds?: number;

  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.setsPerExercise)
  @ValidateNested({ each: true })
  @Type(() => ExerciseSetPushDto)
  sets: ExerciseSetPushDto[];
}

// ─── Workout Superset DTO ───────────────────────────────────────────────────

export class WorkoutSupersetPushDto {
  @IsUUID()
  id: string;

  @IsNumber()
  supersetColorIndex: number;

  @IsArray()
  @IsString({ each: true })
  exerciseIds: string[];
}

// ─── Workout Photo DTO ──────────────────────────────────────────────────────

export const MAX_PHOTOS_PER_WORKOUT = 10;

export class WorkoutPhotoPushDto {
  @IsUUID()
  id: string;

  @IsInt()
  sortOrder: number;

  @IsInt()
  @Min(1)
  width: number;

  @IsInt()
  @Min(1)
  height: number;

  @IsDateString()
  createdAt: string;
}

// ─── Workout DTO ────────────────────────────────────────────────────────────

export class WorkoutPushDto {
  @IsUUID()
  id: string;

  @IsString()
  name: string;

  @IsDateString()
  startedAt: string;

  @IsOptional()
  @IsDateString()
  completedAt?: string;

  @IsOptional()
  @IsUUID()
  templateId?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsNumber()
  activeCalories?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.heartRateSamplesPerWorkout)
  @ValidateNested({ each: true })
  @Type(() => HeartRateSampleDto)
  heartRateSamples?: HeartRateSampleDto[];

  @IsDateString()
  updatedAt: string;

  @IsOptional()
  @IsDateString()
  deletedAt?: string;

  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.exercisesPerWorkout)
  @ValidateNested({ each: true })
  @Type(() => WorkoutExercisePushDto)
  exercises: WorkoutExercisePushDto[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WorkoutSupersetPushDto)
  supersets: WorkoutSupersetPushDto[];

  // undefined = client predates photos (leave them untouched);
  // present (possibly []) = the full list
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PHOTOS_PER_WORKOUT)
  @ValidateNested({ each: true })
  @Type(() => WorkoutPhotoPushDto)
  photos?: WorkoutPhotoPushDto[];
}

// ─── Custom Exercise DTO ────────────────────────────────────────────────────

export class ExercisePushDto {
  @IsUUID()
  id: string;

  @IsString()
  name: string;

  @IsIn(Object.values(MuscleGroup))
  muscleGroup: string;

  @IsIn(Object.values(Equipment))
  equipment: string;

  @IsIn(Object.values(ExerciseType))
  exerciseType: string;

  @IsOptional()
  @IsBoolean()
  includesBodyweight?: boolean;

  @IsOptional()
  @IsNumber()
  restDuration?: number;

  @IsOptional()
  @IsString()
  thumbnailUrl?: string;

  @IsOptional()
  @IsString()
  videoUrl?: string;

  @IsOptional()
  @IsArray()
  @Transform(({ value }) =>
    Array.isArray(value) ? normalizeMuscleGroups(value) : value,
  )
  @IsIn(Object.values(MuscleGroup), { each: true })
  primaryMuscles?: string[];

  @IsOptional()
  @IsArray()
  @Transform(({ value }) =>
    Array.isArray(value) ? normalizeMuscleGroups(value) : value,
  )
  @IsIn(Object.values(MuscleGroup), { each: true })
  secondaryMuscles?: string[];

  @IsOptional()
  @IsBoolean()
  isCustom?: boolean;

  @IsDateString()
  updatedAt: string;

  @IsOptional()
  @IsDateString()
  deletedAt?: string;
}

// ─── Template DTOs ──────────────────────────────────────────────────────────

export class TemplateSetPushDto {
  @IsUUID()
  id: string;

  @IsNumber()
  setNumber: number;

  @IsOptional()
  @IsNumber()
  targetWeight?: number;

  @IsOptional()
  @IsNumber()
  targetReps?: number;

  @IsOptional()
  @IsNumber()
  targetDuration?: number;

  @IsOptional()
  @IsNumber()
  targetDistance?: number;

  // Absent for normal sets (and from clients that predate set types)
  @IsOptional()
  @IsIn(Object.values(SetType))
  type?: string;
}

export class TemplateExercisePushDto {
  @IsUUID()
  id: string;

  @IsUUID()
  exerciseId: string;

  @IsNumber()
  sortOrder: number;

  @IsOptional()
  @IsNumber()
  targetSets?: number;

  @IsOptional()
  @IsNumber()
  targetReps?: number;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsNumber()
  restTimerSeconds?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TemplateSetPushDto)
  sets: TemplateSetPushDto[];
}

export class TemplateSupersetPushDto {
  @IsUUID()
  id: string;

  @IsNumber()
  supersetColorIndex: number;

  @IsArray()
  @IsString({ each: true })
  exerciseIds: string[];

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TemplateExercisePushDto)
  exercises: TemplateExercisePushDto[];
}

export class TemplateItemPushDto {
  @IsUUID()
  id: string;

  @IsNumber()
  sortOrder: number;

  @IsOptional()
  @IsUUID()
  supersetId?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => TemplateExercisePushDto)
  exercise?: TemplateExercisePushDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => TemplateSupersetPushDto)
  superset?: TemplateSupersetPushDto | null;
}

export class TemplatePushDto {
  @IsUUID()
  id: string;

  // undefined = client doesn't know about folders; null = not in any folder
  @IsOptional()
  @IsUUID()
  folderId?: string | null;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsNumber()
  sortOrder: number;

  @IsDateString()
  createdAt: string;

  @IsDateString()
  updatedAt: string;

  // Server updatedAt the client last saw (from pull or acceptedVersions).
  // When present, enables optimistic concurrency instead of last-write-wins.
  @IsOptional()
  @IsDateString()
  baseUpdatedAt?: string;

  @IsOptional()
  @IsDateString()
  deletedAt?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TemplateItemPushDto)
  items: TemplateItemPushDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TemplateSupersetPushDto)
  supersets?: TemplateSupersetPushDto[];
}

// ─── Routine Folder DTO ─────────────────────────────────────────────────────

export class FolderPushDto {
  @IsUUID()
  id: string;

  @IsString()
  name: string;

  @IsNumber()
  sortOrder: number;

  @IsDateString()
  createdAt: string;

  @IsDateString()
  updatedAt: string;

  @IsOptional()
  @IsDateString()
  deletedAt?: string;
}

// ─── Body Measurement DTO ───────────────────────────────────────────────────

export class MeasurementPhotoPushDto {
  @IsUUID()
  id: string;

  @IsInt()
  @Min(1)
  width: number;

  @IsInt()
  @Min(1)
  height: number;
}

export class MeasurementPushDto {
  @IsUUID()
  id: string;

  @IsDateString()
  date: string;

  @IsIn(Object.values(MeasurementType))
  type: string;

  @IsNumber()
  value: number;

  @IsOptional()
  @IsString()
  photoUrl?: string;

  // undefined = client predates photos (keep photoId); null = clear it
  @IsOptional()
  @ValidateNested()
  @Type(() => MeasurementPhotoPushDto)
  photo?: MeasurementPhotoPushDto | null;

  @IsDateString()
  updatedAt: string;

  @IsOptional()
  @IsDateString()
  deletedAt?: string;
}

// ─── Top-level Push Request ─────────────────────────────────────────────────

export class SyncPushRequestDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.workouts)
  @ValidateNested({ each: true })
  @Type(() => WorkoutPushDto)
  workouts?: WorkoutPushDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.exercises)
  @ValidateNested({ each: true })
  @Type(() => ExercisePushDto)
  exercises?: ExercisePushDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.templates)
  @ValidateNested({ each: true })
  @Type(() => TemplatePushDto)
  templates?: TemplatePushDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.folders)
  @ValidateNested({ each: true })
  @Type(() => FolderPushDto)
  folders?: FolderPushDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SYNC_PUSH_LIMITS.measurements)
  @ValidateNested({ each: true })
  @Type(() => MeasurementPushDto)
  measurements?: MeasurementPushDto[];
}

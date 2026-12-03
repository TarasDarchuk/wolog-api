import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SyncPushRequestDto, SYNC_PUSH_LIMITS } from './sync-push.dto';
import { NOW } from '../../__mocks__/prisma.mock';

// Same options as the global pipe in main.ts
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
});

let counter = 0;
const uuid = () =>
  `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

function set(i = 1) {
  return {
    id: uuid(),
    setNumber: i,
    weight: 100,
    reps: 5,
    isCompleted: true,
    type: 'normal',
  };
}

function exercise(sets = 3) {
  return {
    id: uuid(),
    exerciseId: uuid(),
    sortOrder: 0,
    sets: Array.from({ length: sets }, (_, i) => set(i + 1)),
  };
}

function workout(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    name: 'Push Day',
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
    exercises: [exercise()],
    supersets: [],
    ...overrides,
  };
}

function hr(n: number) {
  return Array.from({ length: n }, () => ({ timestamp: NOW, bpm: 120 }));
}

async function validatePush(body: Record<string, unknown>) {
  return pipe.transform(body, {
    type: 'body',
    metatype: SyncPushRequestDto,
  }) as Promise<SyncPushRequestDto>;
}

async function messagesFor(body: Record<string, unknown>): Promise<string[]> {
  try {
    await validatePush(body);
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    const res = (e as BadRequestException).getResponse() as {
      message: string[];
    };
    return res.message;
  }
  throw new Error('expected validation to fail');
}

describe('SyncPushRequestDto size limits', () => {
  it('accepts 100 workouts in one request', async () => {
    const workouts = Array.from({ length: 100 }, () => workout());
    const dto = await validatePush({ workouts });
    expect(dto.workouts).toHaveLength(100);
  });

  it('rejects 101 workouts with a 400', async () => {
    const workouts = Array.from({ length: 101 }, () => workout());
    expect(await messagesFor({ workouts })).toEqual([
      'workouts must contain no more than 100 elements',
    ]);
  });

  it.each([
    ['exercises', SYNC_PUSH_LIMITS.exercises],
    ['templates', SYNC_PUSH_LIMITS.templates],
    ['folders', SYNC_PUSH_LIMITS.folders],
    ['measurements', SYNC_PUSH_LIMITS.measurements],
  ])('caps %s at %i', async (key, max) => {
    // Checked on the raw validator: the pipe reports only the elements'
    // own errors when they are invalid too (still a 400).
    const errorsFor = async (n: number) => {
      const dto = plainToInstance(SyncPushRequestDto, {
        [key]: Array.from({ length: n }, () => ({})),
      });
      const errors = await validate(dto);
      return errors.find((e) => e.property === key)?.constraints ?? {};
    };
    expect(await errorsFor(max)).not.toHaveProperty('arrayMaxSize');
    expect(await errorsFor(max + 1)).toEqual(
      expect.objectContaining({
        arrayMaxSize: `${key} must contain no more than ${max} elements`,
      }),
    );
  });

  it('caps exercises per workout at 200', async () => {
    const ok = workout({
      exercises: Array.from({ length: 200 }, () => exercise(1)),
    });
    await expect(validatePush({ workouts: [ok] })).resolves.toBeDefined();

    const tooMany = workout({
      exercises: Array.from({ length: 201 }, () => exercise(1)),
    });
    expect(await messagesFor({ workouts: [tooMany] })).toEqual([
      'workouts.0.exercises must contain no more than 200 elements',
    ]);
  });

  it('caps sets per exercise at 500', async () => {
    await expect(
      validatePush({ workouts: [workout({ exercises: [exercise(500)] })] }),
    ).resolves.toBeDefined();
    expect(
      await messagesFor({
        workouts: [workout({ exercises: [exercise(501)] })],
      }),
    ).toEqual([
      'workouts.0.exercises.0.sets must contain no more than 500 elements',
    ]);
  });

  it('caps heart rate samples per workout at 100000', async () => {
    await expect(
      validatePush({ workouts: [workout({ heartRateSamples: hr(100000) })] }),
    ).resolves.toBeDefined();
    expect(
      await messagesFor({
        workouts: [workout({ heartRateSamples: hr(100001) })],
      }),
    ).toEqual([
      'workouts.0.heartRateSamples must contain no more than 100000 elements',
    ]);
  });
});

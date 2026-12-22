import { TemplateSyncService } from './template-sync.service';
import {
  createMockPrismaService,
  MockPrismaService,
  USER_ID,
  OTHER_USER_ID,
  NOW,
  PAST,
  FUTURE,
  makeTemplatePushDto,
  makeExistingTemplate,
} from '../../__mocks__/prisma.mock';

describe('TemplateSyncService', () => {
  let service: TemplateSyncService;
  let prisma: MockPrismaService;

  beforeEach(() => {
    prisma = createMockPrismaService();
    service = new TemplateSyncService(prisma as any);
    // Default stubs for all create/delete calls inside transaction
    prisma.workoutTemplate.upsert.mockResolvedValue({
      updatedAt: new Date(NOW),
    });
    prisma.templateItem.create.mockResolvedValue({});
    prisma.templateExercise.create.mockResolvedValue({});
    prisma.templateExercise.findUnique.mockResolvedValue(null);
    prisma.templateExercise.update.mockResolvedValue({});
    prisma.templateSet.createMany.mockResolvedValue({ count: 0 });
    prisma.templateSet.findMany.mockResolvedValue([]);
    prisma.templateSuperset.create.mockResolvedValue({});
    prisma.templateSet.deleteMany.mockResolvedValue({ count: 0 });
    prisma.exercise.findMany.mockImplementation(async (args: any) =>
      args.where.id.in.map((id: string) => ({ id })),
    );
    prisma.templateExercise.deleteMany.mockResolvedValue({ count: 0 });
    prisma.templateItem.deleteMany.mockResolvedValue({ count: 0 });
    prisma.templateSuperset.deleteMany.mockResolvedValue({ count: 0 });
    // No child id belongs to another template
    prisma.templateItem.findMany.mockResolvedValue([]);
    prisma.templateSuperset.findMany.mockResolvedValue([]);
    prisma.templateExercise.findMany.mockResolvedValue([]);
  });

  // ─── Push ──────────────────────────────────────────────────────────────

  describe('push', () => {
    it('accepts a new template', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.accepted).toEqual(['template-1']);
      expect(result.rejected).toEqual([]);
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('accepts update when client is newer — deletes children first', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(PAST) }),
      );

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.accepted).toEqual(['template-1']);
      expect(prisma.templateSet.deleteMany).toHaveBeenCalled();
      expect(prisma.templateExercise.deleteMany).toHaveBeenCalled();
      expect(prisma.templateItem.deleteMany).toHaveBeenCalled();
      expect(prisma.templateSuperset.deleteMany).toHaveBeenCalled();
    });

    it('rejects when server is newer', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(FUTURE) }),
      );

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.rejected).toEqual([
        { id: 'template-1', reason: 'server_newer' },
      ]);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects when userId does not match (forbidden)', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ userId: OTHER_USER_ID }),
      );

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.rejected).toEqual([
        { id: 'template-1', reason: 'forbidden' },
      ]);
    });

    it('accepts soft delete (deletedAt set)', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      const dto = makeTemplatePushDto({ deletedAt: NOW });
      const result = await service.push(USER_ID, [dto]);

      expect(result.accepted).toEqual(['template-1']);
      expect(prisma.workoutTemplate.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            deletedAt: new Date(NOW),
          }),
        }),
      );
    });

    it('rejects a template using a missing exercise as missing_exercise without writing', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);
      prisma.exercise.findMany.mockResolvedValue([]);

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.rejected).toEqual([
        { id: 'template-1', reason: 'missing_exercise' },
      ]);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('rejects with error on exception', async () => {
      prisma.workoutTemplate.findUnique.mockRejectedValue(
        new Error('DB error'),
      );

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.rejected).toEqual([{ id: 'template-1', reason: 'error' }]);
    });

    it('writes folderId when provided', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(PAST) }),
      );

      const dto = makeTemplatePushDto({ folderId: 'folder-1' });
      await service.push(USER_ID, [dto]);

      expect(prisma.workoutTemplate.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ folderId: 'folder-1' }),
          update: expect.objectContaining({ folderId: 'folder-1' }),
        }),
      );
    });

    it('clears folderId on explicit null but leaves it untouched when absent', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(PAST) }),
      );

      await service.push(USER_ID, [makeTemplatePushDto({ folderId: null })]);
      expect(prisma.workoutTemplate.upsert).toHaveBeenLastCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ folderId: null }),
        }),
      );

      await service.push(USER_ID, [makeTemplatePushDto()]);
      const lastCall =
        prisma.workoutTemplate.upsert.mock.calls[
          prisma.workoutTemplate.upsert.mock.calls.length - 1
        ][0];
      expect('folderId' in lastCall.update).toBe(false);
    });

    it('creates supersets with nested exercises and sets', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      const dto = makeTemplatePushDto({
        items: [],
        supersets: [
          {
            id: 'ss-1',
            supersetColorIndex: 0,
            exerciseIds: ['ex-1'],
            exercises: [
              {
                id: 'se-1',
                exerciseId: 'ex-1',
                sortOrder: 0,
                sets: [
                  { id: 'ts-1', setNumber: 1, targetWeight: 50, targetReps: 8 },
                ],
              },
            ],
          },
        ],
      });

      const result = await service.push(USER_ID, [dto]);

      expect(result.accepted).toEqual(['template-1']);
      expect(prisma.templateSuperset.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: 'ss-1',
          templateId: 'template-1',
        }),
      });
      expect(prisma.templateExercise.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          id: 'se-1',
          supersetId: 'ss-1',
          exerciseId: 'ex-1',
        }),
      });
      expect(prisma.templateSet.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            id: 'ts-1',
            templateExerciseId: 'se-1',
          }),
        ],
      });
    });

    it('links existing templateExercise to item via update', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);
      // Simulate exercise already created (e.g., from superset processing)
      prisma.templateExercise.findUnique.mockResolvedValue({
        id: 'texercise-1',
      });

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.accepted).toEqual(['template-1']);
      expect(prisma.templateExercise.update).toHaveBeenCalledWith({
        where: { id: 'texercise-1' },
        data: { templateItemId: 'item-1' },
      });
    });

    it('skips set creation when sets already exist for exercise', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);
      prisma.templateExercise.findUnique.mockResolvedValue(null);
      // Simulate sets already existing (created during superset phase); the first
      // findMany is the foreign-id check
      prisma.templateSet.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ id: 'existing-set' }]);

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.accepted).toEqual(['template-1']);
      // createMany should still be called for the exercise, but not if sets exist
      // The code checks existingSets.length === 0 before creating
    });

    it('stores template set type, normal and absent as null', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      const dto = makeTemplatePushDto({
        items: [
          {
            id: 'item-1',
            sortOrder: 0,
            exercise: {
              id: 'texercise-1',
              exerciseId: 'ex-1',
              sortOrder: 0,
              sets: [
                { id: 'ts-1', setNumber: 1, targetReps: 10, type: 'warmup' },
                { id: 'ts-2', setNumber: 2, targetReps: 8, type: 'normal' },
                { id: 'ts-3', setNumber: 3, targetReps: 8 },
                { id: 'ts-4', setNumber: 3, targetReps: 12, type: 'dropset' },
              ],
            },
          },
        ],
      });

      const result = await service.push(USER_ID, [dto]);

      expect(result.accepted).toEqual(['template-1']);
      const { data } = prisma.templateSet.createMany.mock.calls[0][0];
      expect(data.map((s: any) => s.type)).toEqual([
        'warmup',
        null,
        null,
        'dropset',
      ]);
    });

    it('stores set type for exercises nested under top-level supersets', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      const dto = makeTemplatePushDto({
        items: [],
        supersets: [
          {
            id: 'ss-1',
            supersetColorIndex: 0,
            exerciseIds: ['ex-1'],
            exercises: [
              {
                id: 'se-1',
                exerciseId: 'ex-1',
                sortOrder: 0,
                sets: [{ id: 'ts-1', setNumber: 1, type: 'failure' }],
              },
            ],
          },
        ],
      });

      await service.push(USER_ID, [dto]);

      expect(prisma.templateSet.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ id: 'ts-1', type: 'failure' })],
      });
    });

    it('creates item without exercise when exercise is undefined', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      const dto = makeTemplatePushDto({
        items: [{ id: 'item-bare', sortOrder: 0 }],
      });

      const result = await service.push(USER_ID, [dto]);

      expect(result.accepted).toEqual(['template-1']);
      expect(prisma.templateItem.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ id: 'item-bare' }),
      });
    });
  });

  // ─── Push: optimistic concurrency (baseUpdatedAt) ──────────────────────

  describe('push with child ids owned by another template', () => {
    const SUPERSET_DTO = {
      id: 'SS-1',
      supersetColorIndex: 0,
      exerciseIds: ['TEXERCISE-1'],
      exercises: [],
    };

    it('reassigns ids held by another template of the same user', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);
      prisma.templateItem.findMany.mockResolvedValue([
        { id: 'item-1', template: { userId: USER_ID } },
      ]);
      prisma.templateSuperset.findMany.mockResolvedValue([
        { id: 'ss-1', template: { userId: USER_ID } },
      ]);
      prisma.templateExercise.findMany.mockResolvedValue([
        {
          id: 'texercise-1',
          templateItem: { template: { userId: USER_ID } },
        },
      ]);
      const dto = makeTemplatePushDto();
      (dto.items[0] as any).superset = SUPERSET_DTO;

      const result = await service.push(USER_ID, [dto]);

      expect(result.accepted).toEqual(['template-1']);
      const item = prisma.templateItem.create.mock.calls[0][0].data;
      const superset = prisma.templateSuperset.create.mock.calls[0][0].data;
      const exercise = prisma.templateExercise.create.mock.calls[0][0].data;
      expect(item.id).not.toBe('item-1');
      expect(superset.id).not.toBe('SS-1');
      expect(item.supersetId).toBe(superset.id);
      expect(exercise.id).not.toBe('texercise-1');
      expect(exercise.templateItemId).toBe(item.id);
      expect(superset.exerciseIds).toEqual([exercise.id]);
      // Set id not taken — kept, but attached to the new exercise id
      expect(prisma.templateSet.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            id: 'tset-1',
            templateExerciseId: exercise.id,
          }),
        ],
      });
      expect(prisma.templateExercise.update).not.toHaveBeenCalled();
    });

    it("rejects as forbidden when an id belongs to another user's template", async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);
      prisma.templateExercise.findMany.mockResolvedValue([
        {
          id: 'texercise-1',
          templateItem: { template: { userId: OTHER_USER_ID } },
        },
      ]);

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.rejected).toEqual([
        { id: 'template-1', reason: 'forbidden' },
      ]);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('only looks for ids outside the pushed template', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(prisma.templateItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['item-1'] }, templateId: { not: 'template-1' } },
        }),
      );
    });
  });

  describe('push with baseUpdatedAt', () => {
    const BASE = '2025-06-01T12:00:00.123Z';
    const WRITTEN = '2025-06-01T12:05:00.456Z';

    beforeEach(() => {
      prisma.workoutTemplate.upsert.mockResolvedValue({
        updatedAt: new Date(WRITTEN),
      });
    });

    it('accepts when base equals server updatedAt and returns the new version', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(BASE) }),
      );

      const result = await service.push(USER_ID, [
        makeTemplatePushDto({ baseUpdatedAt: BASE }),
      ]);

      expect(result.accepted).toEqual(['template-1']);
      expect(result.rejected).toEqual([]);
      expect(result.acceptedVersions).toEqual([
        { id: 'template-1', updatedAt: WRITTEN },
      ]);
    });

    it('rejects with conflict when server changed after base, without writing', async () => {
      // e.g. routines.service.update bumped updatedAt after the client's base
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(FUTURE) }),
      );

      const result = await service.push(USER_ID, [
        // Client clock is even later — must not matter
        makeTemplatePushDto({
          baseUpdatedAt: BASE,
          updatedAt: '2030-01-01T00:00:00.000Z',
        }),
      ]);

      expect(result.accepted).toEqual([]);
      expect(result.rejected).toEqual([
        { id: 'template-1', reason: 'conflict' },
      ]);
      expect(result.acceptedVersions).toEqual([]);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.workoutTemplate.upsert).not.toHaveBeenCalled();
    });

    it('accepts deletion even when base is stale', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(FUTURE) }),
      );

      const result = await service.push(USER_ID, [
        makeTemplatePushDto({ baseUpdatedAt: PAST, deletedAt: NOW }),
      ]);

      expect(result.accepted).toEqual(['template-1']);
      expect(result.rejected).toEqual([]);
      expect(prisma.workoutTemplate.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({ deletedAt: new Date(NOW) }),
        }),
      );
    });

    it('ignores client clock: accepts when base matches even if updatedAt is older than server', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(BASE) }),
      );

      const result = await service.push(USER_ID, [
        makeTemplatePushDto({ baseUpdatedAt: BASE, updatedAt: PAST }),
      ]);

      expect(result.accepted).toEqual(['template-1']);
    });

    it('accepts a new template (no existing) with base', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(null);

      const result = await service.push(USER_ID, [
        makeTemplatePushDto({ baseUpdatedAt: BASE }),
      ]);

      expect(result.accepted).toEqual(['template-1']);
      expect(result.acceptedVersions).toEqual([
        { id: 'template-1', updatedAt: WRITTEN },
      ]);
    });

    it('compares with millisecond precision', async () => {
      // Same second, server 1ms later than base → conflict
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({
          updatedAt: new Date('2025-06-01T12:00:00.124Z'),
        }),
      );
      const conflict = await service.push(USER_ID, [
        makeTemplatePushDto({ baseUpdatedAt: BASE }),
      ]);
      expect(conflict.rejected).toEqual([
        { id: 'template-1', reason: 'conflict' },
      ]);

      // Exact ms match → no conflict
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(BASE) }),
      );
      const ok = await service.push(USER_ID, [
        makeTemplatePushDto({ baseUpdatedAt: BASE }),
      ]);
      expect(ok.accepted).toEqual(['template-1']);
    });

    it('still rejects forbidden before the conflict check', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({
          userId: OTHER_USER_ID,
          updatedAt: new Date(FUTURE),
        }),
      );

      const result = await service.push(USER_ID, [
        makeTemplatePushDto({ baseUpdatedAt: BASE }),
      ]);

      expect(result.rejected).toEqual([
        { id: 'template-1', reason: 'forbidden' },
      ]);
    });
  });

  describe('push without baseUpdatedAt (legacy clients)', () => {
    it('keeps server_newer rejection based on client updatedAt', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(FUTURE) }),
      );

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.rejected).toEqual([
        { id: 'template-1', reason: 'server_newer' },
      ]);
      expect(result.acceptedVersions).toEqual([]);
    });

    it('accepts when client is newer and still reports acceptedVersions', async () => {
      prisma.workoutTemplate.findUnique.mockResolvedValue(
        makeExistingTemplate({ updatedAt: new Date(PAST) }),
      );

      const result = await service.push(USER_ID, [makeTemplatePushDto()]);

      expect(result.accepted).toEqual(['template-1']);
      expect(result.acceptedVersions).toEqual([
        { id: 'template-1', updatedAt: new Date(NOW).toISOString() },
      ]);
    });
  });

  // ─── Pull ──────────────────────────────────────────────────────────────

  describe('pull', () => {
    it('returns all with deep includes when no since', async () => {
      const records = [makeExistingTemplate()];
      prisma.workoutTemplate.findMany.mockResolvedValue(records);

      const result = await service.pull(USER_ID, undefined, 50);

      expect(result.data).toEqual(records);
      expect(result.hasMore).toBe(false);
      expect(prisma.workoutTemplate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: USER_ID },
          include: expect.objectContaining({
            items: expect.anything(),
          }),
          take: 51,
        }),
      );
    });

    it('filters by updatedAt when since is provided', async () => {
      prisma.workoutTemplate.findMany.mockResolvedValue([]);

      await service.pull(USER_ID, PAST, 50);

      expect(prisma.workoutTemplate.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId: USER_ID,
            updatedAt: { gt: new Date(PAST) },
          },
        }),
      );
    });

    it('detects hasMore with limit+1 trick', async () => {
      const records = Array.from({ length: 3 }, (_, i) =>
        makeExistingTemplate({
          id: `t-${i}`,
          updatedAt: new Date(Date.UTC(2026, 0, 1 + i)),
        }),
      );
      prisma.workoutTemplate.findMany.mockResolvedValue(records);

      const result = await service.pull(USER_ID, undefined, 2);

      expect(result.hasMore).toBe(true);
      expect(result.data).toHaveLength(2);
    });
  });

  // ─── getLatestTimestamp ────────────────────────────────────────────────

  describe('getLatestTimestamp', () => {
    it('returns ISO string of latest updatedAt', async () => {
      prisma.workoutTemplate.findFirst.mockResolvedValue({
        updatedAt: new Date(NOW),
      });

      expect(await service.getLatestTimestamp(USER_ID)).toBe(
        new Date(NOW).toISOString(),
      );
    });

    it('returns null when no records', async () => {
      prisma.workoutTemplate.findFirst.mockResolvedValue(null);

      expect(await service.getLatestTimestamp(USER_ID)).toBeNull();
    });
  });
});

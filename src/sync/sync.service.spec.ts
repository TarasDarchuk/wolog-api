import { SyncService } from './sync.service';
import {
  createMockPrismaService,
  createMockStorageService,
  USER_ID,
  NOW,
  PAST,
} from '../__mocks__/prisma.mock';

function createMockEntitySyncService() {
  return {
    push: jest.fn().mockResolvedValue({ accepted: [], rejected: [] }),
    pull: jest
      .fn()
      .mockResolvedValue({ data: [], cursor: null, hasMore: false }),
    getLatestTimestamp: jest.fn().mockResolvedValue(null),
  };
}

describe('SyncService', () => {
  let service: SyncService;
  let prisma: ReturnType<typeof createMockPrismaService>;
  let workoutSync: ReturnType<typeof createMockEntitySyncService>;
  let exerciseSync: ReturnType<typeof createMockEntitySyncService>;
  let templateSync: ReturnType<typeof createMockEntitySyncService>;
  let folderSync: ReturnType<typeof createMockEntitySyncService>;
  let measurementSync: ReturnType<typeof createMockEntitySyncService>;
  let storage: ReturnType<typeof createMockStorageService>;

  beforeEach(() => {
    prisma = createMockPrismaService();
    workoutSync = createMockEntitySyncService();
    exerciseSync = createMockEntitySyncService();
    templateSync = createMockEntitySyncService();
    folderSync = createMockEntitySyncService();
    measurementSync = createMockEntitySyncService();
    storage = createMockStorageService();

    service = new SyncService(
      prisma as any,
      workoutSync as any,
      exerciseSync as any,
      templateSync as any,
      folderSync as any,
      measurementSync as any,
      storage as any,
    );
  });

  // ─── Push ──────────────────────────────────────────────────────────────

  describe('push', () => {
    it('processes exercises first, then others', async () => {
      const callOrder: string[] = [];
      exerciseSync.push.mockImplementation(async () => {
        callOrder.push('exercises');
        return { accepted: ['e1'], rejected: [] };
      });
      workoutSync.push.mockImplementation(async () => {
        callOrder.push('workouts');
        return { accepted: ['w1'], rejected: [] };
      });

      const result = await service.push(USER_ID, {
        exercises: [{ id: 'e1' } as any],
        workouts: [{ id: 'w1' } as any],
      });

      expect(callOrder).toEqual(['exercises', 'workouts']);
      expect(result.exercises.accepted).toEqual(['e1']);
      expect(result.workouts.accepted).toEqual(['w1']);
    });

    it('skips entity types not present in dto', async () => {
      const result = await service.push(USER_ID, {});

      expect(workoutSync.push).not.toHaveBeenCalled();
      expect(exerciseSync.push).not.toHaveBeenCalled();
      expect(templateSync.push).not.toHaveBeenCalled();
      expect(folderSync.push).not.toHaveBeenCalled();
      expect(measurementSync.push).not.toHaveBeenCalled();
      expect(result.workouts).toEqual({ accepted: [], rejected: [] });
    });

    it('returns results from all entity types', async () => {
      workoutSync.push.mockResolvedValue({
        accepted: ['w1'],
        rejected: [{ id: 'w2', reason: 'server_newer' }],
      });

      const result = await service.push(USER_ID, {
        workouts: [{ id: 'w1' } as any, { id: 'w2' } as any],
      });

      expect(result.workouts.accepted).toEqual(['w1']);
      expect(result.workouts.rejected).toEqual([
        { id: 'w2', reason: 'server_newer' },
      ]);
    });
  });

  // ─── Pull ──────────────────────────────────────────────────────────────

  describe('pull', () => {
    it('calls all services in parallel with default limit', async () => {
      await service.pull(USER_ID, {});

      expect(workoutSync.pull).toHaveBeenCalledWith(USER_ID, undefined, 50);
      expect(exerciseSync.pull).toHaveBeenCalledWith(USER_ID, undefined, 50);
      expect(templateSync.pull).toHaveBeenCalledWith(USER_ID, undefined, 50);
      expect(folderSync.pull).toHaveBeenCalledWith(USER_ID, undefined, 50);
      expect(measurementSync.pull).toHaveBeenCalledWith(USER_ID, undefined, 50);
    });

    it('passes since cursors and custom limit', async () => {
      await service.pull(USER_ID, {
        since: { workouts: PAST, exercises: NOW },
        limit: 10,
      });

      expect(workoutSync.pull).toHaveBeenCalledWith(USER_ID, PAST, 10);
      expect(exerciseSync.pull).toHaveBeenCalledWith(USER_ID, NOW, 10);
      expect(templateSync.pull).toHaveBeenCalledWith(USER_ID, undefined, 10);
    });

    it('assembles response with data, cursors, and hasMore', async () => {
      workoutSync.pull.mockResolvedValue({
        data: [{ id: 'w1' }],
        cursor: NOW,
        hasMore: true,
      });

      const result = await service.pull(USER_ID, {});

      expect(result.workouts).toEqual([{ id: 'w1' }]);
      expect(result.cursors.workouts).toBe(NOW);
      expect(result.hasMore.workouts).toBe(true);
    });
  });

  // ─── Purge ─────────────────────────────────────────────────────────────

  describe('purge', () => {
    beforeEach(() => {
      prisma.photo.findMany.mockResolvedValue([]);
      prisma.photo.deleteMany.mockResolvedValue({ count: 0 });
      prisma.bodyMeasurement.findMany.mockResolvedValue([]);
      prisma.workout.deleteMany.mockResolvedValue({ count: 0 });
      prisma.exercise.deleteMany.mockResolvedValue({ count: 0 });
      prisma.workoutTemplate.deleteMany.mockResolvedValue({ count: 0 });
      prisma.routineFolder.deleteMany.mockResolvedValue({ count: 0 });
      prisma.bodyMeasurement.deleteMany.mockResolvedValue({ count: 0 });
    });

    it('deletes storage objects of photos of purged workouts', async () => {
      prisma.photo.findMany.mockResolvedValueOnce([
        { id: 'photo-1' },
        { id: 'photo-2' },
      ]);

      await service.purge(USER_ID);

      expect(prisma.photo.findMany).toHaveBeenNthCalledWith(1, {
        where: {
          workout: expect.objectContaining({
            userId: USER_ID,
            deletedAt: { lt: expect.any(Date) },
          }),
        },
        select: { id: true },
      });
      // Canonical key plus the legacy uppercase-id key older iOS uploads used.
      expect(storage.deleteQuietly).toHaveBeenCalledWith([
        `photos/${USER_ID}/photo-1.jpg`,
        `photos/${USER_ID}/PHOTO-1.jpg`,
        `photos/${USER_ID}/photo-2.jpg`,
        `photos/${USER_ID}/PHOTO-2.jpg`,
      ]);
    });

    it('removes measurement photos no remaining measurement references', async () => {
      prisma.bodyMeasurement.findMany.mockResolvedValue([
        { photoId: 'kept-photo' },
      ]);
      prisma.photo.findMany
        .mockResolvedValueOnce([]) // photos of purged workouts
        .mockResolvedValueOnce([{ id: 'orphan-photo' }]);

      await service.purge(USER_ID);

      // Orphans are searched after the measurements are purged
      expect(
        prisma.bodyMeasurement.deleteMany.mock.invocationCallOrder[0],
      ).toBeLessThan(
        prisma.bodyMeasurement.findMany.mock.invocationCallOrder[0],
      );
      expect(prisma.photo.findMany).toHaveBeenNthCalledWith(2, {
        where: {
          userId: USER_ID,
          workoutId: null,
          id: { notIn: ['kept-photo'] },
        },
        select: { id: true },
      });
      expect(prisma.photo.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['orphan-photo'] } },
      });
      expect(storage.deleteQuietly).toHaveBeenCalledWith([
        `photos/${USER_ID}/orphan-photo.jpg`,
        `photos/${USER_ID}/ORPHAN-PHOTO.jpg`,
      ]);
    });

    it('keeps deleted exercises that workouts or routines still use', async () => {
      await service.purge(USER_ID);

      expect(prisma.exercise.deleteMany).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          deletedAt: { lt: expect.any(Date) },
          workoutExercises: { none: {} },
          templateExercises: { none: {} },
        },
      });
      // Purged workouts and routines first, so their references do not keep it.
      const exerciseOrder =
        prisma.exercise.deleteMany.mock.invocationCallOrder[0];
      expect(
        prisma.workout.deleteMany.mock.invocationCallOrder[0],
      ).toBeLessThan(exerciseOrder);
      expect(
        prisma.workoutTemplate.deleteMany.mock.invocationCallOrder[0],
      ).toBeLessThan(exerciseOrder);
    });

    it('does not touch storage when no photos are purged', async () => {
      await service.purge(USER_ID);

      expect(prisma.photo.deleteMany).not.toHaveBeenCalled();
      expect(storage.deleteQuietly).not.toHaveBeenCalled();
    });

    it('hard-deletes soft-deleted records older than 30 days', async () => {
      prisma.photo.findMany.mockResolvedValue([]);
      prisma.workout.deleteMany.mockResolvedValue({ count: 3 });
      prisma.exercise.deleteMany.mockResolvedValue({ count: 1 });
      prisma.workoutTemplate.deleteMany.mockResolvedValue({ count: 0 });
      prisma.routineFolder.deleteMany.mockResolvedValue({ count: 1 });
      prisma.bodyMeasurement.deleteMany.mockResolvedValue({ count: 2 });

      const result = await service.purge(USER_ID);

      expect(result).toEqual({
        purged: {
          workouts: 3,
          exercises: 1,
          templates: 0,
          folders: 1,
          measurements: 2,
        },
      });
      expect(prisma.$transaction).toHaveBeenCalled();
      expect(prisma.workout.deleteMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          userId: USER_ID,
          deletedAt: { lt: expect.any(Date) },
        }),
      });
    });
  });

  // ─── Status ────────────────────────────────────────────────────────────

  describe('getStatus', () => {
    it('returns timestamps from all services', async () => {
      workoutSync.getLatestTimestamp.mockResolvedValue(NOW);
      exerciseSync.getLatestTimestamp.mockResolvedValue(PAST);
      templateSync.getLatestTimestamp.mockResolvedValue(null);
      folderSync.getLatestTimestamp.mockResolvedValue(null);
      measurementSync.getLatestTimestamp.mockResolvedValue(null);

      const result = await service.getStatus(USER_ID);

      expect(result).toEqual({
        workouts: NOW,
        exercises: PAST,
        templates: null,
        folders: null,
        measurements: null,
      });
    });
  });
});

import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { findMissingExerciseIds } from '../helpers/missing-exercises.js';
import {
  TemplateExercisePushDto,
  TemplatePushDto,
  TemplateSupersetPushDto,
} from '../dto/sync-push.dto.js';
import { TemplatePushResult } from '../interfaces/push-result.interface.js';
import { toStoredTemplateSetType } from '../../common/utils/set-type.js';
import { pullPage } from '../helpers/pull-page.js';

@Injectable()
export class TemplateSyncService {
  private readonly logger = new Logger(TemplateSyncService.name);

  constructor(private readonly prisma: PrismaService) {}

  async push(
    userId: string,
    templates: TemplatePushDto[],
  ): Promise<TemplatePushResult> {
    const result: TemplatePushResult = {
      accepted: [],
      rejected: [],
      acceptedVersions: [],
    };

    for (let template of templates) {
      try {
        const existing = await this.prisma.workoutTemplate.findUnique({
          where: { id: template.id },
        });

        const clientUpdatedAt = new Date(template.updatedAt);

        if (existing && existing.userId !== userId) {
          result.rejected.push({ id: template.id, reason: 'forbidden' });
          continue;
        }

        if (template.baseUpdatedAt) {
          // Optimistic concurrency: reject if the server copy changed after the
          // version the client based its edit on. Deletions always win.
          if (
            !template.deletedAt &&
            existing &&
            existing.updatedAt.getTime() > Date.parse(template.baseUpdatedAt)
          ) {
            result.rejected.push({ id: template.id, reason: 'conflict' });
            continue;
          }
        } else if (existing && existing.updatedAt > clientUpdatedAt) {
          // Legacy clients: last-write-wins against the client clock
          result.rejected.push({ id: template.id, reason: 'server_newer' });
          continue;
        }

        const missing = await findMissingExerciseIds(this.prisma, [
          ...[
            ...(template.supersets ?? []),
            ...template.items.flatMap((i) => (i.superset ? [i.superset] : [])),
          ].flatMap((ss) => (ss.exercises ?? []).map((e) => e.exerciseId)),
          ...template.items.flatMap((i) =>
            i.exercise ? [i.exercise.exerciseId] : [],
          ),
        ]);
        if (missing.size) {
          this.logger.warn(
            `Template ${template.id} references missing exercises ${[...missing].join(', ')}`,
          );
          result.rejected.push({ id: template.id, reason: 'missing_exercise' });
          continue;
        }

        const remapped = await this.remapForeignChildIds(userId, template);
        if (!remapped) {
          result.rejected.push({ id: template.id, reason: 'forbidden' });
          continue;
        }
        template = remapped;

        const savedUpdatedAt = await this.prisma.$transaction(async (tx) => {
          if (existing) {
            await tx.templateSet.deleteMany({
              where: {
                templateExercise: {
                  templateItem: { templateId: template.id },
                },
              },
            });
            await tx.templateExercise.deleteMany({
              where: { templateItem: { templateId: template.id } },
            });
            await tx.templateItem.deleteMany({
              where: { templateId: template.id },
            });
            await tx.templateSuperset.deleteMany({
              where: { templateId: template.id },
            });
          }

          // folderId absent = old client that doesn't know about folders (leave
          // the server value untouched); explicit null = removed from folder.
          const folderIdPatch =
            template.folderId === undefined
              ? {}
              : { folderId: template.folderId };

          // Nothing below touches workoutTemplate, so this is the final version
          const saved = await tx.workoutTemplate.upsert({
            where: { id: template.id },
            create: {
              id: template.id,
              userId,
              folderId: template.folderId ?? null,
              name: template.name,
              notes: template.notes || '',
              sortOrder: template.sortOrder,
              createdAt: new Date(template.createdAt),
              deletedAt: template.deletedAt
                ? new Date(template.deletedAt)
                : null,
            },
            update: {
              ...folderIdPatch,
              name: template.name,
              notes: template.notes || '',
              sortOrder: template.sortOrder,
              deletedAt: template.deletedAt
                ? new Date(template.deletedAt)
                : null,
            },
          });

          // Collect all supersets: from top-level array and from item-level superset fields
          const supersetMap = new Map<
            string,
            { id: string; supersetColorIndex: number; exerciseIds: string[] }
          >();

          if (template.supersets?.length) {
            for (const ss of template.supersets) {
              supersetMap.set(ss.id, {
                id: ss.id,
                supersetColorIndex: ss.supersetColorIndex,
                exerciseIds: ss.exerciseIds,
              });
            }
          }

          for (const item of template.items) {
            if (item.superset) {
              supersetMap.set(item.superset.id, {
                id: item.superset.id,
                supersetColorIndex: item.superset.supersetColorIndex,
                exerciseIds: item.superset.exerciseIds,
              });
            }
          }

          // Create all supersets
          for (const ss of supersetMap.values()) {
            await tx.templateSuperset.create({
              data: {
                id: ss.id,
                templateId: template.id,
                supersetColorIndex: ss.supersetColorIndex,
                exerciseIds: ss.exerciseIds,
              },
            });
          }

          // Create exercises nested under top-level supersets
          if (template.supersets?.length) {
            for (const ss of template.supersets) {
              for (const se of ss.exercises || []) {
                await tx.templateExercise.create({
                  data: {
                    id: se.id,
                    templateItemId: se.id,
                    supersetId: ss.id,
                    exerciseId: se.exerciseId,
                    sortOrder: se.sortOrder,
                    targetSets: se.targetSets ?? 3,
                    targetReps: se.targetReps ?? 10,
                    notes: se.notes || null,
                    restTimerSeconds: se.restTimerSeconds ?? null,
                  },
                });

                if (se.sets?.length) {
                  await tx.templateSet.createMany({
                    data: se.sets.map((s) => ({
                      id: s.id,
                      templateExerciseId: se.id,
                      setNumber: s.setNumber,
                      targetWeight: s.targetWeight ?? null,
                      targetReps: s.targetReps ?? null,
                      targetDuration: s.targetDuration ?? null,
                      targetDistance: s.targetDistance ?? null,
                      type: toStoredTemplateSetType(s.type),
                    })),
                  });
                }
              }
            }
          }

          for (const item of template.items) {
            const itemSupersetId = item.superset?.id || item.supersetId || null;

            await tx.templateItem.create({
              data: {
                id: item.id,
                templateId: template.id,
                sortOrder: item.sortOrder,
                supersetId: itemSupersetId,
              },
            });

            if (item.exercise) {
              const ex = item.exercise;
              const existingExercise = await tx.templateExercise.findUnique({
                where: { id: ex.id },
              });

              if (!existingExercise) {
                await tx.templateExercise.create({
                  data: {
                    id: ex.id,
                    templateItemId: item.id,
                    exerciseId: ex.exerciseId,
                    sortOrder: ex.sortOrder,
                    targetSets: ex.targetSets ?? 3,
                    targetReps: ex.targetReps ?? 10,
                    notes: ex.notes || null,
                    restTimerSeconds: ex.restTimerSeconds ?? null,
                  },
                });
              } else {
                await tx.templateExercise.update({
                  where: { id: ex.id },
                  data: { templateItemId: item.id },
                });
              }

              if (ex.sets?.length) {
                const existingSets = await tx.templateSet.findMany({
                  where: { templateExerciseId: ex.id },
                });
                if (existingSets.length === 0) {
                  await tx.templateSet.createMany({
                    data: ex.sets.map((s) => ({
                      id: s.id,
                      templateExerciseId: ex.id,
                      setNumber: s.setNumber,
                      targetWeight: s.targetWeight ?? null,
                      targetReps: s.targetReps ?? null,
                      targetDuration: s.targetDuration ?? null,
                      targetDistance: s.targetDistance ?? null,
                      type: toStoredTemplateSetType(s.type),
                    })),
                  });
                }
              }
            }
          }

          return saved.updatedAt;
        });

        result.accepted.push(template.id);
        result.acceptedVersions!.push({
          id: template.id,
          updatedAt: savedUpdatedAt.toISOString(),
        });
      } catch (error) {
        this.logger.error(`Failed to push template ${template.id}`, error);
        result.rejected.push({ id: template.id, reason: 'error' });
      }
    }

    return result;
  }

  /**
   * Children are replaced by id, so an id that already belongs to another template
   * fails the create (P2002) on every push, forever — or, for a template exercise,
   * gets silently moved over. A device that re-keyed a routine but kept its children
   * hits this. Ids held by another template of the same user get fresh ones (the
   * pull hands them back to the client); ids of another user's template → null.
   */
  private async remapForeignChildIds(
    userId: string,
    template: TemplatePushDto,
  ): Promise<TemplatePushDto | null> {
    const supersets = [
      ...(template.supersets ?? []),
      ...template.items.flatMap((i) => (i.superset ? [i.superset] : [])),
    ];
    const exercises = [
      ...supersets.flatMap((ss) => ss.exercises ?? []),
      ...template.items.flatMap((i) => (i.exercise ? [i.exercise] : [])),
    ];
    const itemIds = template.items.map((i) => i.id);
    const supersetIds = supersets.map((ss) => ss.id);
    const exerciseIds = exercises.map((e) => e.id);
    const setIds = exercises.flatMap((e) => (e.sets ?? []).map((s) => s.id));

    const notThis = { not: template.id };
    const [items, sss, exs, sets] = await Promise.all([
      this.prisma.templateItem.findMany({
        where: { id: { in: itemIds }, templateId: notThis },
        select: { id: true, template: { select: { userId: true } } },
      }),
      this.prisma.templateSuperset.findMany({
        where: { id: { in: supersetIds }, templateId: notThis },
        select: { id: true, template: { select: { userId: true } } },
      }),
      this.prisma.templateExercise.findMany({
        where: {
          id: { in: exerciseIds },
          templateItem: { templateId: notThis },
        },
        select: {
          id: true,
          templateItem: { select: { template: { select: { userId: true } } } },
        },
      }),
      this.prisma.templateSet.findMany({
        where: {
          id: { in: setIds },
          templateExercise: { templateItem: { templateId: notThis } },
        },
        select: {
          id: true,
          templateExercise: {
            select: {
              templateItem: {
                select: { template: { select: { userId: true } } },
              },
            },
          },
        },
      }),
    ]);

    const owners = [
      ...items.map((r) => ({ id: r.id, userId: r.template?.userId })),
      ...sss.map((r) => ({ id: r.id, userId: r.template?.userId })),
      ...exs.map((r) => ({
        id: r.id,
        userId: r.templateItem?.template?.userId,
      })),
      ...sets.map((r) => ({
        id: r.id,
        userId: r.templateExercise?.templateItem?.template?.userId,
      })),
    ];
    if (owners.length === 0) return template;
    if (owners.some((o) => o.userId !== userId)) {
      this.logger.warn(
        `Template ${template.id} reuses child ids of another user's template`,
      );
      return null;
    }

    // Postgres returns ids lowercased; clients send them uppercase
    const fresh = new Map(
      owners.map((o) => [o.id.toLowerCase(), randomUUID()]),
    );
    const map = (id: string) => fresh.get(id.toLowerCase()) ?? id;
    this.logger.warn(
      `Template ${template.id}: ${fresh.size} child ids belong to another template of the same user — reassigned`,
    );

    const copyExercise = (e: TemplateExercisePushDto) => ({
      ...e,
      id: map(e.id),
      sets: (e.sets ?? []).map((s) => ({ ...s, id: map(s.id) })),
    });
    const copySuperset = (ss: TemplateSupersetPushDto) => ({
      ...ss,
      id: map(ss.id),
      exerciseIds: ss.exerciseIds.map(map),
      exercises: (ss.exercises ?? []).map(copyExercise),
    });
    return {
      ...template,
      supersets: template.supersets?.map(copySuperset),
      items: template.items.map((i) => ({
        ...i,
        id: map(i.id),
        supersetId: i.supersetId ? map(i.supersetId) : i.supersetId,
        exercise: i.exercise ? copyExercise(i.exercise) : i.exercise,
        superset: i.superset ? copySuperset(i.superset) : i.superset,
      })),
    };
  }

  async pull(userId: string, since: string | undefined, limit: number) {
    const where: Prisma.WorkoutTemplateWhereInput = {
      userId,
    };

    const { rows: templates, hasMore } = await pullPage(
      (updatedAt, take) =>
        this.prisma.workoutTemplate.findMany({
          where: { ...where, ...(updatedAt ? { updatedAt } : {}) },
          include: {
            items: {
              include: {
                exercise: {
                  include: { sets: true },
                },
                superset: {
                  include: { exercises: { include: { sets: true } } },
                },
              },
              orderBy: { sortOrder: 'asc' },
            },
            supersets: true,
          },
          orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
          take,
        }),
      since,
      limit,
    );
    const data = templates;
    const cursor =
      data.length > 0
        ? data[data.length - 1].updatedAt.toISOString()
        : since || null;

    return { data, cursor, hasMore };
  }

  async getLatestTimestamp(userId: string): Promise<string | null> {
    const latest = await this.prisma.workoutTemplate.findFirst({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    });
    return latest?.updatedAt.toISOString() || null;
  }
}

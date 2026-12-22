import { PrismaService } from '../../prisma/prisma.service.js';

/**
 * Exercise ids (lowercased) of `ids` that have no Exercise row. A workout or
 * routine pointing at one fails its insert on the foreign key, so the push
 * rejects it as `missing_exercise` instead: the app then pushes the exercise
 * again (it keeps deleted custom exercises its history uses) and retries.
 */
export async function findMissingExerciseIds(
  prisma: PrismaService,
  ids: string[],
): Promise<Set<string>> {
  const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (!wanted.length) return new Set();
  const found = await prisma.exercise.findMany({
    where: { id: { in: wanted } },
    select: { id: true },
  });
  const present = new Set(found.map((e) => e.id.toLowerCase()));
  return new Set(wanted.filter((id) => !present.has(id)));
}

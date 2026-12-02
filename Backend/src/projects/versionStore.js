import { ProjectStatus } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { notifyVersionCreated } from "./versionHooks.js";

/**
 * Saves a complete file set as the project's next version and marks the
 * project READY (unless a job is still generating and this is not its result). Versions are numbered per project; when two writers race
 * for the same number, the unique constraint rejects one and it retries.
 *
 * With `generationJobId`, a job that already produced a version (e.g. it
 * crashed after saving and was retried) gets that version back instead.
 */
export async function createProjectVersion({
  projectId,
  parentId = null,
  source,
  prompt = null,
  generationJobId = null,
  createdById = null,
  meta = {},
  files,
  // Whether this version is the result of the project's running generation
  // (and so ends GENERATING). A comparison run picked by hand is not.
  endsGeneration = Boolean(generationJobId),
}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const version = await prisma.$transaction(async (tx) => {
        if (generationJobId) {
          const existing = await tx.projectVersion.findUnique({ where: { generationJobId } });
          if (existing) return existing;
        }

        const latest = await tx.projectVersion.findFirst({
          where: { projectId },
          orderBy: { number: "desc" },
          select: { id: true, number: true },
        });

        const version = await tx.projectVersion.create({
          data: {
            projectId,
            number: (latest?.number ?? 0) + 1,
            parentId: parentId ?? latest?.id ?? null,
            source,
            prompt,
            generationJobId,
            createdById,
            meta,
            files: {
              create: Object.entries(files).map(([path, content]) => ({ path, content })),
            },
          },
        });

        // Only a job's own result ends GENERATING; a hand save that lands while
        // a job has just started must not mark the project READY early.
        await tx.project.updateMany({
          where: endsGeneration ? { id: projectId } : { id: projectId, status: { not: ProjectStatus.GENERATING } },
          data: { status: ProjectStatus.READY },
        });
        return version;
      });
      notifyVersionCreated({ projectId, versionId: version.id, source });
      return version;
    } catch (error) {
      if (error?.code === "P2002" && attempt < 3) continue;
      throw error;
    }
  }
}

/** Returns a version's files as a { path: content } map, or null if it is not in the project. */
export async function loadVersionFiles(projectId, versionId) {
  const version = await prisma.projectVersion.findFirst({
    where: { id: versionId, projectId },
    include: { files: true },
  });
  if (!version) return null;
  return Object.fromEntries(version.files.map((file) => [file.path, file.content]));
}

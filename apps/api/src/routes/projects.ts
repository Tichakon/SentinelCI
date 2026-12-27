import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  credentials,
  extractProjectNameFromUrl,
  normalizeRepoUrl,
  projectGroups,
  projectMembers,
  projects,
  repoUrlMatchKey,
  createExternalIdentity,
  isSameRepository,
  scans,
  templates,
  type Database,
} from '@scanner/db';
import { authenticate, canAccessOwnedResource, isAdmin } from './auth.js';
import { validateGitUrl } from '../services/git-sync.js';
import { findProjectByRepoUrl } from '../services/project-resolver.js';
import {
  denyRole,
  getProjectAccess,
  insertOwnedProject,
  keepBindingsUsableBy,
  visibleScans,
} from '../services/project-access.js';
import { selectLatestCompletedScanPerProject } from '../services/dashboard-summary.js';
import { ALLOWED_GROUP_COLORS } from './project-groups.js';
import { parseIgnorePaths } from '../services/ignore-paths.js';

const idParamSchema = z.object({
  id: z.string().uuid(),
});

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  repoUrl: z.string().min(1),
  defaultBranch: z.string().trim().min(1).max(120).default('main'),
  defaultTemplateId: z.string().uuid().optional().nullable(),
  defaultCredentialId: z.string().uuid().optional().nullable(),
  groupId: z.string().uuid().optional().nullable(),
  ignorePaths: z.array(z.string().max(1000)).max(200).optional().nullable(),
});

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  repoUrl: z.string().min(1).optional(),
  defaultBranch: z.string().trim().min(1).max(120).optional(),
  defaultTemplateId: z.string().uuid().optional().nullable(),
  defaultCredentialId: z.string().uuid().optional().nullable(),
  groupId: z.string().uuid().optional().nullable(),
  ignorePaths: z.array(z.string().max(1000)).max(200).optional().nullable(),
});

const bulkImportSchema = z.object({
  repos: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        repoUrl: z.string().min(1),
        defaultBranch: z.string().trim().min(1).max(120).optional().default('main'),
        namespace: z.string().trim().max(120).optional(),
      }),
    )
    .min(1)
    .max(100),
  credentialId: z.string().uuid().optional().nullable(),
  defaultTemplateId: z.string().uuid().optional().nullable(),
  groupMode: z.enum(['none', 'existing', 'new', 'auto_namespace']).default('none'),
  groupId: z.string().uuid().optional().nullable(),
  newGroupName: z.string().trim().min(1).max(80).optional(),
  newGroupColor: z.enum(ALLOWED_GROUP_COLORS).optional().default('cyan'),
});

export async function registerProjectRoutes(
  app: FastifyInstance,
  db: Database,
): Promise<void> {
  app.get(
    '/api/projects',
    { preHandler: authenticate },
    async (request, reply) => {
      const query = request.query as { groupId?: string };

      const admin = isAdmin(request.user);
      const [projectRows, userScans, allTemplates, allCredentials, userGroups] =
        await Promise.all([
          db
            .select({
              project: projects,
              role: projectMembers.role,
              groupId: projectMembers.groupId,
            })
            .from(projects)
            .leftJoin(
              projectMembers,
              and(
                eq(projectMembers.projectId, projects.id),
                eq(projectMembers.userId, request.user.id),
              ),
            )
            .where(admin ? undefined : eq(projectMembers.userId, request.user.id))
            .orderBy(desc(projects.updatedAt)),
          db
            .select({
              id: scans.id,
              projectId: scans.projectId,
              branch: scans.branch,
              status: scans.status,
              summaryCountsJson: scans.summaryCountsJson,
              createdAt: scans.createdAt,
            })
            .from(scans)
            .where(visibleScans(db, request.user))
            .orderBy(desc(scans.createdAt)),
          db.select({ id: templates.id, name: templates.name }).from(templates),
          admin
            ? db
                .select({
                  id: credentials.id,
                  name: credentials.name,
                  createdBy: credentials.createdBy,
                })
                .from(credentials)
            : db
                .select({
                  id: credentials.id,
                  name: credentials.name,
                  createdBy: credentials.createdBy,
                })
                .from(credentials)
                .where(eq(credentials.createdBy, request.user.id)),
          db
            .select({
              id: projectGroups.id,
              name: projectGroups.name,
              color: projectGroups.color,
            })
            .from(projectGroups)
            .where(eq(projectGroups.createdBy, request.user.id)),
        ]);

      // The group is the viewer's own; an admin sees every project with owner rights
      const userProjects = projectRows.map(({ project, role, groupId }) => ({
        ...project,
        groupId: groupId ?? null,
        role: admin ? ('owner' as const) : role,
        isMember: role !== null,
      }));

      const accessibleCredentials = allCredentials.filter((c) =>
        canAccessOwnedResource(c.createdBy, request.user),
      );
      const templateNameById = new Map(allTemplates.map((t) => [t.id, t.name]));
      const credentialNameById = new Map(
        accessibleCredentials.map((c) => [c.id, c.name]),
      );
      const groupById = new Map(userGroups.map((g) => [g.id, g]));

      const scansByProject = new Map<string, typeof userScans>();
      for (const s of userScans) {
        if (!s.projectId) continue;
        const list = scansByProject.get(s.projectId) ?? [];
        list.push(s);
        scansByProject.set(s.projectId, list);
      }

      const latestCompletedByProject = selectLatestCompletedScanPerProject(userScans);

      let filteredProjects = userProjects;
      if (query.groupId === 'ungrouped') {
        filteredProjects = userProjects.filter((p) => !p.groupId);
      } else if (query.groupId) {
        filteredProjects = userProjects.filter((p) => p.groupId === query.groupId);
      }

      const enriched = filteredProjects.map((project) => {
        const projectScans = scansByProject.get(project.id) ?? [];
        const latestScan = projectScans[0] ?? null;
        const grp = project.groupId ? (groupById.get(project.groupId) ?? null) : null;
        return {
          ...project,
          groupName: grp?.name ?? null,
          groupColor: grp?.color ?? null,
          defaultTemplateName: project.defaultTemplateId
            ? (templateNameById.get(project.defaultTemplateId) ?? null)
            : null,
          defaultCredentialName: project.defaultCredentialId
            ? (credentialNameById.get(project.defaultCredentialId) ?? null)
            : null,
          scanCount: projectScans.length,
          latestScan,
          latestCompletedScan: latestCompletedByProject.get(project.id) ?? null,
        };
      });

      return reply.send({ projects: enriched });
    },
  );

  app.get(
    '/api/projects/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid project ID' });
      }

      const [row] = await db
        .select()
        .from(projects)
        .where(eq(projects.id, params.data.id))
        .limit(1);
      const access = row ? await getProjectAccess(db, row.id, request.user) : null;
      if (!row || !access) {
        return reply.code(404).send({ error: 'Project not found' });
      }
      const project = { ...row, ...access };

      const [projectScans, defaultTemplate, defaultCredential, groupRow] = await Promise.all([
        db
          .select()
          .from(scans)
          .where(eq(scans.projectId, project.id))
          .orderBy(desc(scans.createdAt))
          .limit(100),
        project.defaultTemplateId
          ? db
              .select({ id: templates.id, name: templates.name })
              .from(templates)
              .where(eq(templates.id, project.defaultTemplateId))
              .limit(1)
          : Promise.resolve([]),
        project.defaultCredentialId
          ? db
              .select({
                id: credentials.id,
                name: credentials.name,
                createdBy: credentials.createdBy,
              })
              .from(credentials)
              .where(eq(credentials.id, project.defaultCredentialId))
              .limit(1)
          : Promise.resolve([]),
        project.groupId
          ? db
              .select({
                id: projectGroups.id,
                name: projectGroups.name,
                color: projectGroups.color,
              })
              .from(projectGroups)
              .where(eq(projectGroups.id, project.groupId))
              .limit(1)
          : Promise.resolve([]),
      ]);

      const visibleCredential =
        defaultCredential[0] &&
        canAccessOwnedResource(defaultCredential[0].createdBy, request.user)
          ? defaultCredential[0]
          : null;

      return reply.send({
        project: {
          ...project,
          groupName: groupRow[0]?.name ?? null,
          groupColor: groupRow[0]?.color ?? null,
          defaultTemplateName: defaultTemplate[0]?.name ?? null,
          defaultCredentialName: visibleCredential?.name ?? null,
          scanCount: projectScans.length,
          latestScan: projectScans[0] ?? null,
        },
        scans: projectScans,
      });
    },
  );

  app.post(
    '/api/projects',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = createProjectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      let normalizedUrl: string;
      try {
        const safeUrl = validateGitUrl(parsed.data.repoUrl);
        normalizedUrl = normalizeRepoUrl(safeUrl);
      } catch (err) {
        return reply.code(400).send({
          error: err instanceof Error ? err.message : 'Invalid Git URL',
        });
      }

      const existing = await findProjectByRepoUrl(db, request.user.id, normalizedUrl);
      if (existing) {
        return reply.code(409).send({
          error: 'A project with this repository URL already exists',
        });
      }

      let ignorePaths: string[] | null = null;
      if (parsed.data.ignorePaths) {
        const ignoreResult = parseIgnorePaths(parsed.data.ignorePaths);
        if (!ignoreResult.ok) {
          return reply.code(400).send({ error: ignoreResult.error });
        }
        ignorePaths = ignoreResult.paths;
      }

      if (parsed.data.defaultTemplateId) {
        const [tmpl] = await db
          .select({ id: templates.id })
          .from(templates)
          .where(eq(templates.id, parsed.data.defaultTemplateId))
          .limit(1);
        if (!tmpl) {
          return reply.code(400).send({ error: 'Selected template not found' });
        }
      }

      if (parsed.data.defaultCredentialId) {
        const [cred] = await db
          .select({ id: credentials.id, createdBy: credentials.createdBy })
          .from(credentials)
          .where(eq(credentials.id, parsed.data.defaultCredentialId))
          .limit(1);
        if (!cred || !canAccessOwnedResource(cred.createdBy, request.user)) {
          return reply.code(404).send({ error: 'Selected credential not found' });
        }
      }

      if (parsed.data.groupId) {
        const [grp] = await db
          .select({ id: projectGroups.id })
          .from(projectGroups)
          .where(
            and(
              eq(projectGroups.id, parsed.data.groupId),
              eq(projectGroups.createdBy, request.user.id),
            ),
          )
          .limit(1);
        if (!grp) {
          return reply.code(400).send({ error: 'Selected project group not found' });
        }
      }

      const name = parsed.data.name || extractProjectNameFromUrl(normalizedUrl);

      const created = await insertOwnedProject(
        db,
        request.user.id,
        {
          name,
          repoUrl: normalizedUrl,
          defaultBranch: parsed.data.defaultBranch,
          defaultTemplateId: parsed.data.defaultTemplateId ?? null,
          defaultCredentialId: parsed.data.defaultCredentialId ?? null,
          ignorePaths,
        },
        parsed.data.groupId ?? null,
      );
      if (!created) {
        return reply.code(409).send({
          error: 'A project with this repository URL already exists',
        });
      }

      // Link any existing unlinked scans for this user with the same repository
      const unlinkedScans = await db
        .select({ id: scans.id, repoUrl: scans.repoUrl })
        .from(scans)
        .where(and(eq(scans.createdBy, request.user.id), isNull(scans.projectId)));

      const targetKey = repoUrlMatchKey(normalizedUrl);
      for (const s of unlinkedScans) {
        try {
          if (repoUrlMatchKey(s.repoUrl) === targetKey) {
            await db.update(scans).set({ projectId: created.id }).where(eq(scans.id, s.id));
          }
        } catch {
          // ignore malformed historical URLs
        }
      }

      return reply.code(201).send({ project: created });
    },
  );

  app.patch(
    '/api/projects/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid project ID' });
      }

      const parsed = updateProjectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const [existing] = await db
        .select()
        .from(projects)
        .where(eq(projects.id, params.data.id))
        .limit(1);
      const access = existing ? await getProjectAccess(db, existing.id, request.user) : null;
      // The group is personal, so every member may set it; the rest belongs to the project
      const { groupId: nextGroupId, ...projectChanges } = parsed.data;
      const changesProject = Object.values(projectChanges).some((value) => value !== undefined);
      const denied = denyRole(
        access?.role,
        changesProject ? 'editor' : 'viewer',
        'Project not found',
      );
      if (denied) {
        return reply.code(denied.code).send(denied.body);
      }
      if (!existing || !access) {
        return reply.code(404).send({ error: 'Project not found' });
      }

      // undefined = leave unchanged; null or [] = clear
      let nextIgnorePaths: string[] | null | undefined;
      if (parsed.data.ignorePaths === null) {
        nextIgnorePaths = null;
      } else if (parsed.data.ignorePaths) {
        const ignoreResult = parseIgnorePaths(parsed.data.ignorePaths);
        if (!ignoreResult.ok) {
          return reply.code(400).send({ error: ignoreResult.error });
        }
        nextIgnorePaths = ignoreResult.paths;
      }

      let nextRepoUrl = existing.repoUrl;
      if (parsed.data.repoUrl !== undefined) {
        try {
          const safeUrl = validateGitUrl(parsed.data.repoUrl);
          nextRepoUrl = normalizeRepoUrl(safeUrl);
        } catch (err) {
          return reply.code(400).send({
            error: err instanceof Error ? err.message : 'Invalid Git URL',
          });
        }

        // Scans send Git credentials and secrets to this address, so only owners may change it
        const urlDenied =
          nextRepoUrl !== existing.repoUrl ? denyRole(access.role, 'owner', 'Project not found') : null;
        if (urlDenied) {
          return reply.code(urlDenied.code).send(urlDenied.body);
        }

        const dup =
          nextRepoUrl !== existing.repoUrl
            ? ((await findProjectByRepoUrl(db, request.user.id, nextRepoUrl, existing.id)) ??
              // The unique index is per creator, who may be someone other than the caller
              (existing.createdBy && existing.createdBy !== request.user.id
                ? await findProjectByRepoUrl(db, existing.createdBy, nextRepoUrl, existing.id)
                : null))
            : null;
        if (dup) {
          return reply.code(409).send({
            error: 'Another project with this repository URL already exists',
          });
        }
      }

      if (parsed.data.defaultTemplateId) {
        const [tmpl] = await db
          .select({ id: templates.id })
          .from(templates)
          .where(eq(templates.id, parsed.data.defaultTemplateId))
          .limit(1);
        if (!tmpl) {
          return reply.code(400).send({ error: 'Selected template not found' });
        }
      }

      const repoChanged = nextRepoUrl !== existing.repoUrl;
      let nextCredentialId =
        parsed.data.defaultCredentialId !== undefined
          ? parsed.data.defaultCredentialId
          : existing.defaultCredentialId;
      // Another member's credential may stay the default, but not be chosen or sent to a new address
      if (nextCredentialId && (repoChanged || nextCredentialId !== existing.defaultCredentialId)) {
        const [cred] = await db
          .select({ id: credentials.id, createdBy: credentials.createdBy })
          .from(credentials)
          .where(eq(credentials.id, nextCredentialId))
          .limit(1);
        if (!cred || !canAccessOwnedResource(cred.createdBy, request.user)) {
          if (nextCredentialId !== existing.defaultCredentialId) {
            return reply.code(404).send({ error: 'Selected credential not found' });
          }
          nextCredentialId = null;
        }
      }

      if (nextGroupId && !access.isMember) {
        return reply.code(400).send({ error: 'Only project members can put it in a group' });
      }
      if (nextGroupId) {
        const [grp] = await db
          .select({ id: projectGroups.id })
          .from(projectGroups)
          .where(
            and(
              eq(projectGroups.id, nextGroupId),
              eq(projectGroups.createdBy, request.user.id),
            ),
          )
          .limit(1);
        if (!grp) {
          return reply.code(400).send({ error: 'Selected project group not found' });
        }
      }

      const updated = await db.transaction(async (tx) => {
        if (nextGroupId !== undefined) {
          await tx
            .update(projectMembers)
            .set({ groupId: nextGroupId })
            .where(
              and(
                eq(projectMembers.projectId, existing.id),
                eq(projectMembers.userId, request.user.id),
              ),
            );
        }
        if (!changesProject) {
          return existing;
        }
        if (repoChanged) {
          await keepBindingsUsableBy(tx, existing.id, request.user.id);
        }
        const [row] = await tx
          .update(projects)
          .set({
            name: parsed.data.name ?? existing.name,
            repoUrl: nextRepoUrl,
            defaultBranch: parsed.data.defaultBranch ?? existing.defaultBranch,
            defaultTemplateId:
              parsed.data.defaultTemplateId !== undefined
                ? parsed.data.defaultTemplateId
                : existing.defaultTemplateId,
            defaultCredentialId: nextCredentialId,
            ignorePaths: nextIgnorePaths !== undefined ? nextIgnorePaths : existing.ignorePaths,
            // Results of another repository must not close the findings of this one
            ...(isSameRepository(nextRepoUrl, existing.repoUrl)
              ? {}
              : createExternalIdentity(parsed.data.name ?? existing.name, nextRepoUrl)),
            updatedAt: new Date(),
          })
          .where(eq(projects.id, existing.id))
          .returning();
        return row;
      });

      return reply.send({
        project: {
          ...updated,
          ...access,
          groupId: nextGroupId !== undefined && access.isMember ? nextGroupId : access.groupId,
        },
      });
    },
  );

  app.post(
    '/api/projects/bulk-import',
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = bulkImportSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .code(400)
          .send({ error: 'Invalid input', details: parsed.error.flatten() });
      }

      const data = parsed.data;

      if (data.defaultTemplateId) {
        const [tmpl] = await db
          .select({ id: templates.id })
          .from(templates)
          .where(eq(templates.id, data.defaultTemplateId))
          .limit(1);
        if (!tmpl) {
          return reply.code(400).send({ error: 'Selected template not found' });
        }
      }

      if (data.credentialId) {
        const [cred] = await db
          .select({ id: credentials.id, createdBy: credentials.createdBy })
          .from(credentials)
          .where(eq(credentials.id, data.credentialId))
          .limit(1);
        if (!cred || !canAccessOwnedResource(cred.createdBy, request.user)) {
          return reply.code(404).send({ error: 'Selected credential not found' });
        }
      }

      // Resolve target group(s)
      let fixedGroupId: string | null = null;
      const createdGroups: Array<typeof projectGroups.$inferSelect> = [];
      const groupIdByName = new Map<string, string>();

      if (data.groupMode === 'existing') {
        if (!data.groupId) {
          return reply.code(400).send({ error: 'กรุณาเลือก Project Group ปลายทาง' });
        }
        const [grp] = await db
          .select({ id: projectGroups.id })
          .from(projectGroups)
          .where(
            and(
              eq(projectGroups.id, data.groupId),
              eq(projectGroups.createdBy, request.user.id),
            ),
          )
          .limit(1);
        if (!grp) {
          return reply.code(400).send({ error: 'ไม่พบ Project Group ที่เลือก' });
        }
        fixedGroupId = grp.id;
      } else if (data.groupMode === 'new') {
        if (!data.newGroupName) {
          return reply.code(400).send({ error: 'กรุณาระบุชื่อ Project Group ใหม่' });
        }
        const [existingGrp] = await db
          .select()
          .from(projectGroups)
          .where(
            and(
              eq(projectGroups.createdBy, request.user.id),
              eq(projectGroups.name, data.newGroupName),
            ),
          )
          .limit(1);
        if (existingGrp) {
          fixedGroupId = existingGrp.id;
        } else {
          const [createdGrp] = await db
            .insert(projectGroups)
            .values({
              name: data.newGroupName,
              color: data.newGroupColor,
              createdBy: request.user.id,
            })
            .returning();
          fixedGroupId = createdGrp.id;
          createdGroups.push(createdGrp);
        }
      } else if (data.groupMode === 'auto_namespace') {
        const existingGroups = await db
          .select({ id: projectGroups.id, name: projectGroups.name })
          .from(projectGroups)
          .where(eq(projectGroups.createdBy, request.user.id));
        for (const g of existingGroups) {
          groupIdByName.set(g.name.toLowerCase(), g.id);
        }
      }

      const createdProjects: Array<typeof projects.$inferSelect> = [];
      const skipped: Array<{ repoUrl: string; reason: string }> = [];

      for (const item of data.repos) {
        let normalizedUrl: string;
        try {
          const safeUrl = validateGitUrl(item.repoUrl);
          normalizedUrl = normalizeRepoUrl(safeUrl);
        } catch (err) {
          skipped.push({
            repoUrl: item.repoUrl,
            reason: err instanceof Error ? err.message : 'Invalid Git URL',
          });
          continue;
        }

        const existing = await findProjectByRepoUrl(db, request.user.id, normalizedUrl);
        if (existing) {
          skipped.push({ repoUrl: normalizedUrl, reason: 'already_exists' });
          continue;
        }

        let targetGroupId = fixedGroupId;
        if (data.groupMode === 'auto_namespace' && item.namespace) {
          const nsName = item.namespace.trim().slice(0, 80);
          if (nsName) {
            const key = nsName.toLowerCase();
            let nsGroupId = groupIdByName.get(key) ?? null;
            if (!nsGroupId) {
              const [createdGrp] = await db
                .insert(projectGroups)
                .values({
                  name: nsName,
                  color: data.newGroupColor,
                  createdBy: request.user.id,
                })
                .returning();
              nsGroupId = createdGrp.id;
              groupIdByName.set(key, nsGroupId);
              createdGroups.push(createdGrp);
            }
            targetGroupId = nsGroupId;
          }
        }

        const name = item.name || extractProjectNameFromUrl(normalizedUrl);
        const created = await insertOwnedProject(
          db,
          request.user.id,
          {
            name,
            repoUrl: normalizedUrl,
            defaultBranch: item.defaultBranch || 'main',
            defaultTemplateId: data.defaultTemplateId ?? null,
            defaultCredentialId: data.credentialId ?? null,
          },
          targetGroupId,
        );
        if (!created) {
          skipped.push({ repoUrl: normalizedUrl, reason: 'already_exists' });
          continue;
        }

        createdProjects.push(created);
      }

      return reply.code(201).send({
        created: createdProjects,
        skipped,
        createdGroups,
      });
    },
  );

  app.delete(
    '/api/projects/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid project ID' });
      }

      const [existing] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, params.data.id))
        .limit(1);
      const access = existing ? await getProjectAccess(db, existing.id, request.user) : null;
      const denied = denyRole(access?.role, 'owner', 'Project not found');
      if (denied || !existing) {
        return reply
          .code(denied?.code ?? 404)
          .send(denied?.body ?? { error: 'Project not found' });
      }

      await db.delete(projects).where(eq(projects.id, existing.id));
      return reply.code(204).send();
    },
  );
}

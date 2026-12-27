import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  credentials,
  decryptSecret,
  projects,
  scans,
  systemPolicies,
  type Database,
} from '@scanner/db';
import { getScanRole } from '../services/project-access.js';
import { authenticate } from './auth.js';
import {
  extractEngagementId,
  fetchDefectDojoEngagementData,
  renderEngagementReportCsv,
  renderEngagementReportHtml,
  renderEngagementReportPdf,
} from '../services/engagement-report.js';

const idParamSchema = z.object({
  id: z.string().uuid(),
});

const querySchema = z.object({
  format: z.enum(['html', 'pdf', 'csv']).default('html'),
  activeOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v !== 'false'),
});

function sanitizeFilenameSegment(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_');
  return cleaned.slice(0, 64) || 'default';
}

export async function registerEngagementReportRoutes(
  app: FastifyInstance,
  db: Database,
  masterEncryptionKey: string,
): Promise<void> {
  app.get(
    '/api/scans/:id/engagement-report',
    { preHandler: authenticate },
    async (request, reply) => {
      const params = idParamSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'Invalid scan id' });
      }

      const query = querySchema.safeParse(request.query);
      if (!query.success) {
        return reply.code(400).send({
          error: 'Invalid query parameters. Supported formats: html, pdf, csv',
        });
      }

      const [scan] = await db
        .select()
        .from(scans)
        .where(eq(scans.id, params.data.id))
        .limit(1);

      if (!scan || !(await getScanRole(db, scan, request.user))) {
        return reply.code(404).send({ error: 'Scan not found' });
      }

      const engagementId = extractEngagementId(scan.defectdojoEngagementUrl);
      if (!engagementId) {
        return reply.code(400).send({
          error: 'This scan is not linked to a DefectDojo engagement yet',
        });
      }

      const [policy] = await db
        .select()
        .from(systemPolicies)
        .where(eq(systemPolicies.key, 'default'))
        .limit(1);

      const dojoUrl =
        policy?.defectdojoConfig?.url?.trim() ||
        process.env.DEFECTDOJO_URL?.trim() ||
        '';

      let dojoToken = process.env.DEFECTDOJO_API_TOKEN?.trim() || '';
      const credentialId = policy?.defectdojoConfig?.credentialId;
      if (credentialId) {
        const [cred] = await db
          .select()
          .from(credentials)
          .where(eq(credentials.id, credentialId))
          .limit(1);
        if (cred) {
          try {
            const decrypted = decryptSecret(
              cred.encryptedPayload,
              masterEncryptionKey,
            ).trim();
            let extracted = decrypted;
            if (decrypted.startsWith('{')) {
              try {
                const parsed = JSON.parse(decrypted) as Record<string, unknown>;
                const candidate =
                  parsed.token ??
                  parsed.apiToken ??
                  parsed.api_token ??
                  parsed.DEFECTDOJO_API_TOKEN ??
                  parsed.pat ??
                  parsed.password ??
                  parsed.secret;
                if (typeof candidate === 'string' && candidate.trim()) {
                  extracted = candidate.trim();
                }
              } catch {
                // Keep raw string if not valid JSON
              }
            }
            if (extracted) {
              dojoToken = extracted;
            }
          } catch (err) {
            app.log.error({ err }, 'Failed to decrypt DefectDojo credential');
            return reply.code(500).send({
              error: 'Failed to decrypt DefectDojo API credential',
            });
          }
        }
      }

      if (!dojoUrl || !dojoToken) {
        return reply.code(503).send({
          error: 'DefectDojo integration is not configured (URL or API token missing)',
        });
      }

      let fallbackProductName: string | undefined;
      if (scan.projectId) {
        const [proj] = await db
          .select({ name: projects.name })
          .from(projects)
          .where(eq(projects.id, scan.projectId))
          .limit(1);
        fallbackProductName = proj?.name;
      }

      try {
        const reportData = await fetchDefectDojoEngagementData(
          { url: dojoUrl, apiToken: dojoToken },
          engagementId,
          {
            activeOnly: query.data.activeOnly,
            branch: scan.branch,
            repoUrl: scan.repoUrl,
            fallbackProductName,
          },
        );

        const branchSeg = sanitizeFilenameSegment(reportData.branch);
        const filename = `engagement-report-${branchSeg}-${engagementId}.${query.data.format}`;

        if (query.data.format === 'pdf') {
          const pdfBuffer = await renderEngagementReportPdf(reportData);
          return reply
            .header('Content-Type', 'application/pdf')
            .header('Content-Disposition', `attachment; filename="${filename}"`)
            .header('Cache-Control', 'no-store')
            .send(pdfBuffer);
        }

        if (query.data.format === 'csv') {
          const csv = renderEngagementReportCsv(reportData);
          return reply
            .header('Content-Type', 'text/csv; charset=utf-8')
            .header('Content-Disposition', `attachment; filename="${filename}"`)
            .header('Cache-Control', 'no-store')
            .send(csv);
        }

        const html = renderEngagementReportHtml(reportData);
        return reply
          .header('Content-Type', 'text/html; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="${filename}"`)
          .header('Cache-Control', 'no-store')
          .send(html);
      } catch (err) {
        app.log.error(
          { err, scanId: scan.id, engagementId },
          'Failed to generate engagement report from DefectDojo',
        );
        return reply.code(502).send({
          error:
            err instanceof Error
              ? err.message
              : 'Failed to fetch engagement data from DefectDojo',
        });
      }
    },
  );
}

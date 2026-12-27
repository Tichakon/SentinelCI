import { and, eq, ne } from 'drizzle-orm';
import {
  buildDefectDojoProjectLabel,
  deriveProductName,
  isSameRepository,
  projects,
  toProjectSlug,
  type Database,
} from '@scanner/db';

/** Where a scan's results go in DefectDojo. Saved in the scan's manifest for later retries. */
export interface DojoIdentity {
  productName: string;
  /** Tells projects apart when an admin sends all of them to one product. */
  engagementTag?: string;
}

export interface ScanIdentity extends DojoIdentity {
  /** For people only: it may change and may be shared by several projects. */
  displayName: string;
  projectSlug: string;
  /** False until `assign-external-identity` has run for a project created before issue 046. */
  stored: boolean;
}

interface ScanSource {
  projectId: string | null;
  repoUrl: string;
}

async function findProjectOfScan(db: Database, scan: ScanSource) {
  if (!scan.projectId) {
    return undefined;
  }
  const [project] = await db.select().from(projects).where(eq(projects.id, scan.projectId)).limit(1);
  // The project may have moved to another repository after this scan was queued
  return project && isSameRepository(project.repoUrl, scan.repoUrl) ? project : undefined;
}

export async function resolveScanIdentity(db: Database, scan: ScanSource): Promise<ScanIdentity> {
  const project = await findProjectOfScan(db, scan);
  if (!project) {
    const name = deriveProductName(scan.repoUrl);
    return { displayName: name, productName: name, projectSlug: toProjectSlug(name), stored: true };
  }

  const namesakes = await db
    .select({ productName: projects.defectdojoProductName })
    .from(projects)
    .where(and(eq(projects.name, project.name), ne(projects.repoUrl, project.repoUrl)));
  const displayName = buildDefectDojoProjectLabel(project.name, project.repoUrl, namesakes.length > 0);

  if (project.defectdojoProductName && project.sonarProjectSlug) {
    return {
      displayName,
      productName: project.defectdojoProductName,
      projectSlug: project.sonarProjectSlug,
      engagementTag: project.sonarProjectSlug,
      stored: true,
    };
  }

  const previousName = buildDefectDojoProjectLabel(
    project.name,
    project.repoUrl,
    namesakes.some((other) => !other.productName),
  );
  return {
    displayName,
    productName: previousName,
    projectSlug: toProjectSlug(previousName),
    stored: false,
  };
}

/** @param saved Identity in the scan's manifest; missing in manifests written before issue 046. */
export async function resolveRetryIdentity(
  db: Database,
  scan: ScanSource,
  saved: DojoIdentity | undefined,
): Promise<DojoIdentity> {
  if (saved && !(await findProjectOfScan(db, scan))) {
    return saved;
  }
  return resolveScanIdentity(db, scan);
}

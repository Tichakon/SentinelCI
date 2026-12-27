import { and, eq, isNull, or } from 'drizzle-orm';
import {
  buildDefectDojoProjectLabel,
  createExternalIdentity,
  isSameRepository,
  projects,
  scans,
  toProjectSlug,
  type Database,
} from '@scanner/db';
import { extractEngagementId } from './engagement-report.js';

/** Null when the engagement does not exist; throws when DefectDojo cannot answer. */
export type EngagementLookup = (
  engagementId: number,
) => Promise<{ name: string; productName: string } | null>;

export interface PlannedName {
  value: string;
  /** False = a new name; earlier results stay under `previous`. */
  kept: boolean;
  previous: string;
  /** Other projects that used `previous`. */
  sharedWith: string[];
  /** Even older names of this project, left untouched in the target system. */
  abandoned: string[];
}

export interface IdentityPlanEntry {
  projectId: string;
  projectName: string;
  repoUrl: string;
  product: PlannedName;
  slug: PlannedName;
}

interface Candidate {
  project: typeof projects.$inferSelect;
  lastScanAt: number;
  productNames: string[];
  slugs: string[];
}

/** SonarQube keys are `<slug>-<branch>`, with the branch cleaned the way the pipeline template does. */
export function slugFromSonarUrl(url: string, branch: string): string | null {
  let key: string | null;
  try {
    key = new URL(url).searchParams.get('id');
  } catch {
    return null;
  }
  const safeBranch = branch
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  const suffix = `-${safeBranch}`;
  return key && key.length > suffix.length && key.endsWith(suffix) ? key.slice(0, -suffix.length) : null;
}

export function createEngagementLookup(config: { url: string; apiToken: string }): EngagementLookup {
  const baseUrl = config.url.trim().replace(/\/+$/, '');
  const get = async (path: string): Promise<Record<string, unknown> | null> => {
    const response = await fetch(`${baseUrl}/api/v2${path}`, {
      headers: { Authorization: `Token ${config.apiToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`DefectDojo answered ${response.status} on ${path}`);
    }
    return (await response.json()) as Record<string, unknown>;
  };
  return async (engagementId) => {
    const engagement = await get(`/engagements/${engagementId}/`);
    const product = engagement && (await get(`/products/${String(engagement.product)}/`));
    return engagement && product
      ? { name: String(engagement.name ?? ''), productName: String(product.name ?? '') }
      : null;
  };
}

function assignNames(
  candidates: Candidate[],
  taken: Set<string>,
  keep: Set<string>,
  used: (c: Candidate) => string[],
  create: (c: Candidate) => string,
): Map<string, PlannedName> {
  const claims = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const name = used(candidate)[0]!;
    claims.set(name, [...(claims.get(name) ?? []), candidate]);
  }
  const result = new Map<string, PlannedName>();
  for (const [previous, claimants] of claims) {
    const [keeper] = [...claimants].sort(
      (a, b) =>
        Number(keep.has(b.project.id)) - Number(keep.has(a.project.id)) ||
        b.lastScanAt - a.lastScanAt ||
        a.project.createdAt.getTime() - b.project.createdAt.getTime(),
    );
    for (const claimant of claimants) {
      const kept = claimant === keeper && !taken.has(previous);
      result.set(claimant.project.id, {
        value: kept ? previous : create(claimant),
        kept,
        previous,
        sharedWith: claimants.filter((c) => c !== claimant).map((c) => c.project.id),
        abandoned: used(claimant).slice(1),
      });
    }
  }
  return result;
}

/**
 * Decides which DefectDojo product and SonarQube key each existing project continues with, from
 * where its scans really went. Only reads; a name used by several projects stays with one of them.
 */
export async function planExternalIdentities(
  db: Database,
  options: { lookup: EngagementLookup; defaultProductName?: string; keep?: string[] },
): Promise<IdentityPlanEntry[]> {
  const all = await db.select().from(projects);
  const pending = all.filter((p) => !p.defectdojoProductName || !p.sonarProjectSlug);
  const shared = options.defaultProductName?.trim();
  const cache = new Map<number, Awaited<ReturnType<EngagementLookup>>>();

  const candidates: Candidate[] = [];
  for (const project of pending) {
    const rows = await db
      .select({
        repoUrl: scans.repoUrl,
        branch: scans.branch,
        status: scans.status,
        createdAt: scans.createdAt,
        engagementUrl: scans.defectdojoEngagementUrl,
        sonarqubeUrl: scans.sonarqubeUrl,
      })
      .from(scans)
      .where(eq(scans.projectId, project.id));
    const history = rows
      .filter((s) => isSameRepository(s.repoUrl, project.repoUrl))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const productNames = new Set<string>();
    const slugs = new Set<string>();
    for (const scan of history) {
      const slug = scan.sonarqubeUrl && slugFromSonarUrl(scan.sonarqubeUrl, scan.branch);
      if (slug) {
        slugs.add(slug);
      }
      const engagementId = extractEngagementId(scan.engagementUrl);
      if (!engagementId) {
        continue;
      }
      if (!cache.has(engagementId)) {
        cache.set(engagementId, await options.lookup(engagementId));
      }
      const engagement = cache.get(engagementId);
      // The name check skips IDs that mean something else, e.g. after DefectDojo was reinstalled
      if (
        engagement?.productName &&
        engagement.productName !== shared &&
        engagement.name === `CI/CD - ${scan.branch.trim() || 'default'}`
      ) {
        productNames.add(engagement.productName);
      }
    }

    const ruleName = buildDefectDojoProjectLabel(
      project.name,
      project.repoUrl,
      pending.some((p) => p.name === project.name && p.repoUrl !== project.repoUrl),
    );
    candidates.push({
      project,
      lastScanAt: history.find((s) => s.status === 'completed')?.createdAt.getTime() ?? 0,
      productNames: productNames.size > 0 ? [...productNames] : [ruleName],
      slugs: slugs.size > 0 ? [...slugs] : [toProjectSlug(ruleName)],
    });
  }

  const keep = new Set(options.keep ?? []);
  const fresh = new Map(
    pending.map((p) => [p.id, createExternalIdentity(p.name, p.repoUrl)] as const),
  );
  const products = assignNames(
    candidates,
    new Set(all.flatMap((p) => p.defectdojoProductName ?? [])),
    keep,
    (c) => c.productNames,
    (c) => fresh.get(c.project.id)!.defectdojoProductName,
  );
  const slugs = assignNames(
    candidates,
    new Set(all.flatMap((p) => p.sonarProjectSlug ?? [])),
    keep,
    (c) => c.slugs,
    (c) => fresh.get(c.project.id)!.sonarProjectSlug,
  );
  return candidates.map(({ project }) => ({
    projectId: project.id,
    projectName: project.name,
    repoUrl: project.repoUrl,
    product: products.get(project.id)!,
    slug: slugs.get(project.id)!,
  }));
}

/** All or nothing. Nothing is changed in DefectDojo or SonarQube. */
export async function applyIdentityPlan(db: Database, plan: IdentityPlanEntry[]): Promise<number> {
  return db.transaction(async (tx) => {
    let changed = 0;
    for (const entry of plan) {
      const rows = await tx
        .update(projects)
        .set({ defectdojoProductName: entry.product.value, sonarProjectSlug: entry.slug.value })
        .where(
          and(
            eq(projects.id, entry.projectId),
            or(isNull(projects.defectdojoProductName), isNull(projects.sonarProjectSlug)),
          ),
        )
        .returning({ id: projects.id });
      changed += rows.length;
    }
    return changed;
  });
}

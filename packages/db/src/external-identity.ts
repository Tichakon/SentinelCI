import { randomBytes } from 'node:crypto';

/**
 * What a project is called in DefectDojo and SonarQube. Stored once per project and never
 * recalculated: results sent under another project's name close that project's findings.
 */
export interface ExternalIdentity {
  defectdojoProductName: string;
  sonarProjectSlug: string;
}

const MAX_REPO_LABEL_LENGTH = 100;

export function toProjectSlug(input: string): string {
  const slug = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'project';
}

function parseRepo(repoUrl: string): { parsed: URL; path: string } | null {
  try {
    const parsed = new URL(repoUrl);
    const path = parsed.pathname
      .replace(/^\/+/, '')
      .replace(/\/+$/, '')
      .replace(/\.git$/i, '')
      .trim();
    return { parsed, path };
  } catch {
    return null;
  }
}

export function createExternalIdentity(projectName: string, repoUrl: string): ExternalIdentity {
  const name = projectName.trim();
  // Random rather than derived from the name, repository or project id: a project that moves to
  // another repository needs a value that was never used before
  const token = randomBytes(4).toString('hex');
  const repo = parseRepo(repoUrl);
  const repoLabel = (repo ? `${repo.parsed.host}/${repo.path}` : repoUrl).slice(0, MAX_REPO_LABEL_LENGTH);
  return {
    defectdojoProductName: `${name} (${repoLabel}) #${token}`,
    sonarProjectSlug: `${toProjectSlug(name)}-${token}`,
  };
}

/** Same host and path. Ports are compared only within one protocol: SSH and HTTPS differ anyway. */
export function isSameRepository(a: string, b: string): boolean {
  const [x, y] = [parseRepo(a), parseRepo(b)];
  if (!x || !y) {
    return false;
  }
  return (
    x.parsed.hostname.toLowerCase() === y.parsed.hostname.toLowerCase() &&
    x.path.toLowerCase() === y.path.toLowerCase() &&
    (x.parsed.protocol !== y.parsed.protocol || x.parsed.port === y.parsed.port)
  );
}

/** `host/owner/repo` from the Git URL (no credentials, no .git suffix). */
export function deriveProductName(repoUrl: string): string {
  const repo = parseRepo(repoUrl);
  if (!repo) {
    return 'gitlab-ci-scanner';
  }
  return repo.path ? `${repo.parsed.hostname}/${repo.path}` : repo.parsed.hostname;
}

/**
 * Name projects were given before identities were stored: the repository is appended only while
 * another project with the same name points at a different one.
 */
export function buildDefectDojoProjectLabel(
  projectName: string,
  repoUrl: string,
  nameCollides: boolean,
): string {
  const name = projectName.trim();
  return nameCollides ? `${name} (${deriveProductName(repoUrl)})` : name;
}

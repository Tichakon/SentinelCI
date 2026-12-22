import {
  DOCKER_IMAGE_TO_PRODUCT,
  EOL_SNAPSHOT,
  EOL_SNAPSHOT_DATE,
} from './eol-data.js';

export type EolEcosystem =
  | 'nodejs'
  | 'python'
  | 'go'
  | 'php'
  | 'java'
  | 'ruby'
  | 'dotnet'
  | 'docker';

export type EolStatus = 'eol' | 'eos-soon' | 'supported' | 'unknown';

export interface EolItem {
  ecosystem: EolEcosystem;
  product: string;
  displayName: string;
  detectedVersion: string;
  cycle: string | null;
  status: EolStatus;
  eolDate: string | null;
  eosDate: string | null;
  daysUntilEol: number | null;
  sourcePath: string;
}

export interface EolReportCounts {
  eol: number;
  eosSoon: number;
  supported: number;
  unknown: number;
  total: number;
}

export interface EolReport {
  snapshotDate: string;
  checkedAt: string;
  eosWarningDays: number;
  counts: EolReportCounts;
  items: EolItem[];
}

export interface RepoFileInput {
  path: string;
  content: string;
}

export interface DetectEolOptions {
  now?: Date;
  eosWarningDays?: number;
}

const MS_PER_DAY = 86_400_000;

const PACKAGE_JSON_PRODUCTS: Array<{ pkg: string; product: string }> = [
  { pkg: 'next', product: 'nextjs' },
  { pkg: 'react', product: 'react' },
  { pkg: 'vue', product: 'vue' },
  { pkg: '@angular/core', product: 'angular' },
  { pkg: 'nuxt', product: 'nuxt' },
  { pkg: 'bootstrap', product: 'bootstrap' },
];

function extractMajor(raw: string): string | null {
  const m = raw.match(/(\d+)(?:\.\d+)?/);
  return m ? m[1] : null;
}

function extractMajorMinor(raw: string): string | null {
  const m = raw.match(/(\d+\.\d+)/);
  return m ? m[1] : null;
}

function extractDockerTagVersion(tag: string): string | null {
  const trimmed = tag.trim();
  if (!trimmed || trimmed === 'latest' || trimmed === 'stable' || trimmed === '*') {
    return null;
  }
  const m = trimmed.match(/^v?(\d+(?:\.\d+)?)/i);
  return m ? m[1] : null;
}

function extractCycleForProduct(product: string, rawVersion: string): string | null {
  const trimmed = rawVersion.trim();
  if (!trimmed || trimmed === 'latest' || trimmed === 'stable' || trimmed === '*') {
    return null;
  }

  const cycles = Object.hasOwn(EOL_SNAPSHOT, product) ? EOL_SNAPSHOT[product]?.cycles : undefined;
  const mm = extractMajorMinor(trimmed);
  const major = extractMajor(trimmed);

  // Prefer exact cycle key match in endoflife.date snapshot (major.minor before major)
  if (cycles) {
    if (mm && Object.hasOwn(cycles, mm)) return mm;
    if (major && Object.hasOwn(cycles, major)) return major;
  }

  // Fallback heuristic when product/cycle is unknown
  if (
    product === 'python' ||
    product === 'alpine' ||
    product === 'ubuntu' ||
    product === 'nginx' ||
    product === 'go' ||
    product === 'php' ||
    product === 'ruby' ||
    product === 'rails' ||
    product === 'django' ||
    product === 'symfony' ||
    product === 'spring-boot' ||
    product === 'mysql' ||
    product === 'mariadb' ||
    product === 'mongodb'
  ) {
    return mm ?? major;
  }
  return major;
}

function evaluateCycle(
  product: string,
  cycle: string | null,
  now: Date,
  eosWarningDays: number,
): {
  displayName: string;
  status: EolStatus;
  eolDate: string | null;
  eosDate: string | null;
  daysUntilEol: number | null;
} {
  const snapshot = Object.hasOwn(EOL_SNAPSHOT, product) ? EOL_SNAPSHOT[product] : undefined;
  const displayName = snapshot?.displayName ?? product;
  if (!snapshot || !cycle) {
    return {
      displayName,
      status: 'unknown',
      eolDate: null,
      eosDate: null,
      daysUntilEol: null,
    };
  }

  const info = Object.hasOwn(snapshot.cycles, cycle) ? snapshot.cycles[cycle] : undefined;
  if (!info) {
    return {
      displayName,
      status: 'unknown',
      eolDate: null,
      eosDate: null,
      daysUntilEol: null,
    };
  }

  const eosDate = typeof info.eos === 'string' ? info.eos : null;

  // Boolean `eol: true` means endoflife.date marks this cycle as already EOL without a specific date.
  if (info.eol === true) {
    return {
      displayName,
      status: 'eol',
      eolDate: null,
      eosDate,
      daysUntilEol: null,
    };
  }

  const eolDate = typeof info.eol === 'string' ? info.eol : null;
  const effectiveDate = eolDate ?? eosDate;

  if (!effectiveDate) {
    return {
      displayName,
      status: 'supported',
      eolDate: null,
      eosDate: null,
      daysUntilEol: null,
    };
  }

  const effectiveTime = Date.parse(`${effectiveDate}T00:00:00Z`);
  if (Number.isNaN(effectiveTime)) {
    return {
      displayName,
      status: 'unknown',
      eolDate,
      eosDate,
      daysUntilEol: null,
    };
  }

  const daysUntilEol = Math.ceil((effectiveTime - now.getTime()) / MS_PER_DAY);
  if (daysUntilEol <= 0) {
    return { displayName, status: 'eol', eolDate, eosDate, daysUntilEol };
  }
  if (daysUntilEol <= eosWarningDays) {
    return { displayName, status: 'eos-soon', eolDate, eosDate, daysUntilEol };
  }
  return { displayName, status: 'supported', eolDate, eosDate, daysUntilEol };
}

function parseDockerImageRef(
  imageRef: string,
): { imageName: string; tag: string } | null {
  const cleaned = imageRef.trim().replace(/^['"]|['"]$/g, '').split('@')[0].trim();
  if (!cleaned || cleaned.includes('$')) return null;

  const lower = cleaned.toLowerCase();
  if (lower === 'scratch') return null;

  const lastSlash = cleaned.lastIndexOf('/');
  const lastColon = cleaned.lastIndexOf(':');
  if (lastColon <= lastSlash) return null;

  const repoPart = cleaned.slice(0, lastColon);
  const tag = cleaned.slice(lastColon + 1).trim();
  if (!tag) return null;

  // mcr.microsoft.com/dotnet/{sdk,aspnet,runtime,runtime-deps}:<ver> -> product 'dotnet'
  if (/(^|\/)dotnet\/(?:core\/)?(?:sdk|aspnet|runtime|runtime-deps)$/i.test(repoPart)) {
    return { imageName: 'dotnet', tag };
  }

  const shortName = repoPart.slice(lastSlash + 1).toLowerCase();
  return { imageName: shortName, tag };
}

/**
 * Extract .NET versions from MSBuild <TargetFramework(s)> values.
 * Supports net5.0+ ("net8.0", "net6.0-windows") and netcoreapp ("netcoreapp3.1").
 * Skips netstandard and .NET Framework (net48, net472), which have no cycle in the snapshot,
 * and unresolved MSBuild properties such as "$(TargetFw)".
 */
function extractDotnetTargetFrameworks(content: string): Array<{ tfm: string; version: string }> {
  const out: Array<{ tfm: string; version: string }> = [];
  const re = /<TargetFrameworks?>\s*([^<]*?)\s*<\/TargetFrameworks?>/gi;
  for (const match of content.matchAll(re)) {
    for (const rawTfm of (match[1] ?? '').split(';')) {
      const tfm = rawTfm.trim();
      const m = tfm.match(/^(?:net|netcoreapp)(\d+\.\d+)(?:-[a-z0-9.]+)?$/i);
      if (m?.[1]) {
        out.push({ tfm, version: m[1] });
      }
    }
  }
  return out;
}

function baseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function detectRepoEolFromFiles(
  files: RepoFileInput[],
  options: DetectEolOptions = {},
): EolReport {
  const now = options.now ?? new Date();
  const eosWarningDays = options.eosWarningDays ?? 180;
  const items: EolItem[] = [];
  const seen = new Set<string>();

  const pushItem = (
    ecosystem: EolEcosystem,
    product: string,
    detectedVersion: string,
    sourcePath: string,
    versionForCycle?: string | null,
  ) => {
    const cycleSource = versionForCycle !== undefined ? versionForCycle : detectedVersion;
    const cycle = cycleSource ? extractCycleForProduct(product, cycleSource) : null;
    const dedupeKey = `${ecosystem}|${product}|${cycle ?? detectedVersion}|${sourcePath}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const evaluated = evaluateCycle(product, cycle, now, eosWarningDays);
    items.push({
      ecosystem,
      product,
      displayName: evaluated.displayName,
      detectedVersion,
      cycle,
      status: evaluated.status,
      eolDate: evaluated.eolDate,
      eosDate: evaluated.eosDate,
      daysUntilEol: evaluated.daysUntilEol,
      sourcePath,
    });
  };

  // One row per .NET version (large solutions have dozens of project files).
  const seenDotnetCycles = new Set<string>();
  const pushDotnet = (detected: string, version: string, sourcePath: string) => {
    const cycle = extractCycleForProduct('dotnet', version);
    const key = cycle ?? detected;
    if (seenDotnetCycles.has(key)) return;
    seenDotnetCycles.add(key);
    pushItem('dotnet', 'dotnet', detected, sourcePath, version);
  };

  for (const file of files) {
    const name = baseName(file.path);
    const lowerName = name.toLowerCase();

    // 1. Node.js & JS/TS frameworks: package.json
    if (lowerName === 'package.json') {
      try {
        const parsed = JSON.parse(file.content) as {
          engines?: { node?: unknown };
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
        };
        if (typeof parsed?.engines?.node === 'string' && parsed.engines.node.trim()) {
          pushItem('nodejs', 'nodejs', parsed.engines.node.trim(), file.path);
        }
        for (const { pkg, product } of PACKAGE_JSON_PRODUCTS) {
          const ver = parsed?.dependencies?.[pkg] ?? parsed?.devDependencies?.[pkg];
          if (typeof ver === 'string' && ver.trim()) {
            pushItem('nodejs', product, ver.trim(), file.path);
          }
        }
      } catch {
        // Ignore malformed package.json
      }
      continue;
    }

    // 2. Node.js: .nvmrc / .node-version
    if (lowerName === '.nvmrc' || lowerName === '.node-version') {
      const firstLine = file.content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      if (firstLine) {
        pushItem('nodejs', 'nodejs', firstLine, file.path);
      }
      continue;
    }

    // 3. Python: pyproject.toml
    if (lowerName === 'pyproject.toml') {
      const reqMatch = file.content.match(/requires-python\s*=\s*["']([^"']+)["']/);
      if (reqMatch?.[1]) {
        pushItem('python', 'python', reqMatch[1].trim(), file.path);
      } else {
        const poetryMatch = file.content.match(/^\s*python\s*=\s*["']([^"']+)["']/m);
        if (poetryMatch?.[1]) {
          pushItem('python', 'python', poetryMatch[1].trim(), file.path);
        }
      }
      const djangoMatch = file.content.match(/["']django\s*([<>=!~^][^"']+)["']/i);
      if (djangoMatch?.[1]) {
        pushItem('python', 'django', djangoMatch[1].trim(), file.path);
      }
      continue;
    }

    // 4. Python: requirements.txt
    if (lowerName === 'requirements.txt' || /^requirements[-_].+\.txt$/i.test(lowerName)) {
      for (const line of file.content.split(/\r?\n/)) {
        const clean = line.split('#')[0].trim();
        const m = clean.match(/^django\s*([=<>!~]+.+)$/i);
        if (m?.[1]) {
          pushItem('python', 'django', m[1].trim(), file.path);
        }
      }
      continue;
    }

    // 5. Python: .python-version / runtime.txt
    if (lowerName === '.python-version' || lowerName === 'runtime.txt') {
      const firstLine = file.content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      if (firstLine) {
        pushItem('python', 'python', firstLine, file.path);
      }
      continue;
    }

    // 6. Go: go.mod
    if (lowerName === 'go.mod') {
      const m = file.content.match(/^\s*go\s+(\d+\.\d+(?:\.\d+)?)/m);
      if (m?.[1]) {
        pushItem('go', 'go', m[1], file.path);
      }
      continue;
    }

    // 7. PHP: composer.json
    if (lowerName === 'composer.json') {
      try {
        const parsed = JSON.parse(file.content) as {
          require?: Record<string, unknown>;
        };
        const req = parsed?.require ?? {};
        if (typeof req.php === 'string' && req.php.trim()) {
          pushItem('php', 'php', req.php.trim(), file.path);
        }
        if (typeof req['laravel/framework'] === 'string' && req['laravel/framework'].trim()) {
          pushItem('php', 'laravel', req['laravel/framework'].trim(), file.path);
        }
        if (
          typeof req['symfony/framework-bundle'] === 'string' &&
          req['symfony/framework-bundle'].trim()
        ) {
          pushItem('php', 'symfony', req['symfony/framework-bundle'].trim(), file.path);
        }
      } catch {
        // Ignore malformed composer.json
      }
      continue;
    }

    // 8. Java: pom.xml
    if (lowerName === 'pom.xml') {
      const javaMatch =
        file.content.match(/<java\.version>\s*([^<\s]+)\s*<\/java\.version>/i) ??
        file.content.match(/<maven\.compiler\.release>\s*([^<\s]+)\s*<\/maven\.compiler\.release>/i) ??
        file.content.match(/<maven\.compiler\.source>\s*([^<\s]+)\s*<\/maven\.compiler\.source>/i);
      if (javaMatch?.[1]) {
        const raw = javaMatch[1].trim();
        const normalized = raw.startsWith('1.') ? raw.slice(2) : raw;
        pushItem('java', 'java', normalized, file.path);
      }
      const springParentMatch = file.content.match(
        /<artifactId>\s*spring-boot-starter-parent\s*<\/artifactId>[\s\S]{0,200}?<version>\s*([^<\s]+)\s*<\/version>/i,
      );
      if (springParentMatch?.[1]) {
        pushItem('java', 'spring-boot', springParentMatch[1].trim(), file.path);
      }
      continue;
    }

    // 9. Ruby: .ruby-version / Gemfile
    if (lowerName === '.ruby-version') {
      const firstLine = file.content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      if (firstLine) {
        pushItem('ruby', 'ruby', firstLine, file.path);
      }
      continue;
    }

    if (lowerName === 'gemfile') {
      const rubyMatch = file.content.match(/^\s*ruby\s+["']([^"']+)["']/m);
      if (rubyMatch?.[1]) {
        pushItem('ruby', 'ruby', rubyMatch[1].trim(), file.path);
      }
      const railsMatch = file.content.match(/^\s*gem\s+["']rails["']\s*,\s*["']([^"']+)["']/m);
      if (railsMatch?.[1]) {
        pushItem('ruby', 'rails', railsMatch[1].trim(), file.path);
      }
      continue;
    }

    // 9b. .NET: *.csproj / *.fsproj / *.vbproj / Directory.Build.props / global.json
    if (/\.(cs|fs|vb)proj$/.test(lowerName) || lowerName === 'directory.build.props') {
      for (const { tfm, version } of extractDotnetTargetFrameworks(file.content)) {
        pushDotnet(tfm, version, file.path);
      }
      continue;
    }

    if (lowerName === 'global.json') {
      try {
        const parsed = JSON.parse(file.content) as { sdk?: { version?: unknown } };
        const sdkVersion = parsed?.sdk?.version;
        if (typeof sdkVersion === 'string' && /^\d+\.\d+/.test(sdkVersion)) {
          pushDotnet(sdkVersion, sdkVersion, file.path);
        }
      } catch {
        // Ignore malformed global.json
      }
      continue;
    }

    // 10. Docker: Dockerfile*
    if (
      lowerName === 'dockerfile' ||
      lowerName.startsWith('dockerfile.') ||
      lowerName.endsWith('.dockerfile')
    ) {
      for (const line of file.content.split(/\r?\n/)) {
        const m = line.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)/i);
        if (!m?.[1]) continue;
        const parsed = parseDockerImageRef(m[1]);
        if (!parsed) continue;
        const mappedProduct = Object.hasOwn(DOCKER_IMAGE_TO_PRODUCT, parsed.imageName)
          ? DOCKER_IMAGE_TO_PRODUCT[parsed.imageName]
          : parsed.imageName;
        pushItem(
          'docker',
          mappedProduct,
          `${parsed.imageName}:${parsed.tag}`,
          file.path,
          extractDockerTagVersion(parsed.tag),
        );
      }
      continue;
    }

    // 11. Docker: docker-compose*.yml / compose*.yml
    if (/^(docker-)?compose(\.[^.]+)?\.ya?ml$/i.test(lowerName)) {
      for (const line of file.content.split(/\r?\n/)) {
        const m = line.match(/^\s*image\s*:\s*([^\s#]+)/i);
        if (!m?.[1]) continue;
        const parsed = parseDockerImageRef(m[1]);
        if (!parsed) continue;
        const mappedProduct = Object.hasOwn(DOCKER_IMAGE_TO_PRODUCT, parsed.imageName)
          ? DOCKER_IMAGE_TO_PRODUCT[parsed.imageName]
          : parsed.imageName;
        pushItem(
          'docker',
          mappedProduct,
          `${parsed.imageName}:${parsed.tag}`,
          file.path,
          extractDockerTagVersion(parsed.tag),
        );
      }
    }
  }

  const rank: Record<EolStatus, number> = {
    eol: 0,
    'eos-soon': 1,
    supported: 2,
    unknown: 3,
  };
  items.sort(
    (a, b) => rank[a.status] - rank[b.status] || a.displayName.localeCompare(b.displayName),
  );

  const counts: EolReportCounts = {
    eol: items.filter((i) => i.status === 'eol').length,
    eosSoon: items.filter((i) => i.status === 'eos-soon').length,
    supported: items.filter((i) => i.status === 'supported').length,
    unknown: items.filter((i) => i.status === 'unknown').length,
    total: items.length,
  };

  return {
    snapshotDate: EOL_SNAPSHOT_DATE,
    checkedAt: now.toISOString(),
    eosWarningDays,
    counts,
    items,
  };
}

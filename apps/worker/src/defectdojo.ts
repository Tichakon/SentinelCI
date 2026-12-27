import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { DojoIdentity } from './scan-identity.js';

export interface DefectDojoClientConfig {
  url: string;
  apiToken: string;
  productName?: string;
  productTypeName?: string;
  publicUrl?: string;
}

export interface DefectDojoImportParams {
  repoUrl: string;
  identity: DojoIdentity;
  scanId: string;
  filePath: string;
  scanType: string;
  tool?: string;
  branch?: string;
  commitSha?: string;
}

export interface DefectDojoImportResult {
  engagementUrl: string;
}

const INTERNAL_DOJO_HOSTS = new Set([
  'defectdojo',
  'defectdojo-nginx',
  'host.docker.internal',
]);

export function resolveDefectDojoTarget(
  configProductName: string | undefined,
  identity: DojoIdentity,
  branch?: string,
): { productName: string; engagementName: string } {
  const engagementName = resolveDefectDojoEngagementName(branch);
  // Explicit admin override (Settings → Default Product Name) wins if set.
  const shared = configProductName?.trim();
  if (!shared) {
    return { productName: identity.productName, engagementName };
  }
  return {
    productName: shared,
    engagementName: identity.engagementTag
      ? `${engagementName} [${identity.engagementTag}]`
      : engagementName,
  };
}

export function resolveDefectDojoEngagementName(branch?: string): string {
  const cleaned = branch?.trim();
  return `CI/CD - ${cleaned || 'default'}`;
}

export function resolveDefectDojoPublicBaseUrl(
  apiBaseUrl: string,
  publicBaseUrl?: string,
): string {
  const normalizedApi = apiBaseUrl.trim().replace(/\/+$/, '');
  const normalizedPublic = publicBaseUrl?.trim().replace(/\/+$/, '');
  if (!normalizedPublic) {
    return normalizedApi;
  }

  try {
    const parsed = new URL(normalizedApi);
    if (INTERNAL_DOJO_HOSTS.has(parsed.hostname.toLowerCase())) {
      return normalizedPublic;
    }
  } catch {
    return normalizedApi;
  }

  return normalizedApi;
}

interface DefectDojoImportResponse {
  engagement_id?: number;
  engagement?: number;
}

export async function importToDefectDojo(
  config: DefectDojoClientConfig,
  params: DefectDojoImportParams,
): Promise<DefectDojoImportResult> {
  const baseUrl = config.url.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('DefectDojo URL is required');
  }
  if (!config.apiToken) {
    throw new Error('DefectDojo API token is required');
  }

  const fileBuffer = await readFile(params.filePath);
  const fileName = basename(params.filePath);

  const formData = new FormData();
  formData.append(
    'file',
    new Blob([fileBuffer], { type: 'application/json' }),
    fileName,
  );
  formData.append('scan_type', params.scanType);
  formData.append(
    'product_type_name',
    config.productTypeName?.trim() || 'SentinelCI',
  );
  const target = resolveDefectDojoTarget(config.productName, params.identity, params.branch);
  formData.append('product_name', target.productName);
  formData.append('engagement_name', target.engagementName);
  formData.append('test_title', params.tool?.trim() || params.scanType);
  formData.append('build_id', params.scanId);
  formData.append('auto_create_context', 'true');
  formData.append('active', 'true');
  formData.append('verified', 'false');
  formData.append('close_old_findings', 'true');
  formData.append('close_old_findings_product_scope', 'false');
  formData.append('minimum_severity', 'Info');
  formData.append('source_code_management_uri', params.repoUrl);

  if (params.branch) {
    formData.append('branch_tag', params.branch);
  }
  if (params.commitSha) {
    formData.append('commit_hash', params.commitSha);
  }

  const response = await fetch(`${baseUrl}/api/v2/reimport-scan/`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${config.apiToken}`,
      Accept: 'application/json',
    },
    body: formData,
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    const snippet = errorText.slice(0, 300);
    throw new Error(
      `DefectDojo import failed (${response.status} ${response.statusText}): ${snippet}`,
    );
  }

  const payload = (await response
    .json()
    .catch(() => ({}))) as DefectDojoImportResponse;
  const publicBaseUrl = resolveDefectDojoPublicBaseUrl(baseUrl, config.publicUrl);
  const engagementId = payload.engagement_id ?? payload.engagement;
  const engagementUrl =
    typeof engagementId === 'number' && Number.isFinite(engagementId)
      ? `${publicBaseUrl}/engagement/${engagementId}`
      : `${publicBaseUrl}/engagement`;

  return { engagementUrl };
}

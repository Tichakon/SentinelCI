export * from './schema.js';
export { encryptSecret, decryptSecret } from './crypto.js';
export { allowsInsecureDefaults, resolveVaultMasterKey, DEFAULT_DEV_VAULT_KEY } from './vault-key.js';
export { planVaultRotation } from './vault-rotation.js';
export type { EncryptedRow, VaultRotationPlan } from './vault-rotation.js';
export {
  normalizeCredentialPayload,
  parseGitPatPayload,
  parseGitSshPayload,
  parseScannerSecretPayload,
  scannerSecretEnv,
  validateCredentialPayload,
} from './credential-payload.js';
export type {
  CredentialValidationResult,
  GitPatPayload,
  GitSshPayload,
  RawCredentialPayload,
} from './credential-payload.js';
export { backfillProjectOwners, keepBackfillingProjectOwners } from './project-owners.js';
export {
  buildDefectDojoProjectLabel,
  createExternalIdentity,
  deriveProductName,
  isSameRepository,
  toProjectSlug,
} from './external-identity.js';
export type { ExternalIdentity } from './external-identity.js';
export { createDb } from './client.js';
export type { Database } from './client.js';
export { normalizeRepoUrl, repoUrlMatchKey, extractProjectNameFromUrl } from './repo-url.js';

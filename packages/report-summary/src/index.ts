export { parseSarifSummary } from './sarif.js';
export { parseReportAuto } from './detector.js';
export { computeSeverityCounts } from './types.js';
export { compareFindings } from './compare.js';
export type { ComparableFinding, ComparisonSide, FindingsComparison, MissingTool } from './compare.js';
export { detectRepoEolFromFiles } from './eol.js';
export { detectProjectReadiness, needsReadinessContent } from './readiness.js';
export type {
  ReadinessCheck,
  ReadinessFile,
  ReadinessReport,
  ReadinessRuleId,
} from './readiness.js';
export { EOL_SNAPSHOT_DATE } from './eol-data.js';
export type {
  Severity,
  NormalizedFinding,
  SeverityCounts,
  ParsedReportSummary,
} from './types.js';
export type {
  EolEcosystem,
  EolStatus,
  EolItem,
  EolReportCounts,
  EolReport,
  RepoFileInput,
  DetectEolOptions,
} from './eol.js';

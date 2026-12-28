import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export type UserRole = 'admin' | 'member';
export type ProjectRole = 'owner' | 'editor' | 'viewer';
export type CredentialType = 'git_pat' | 'git_ssh' | 'scanner_secret';

export type ScanTrigger = 'manual' | 'schedule';
export type ScheduleFrequency = 'daily' | 'weekly';
/** Why a schedule stopped by itself. Someone who may scan has to save it again. */
export type SchedulePausedReason =
  | 'user_missing'
  | 'no_access'
  | 'repo_changed'
  | 'credential_unusable'
  | 'template_missing';
export type NotificationChannelType = 'webhook' | 'teams' | 'email';
export type NotificationEvent = 'scan_failed' | 'new_critical_high' | 'scan_completed';
export type NotificationDeliveryStatus = 'pending' | 'sent' | 'failed';

export const DEFAULT_TIMEZONE = 'Asia/Bangkok';

export interface ScanSummaryCounts {
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  info?: number;
  total?: number;
}

export interface ScanEolItem {
  ecosystem: 'nodejs' | 'python' | 'go' | 'php' | 'java' | 'ruby' | 'dotnet' | 'docker';
  product: string;
  displayName: string;
  detectedVersion: string;
  cycle: string | null;
  status: 'eol' | 'eos-soon' | 'supported' | 'unknown';
  eolDate: string | null;
  eosDate: string | null;
  daysUntilEol: number | null;
  sourcePath: string;
}

export interface ScanEolReport {
  snapshotDate: string;
  checkedAt: string;
  eosWarningDays: number;
  counts: {
    eol: number;
    eosSoon: number;
    supported: number;
    unknown: number;
    total: number;
  };
  items: ScanEolItem[];
}

export interface ScanReadinessCheck {
  id: string;
  severity: 'important' | 'recommended';
  status: 'pass' | 'fail' | 'na';
  paths: string[];
  pathCount: number;
}

export interface ScanReadinessReport {
  checkedAt: string;
  stacks: string[];
  counts: { important: number; recommended: number; pass: number; na: number };
  checks: ScanReadinessCheck[];
}

export interface ResourceLimitsConfig {
  cpuLimit?: number;
  memoryMb?: number;
  timeoutSeconds?: number;
  maxConcurrentScans?: number;
}

export interface DefectDojoConfig {
  url?: string;
  productName?: string;
  credentialId?: string;
  enabled?: boolean;
}

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').$type<UserRole>().notNull().default('member'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const credentials = pgTable('credentials', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  type: text('type').$type<CredentialType>().notNull(),
  description: text('description'),
  encryptedPayload: text('encrypted_payload').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const templateSources = pgTable('template_sources', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  gitUrl: text('git_url').notNull(),
  branch: text('branch').notNull().default('main'),
  credentialId: uuid('credential_id').references(() => credentials.id, { onDelete: 'set null' }),
  lastCommitSha: text('last_commit_sha'),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const templates = pgTable('templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  sourceId: uuid('source_id').references(() => templateSources.id, { onDelete: 'set null' }),
  folderPath: text('folder_path').notNull(),
  name: text('name').notNull(),
  yamlContent: text('yaml_content').notNull(),
  commitSha: text('commit_sha'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const projectGroups = pgTable(
  'project_groups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    color: text('color').default('cyan'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('project_groups_user_name_uidx').on(table.createdBy, table.name)],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    repoUrl: text('repo_url').notNull(),
    defaultBranch: text('default_branch').notNull().default('main'),
    defaultTemplateId: uuid('default_template_id').references(() => templates.id, {
      onDelete: 'set null',
    }),
    defaultCredentialId: uuid('default_credential_id').references(() => credentials.id, {
      onDelete: 'set null',
    }),
    // Legacy: groups are personal and live in project_members.group_id; read only by the owner backfill
    groupId: uuid('group_id').references(() => projectGroups.id, {
      onDelete: 'set null',
    }),
    // Repo paths skipped at clone time (sparse-checkout); default for new scans of this project
    ignorePaths: jsonb('ignore_paths').$type<string[]>(),
    // Names used in DefectDojo and SonarQube, fixed at creation and independent of `name`.
    // Null = created before these columns existed; see the assign-external-identity script
    defectdojoProductName: text('defectdojo_product_name'),
    sonarProjectSlug: text('sonar_project_slug'),
    // Always a current owner or null; access is decided by project_members, never by this column
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('projects_user_repo_url_uidx').on(table.createdBy, table.repoUrl),
    uniqueIndex('projects_defectdojo_product_name_uidx').on(table.defectdojoProductName),
    uniqueIndex('projects_sonar_project_slug_uidx').on(table.sonarProjectSlug),
  ],
);

/** Who may use a project. Admins can use every project without a row here. */
export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<ProjectRole>().notNull(),
    // The member's own group for this project; other members do not see it
    groupId: uuid('group_id').references(() => projectGroups.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index('project_members_user_idx').on(table.userId),
  ],
);

/** Scanner secrets a project's scans receive. Nothing is injected unless it is listed here. */
export const projectScannerSecrets = pgTable(
  'project_scanner_secrets',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    credentialId: uuid('credential_id')
      .notNull()
      .references(() => credentials.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.credentialId] }),
    index('project_scanner_secrets_credential_idx').on(table.credentialId),
  ],
);

/** Users who may bind another user's scanner secret to their own projects. */
export const credentialShares = pgTable(
  'credential_shares',
  {
    credentialId: uuid('credential_id')
      .notNull()
      .references(() => credentials.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.credentialId, table.userId] }),
    index('credential_shares_user_idx').on(table.userId),
  ],
);

/** Recurring scans. Each run uses the access and secrets of `responsibleUserId`, checked every time. */
export const scanSchedules = pgTable(
  'scan_schedules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // Repository when the schedule was saved: a changed project URL must not receive the credential
    repoUrl: text('repo_url').notNull(),
    branch: text('branch').notNull(),
    templateId: uuid('template_id').references(() => templates.id, { onDelete: 'set null' }),
    credentialId: uuid('credential_id').references(() => credentials.id, { onDelete: 'set null' }),
    // Tell "none chosen" apart from "chosen, but deleted since"
    usesTemplate: boolean('uses_template').notNull().default(false),
    usesCredential: boolean('uses_credential').notNull().default(false),
    frequency: text('frequency').$type<ScheduleFrequency>().notNull(),
    // 0 = Sunday; only for weekly schedules
    weekday: integer('weekday'),
    // HH:MM in `timezone`
    timeOfDay: text('time_of_day').notNull(),
    timezone: text('timezone').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    pausedReason: text('paused_reason').$type<SchedulePausedReason>(),
    responsibleUserId: uuid('responsible_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('scan_schedules_project_idx').on(table.projectId),
    index('scan_schedules_next_run_idx').on(table.nextRunAt),
  ],
);

export const scans = pgTable('scans', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  repoUrl: text('repo_url').notNull(),
  branch: text('branch').notNull(),
  commitSha: text('commit_sha'),
  templateId: uuid('template_id').references(() => templates.id, { onDelete: 'set null' }),
  credentialId: uuid('credential_id').references(() => credentials.id, { onDelete: 'set null' }),
  // Pipeline YAML given for this scan only; takes precedence over the template and the repository
  yamlOverride: text('yaml_override'),
  mergedYaml: text('merged_yaml'),
  status: text('status').notNull().default('queued'),
  summaryCountsJson: jsonb('summary_counts_json').$type<ScanSummaryCounts>(),
  eolReportJson: jsonb('eol_report_json').$type<ScanEolReport>(),
  // Missing or misplaced project files (null = scanned before this check existed)
  readinessReportJson: jsonb('readiness_report_json').$type<ScanReadinessReport>(),
  defectdojoEngagementUrl: text('defectdojo_engagement_url'),
  sonarqubeUrl: text('sonarqube_url'),
  errorMessage: text('error_message'),
  // Repo paths skipped at clone time for this scan (null = clone everything)
  ignorePaths: jsonb('ignore_paths').$type<string[]>(),
  trigger: text('trigger').$type<ScanTrigger>().notNull().default('manual'),
  scheduleId: uuid('schedule_id').references(() => scanSchedules.id, { onDelete: 'set null' }),
  // Tool of every readable report, also when it found nothing (null = older scan)
  reportedTools: jsonb('reported_tools').$type<string[]>(),
  // Set for new scans and cleared once notifications are queued; false keeps old scans silent
  notifyPending: boolean('notify_pending').notNull().default(false),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const scanJobs = pgTable('scan_jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  scanId: uuid('scan_id')
    .notNull()
    .references(() => scans.id, { onDelete: 'cascade' }),
  stage: text('stage').notNull(),
  jobName: text('job_name').notNull(),
  jobOrder: integer('job_order').notNull().default(0),
  image: text('image').notNull(),
  status: text('status').notNull().default('pending'),
  exitCode: integer('exit_code'),
  logPath: text('log_path'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

export const scanFindings = pgTable('scan_findings', {
  id: uuid('id').defaultRandom().primaryKey(),
  scanId: uuid('scan_id')
    .notNull()
    .references(() => scans.id, { onDelete: 'cascade' }),
  tool: text('tool').notNull(),
  severity: text('severity').notNull(),
  title: text('title').notNull(),
  filePath: text('file_path'),
  line: integer('line'),
  ruleId: text('rule_id'),
  description: text('description'),
});

export const notificationChannels = pgTable(
  'notification_channels',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    type: text('type').$type<NotificationChannelType>().notNull(),
    name: text('name').notNull(),
    // Webhook addresses often contain a token: encrypted like credentials, only the host is shown
    encryptedUrl: text('encrypted_url'),
    urlHost: text('url_host'),
    recipients: jsonb('recipients').$type<string[]>(),
    events: jsonb('events').$type<NotificationEvent[]>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('notification_channels_project_idx').on(table.projectId)],
);

/** One row per channel and scan (scan_id is null for test messages). */
export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    channelId: uuid('channel_id')
      .notNull()
      .references(() => notificationChannels.id, { onDelete: 'cascade' }),
    scanId: uuid('scan_id').references(() => scans.id, { onDelete: 'cascade' }),
    events: jsonb('events').$type<NotificationEvent[]>().notNull(),
    status: text('status').$type<NotificationDeliveryStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('notification_deliveries_channel_scan_uidx').on(table.channelId, table.scanId),
    index('notification_deliveries_due_idx').on(table.status, table.nextAttemptAt),
  ],
);

export const systemPolicies = pgTable('system_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  key: text('key').notNull().unique().default('default'),
  imageAllowlist: jsonb('image_allowlist').$type<string[]>().notNull().default([]),
  egressAllowlist: jsonb('egress_allowlist').$type<string[]>().notNull().default([]),
  resourceLimits: jsonb('resource_limits').$type<ResourceLimitsConfig>().notNull().default({}),
  defectdojoConfig: jsonb('defectdojo_config').$type<DefectDojoConfig>().notNull().default({}),
  // Preselected for new scan schedules; existing schedules keep their own
  defaultTimezone: text('default_timezone').notNull().default(DEFAULT_TIMEZONE),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

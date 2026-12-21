import type { ParsedJob, ParsedPipeline, PolicyValidationResult, SecurityPolicy } from './types.js';

// eslint-disable-next-line no-control-regex
const UNSAFE_IMAGE_CHARS = /[\s\u0000-\u001f\u007f]/;

function escapeRegex(input: string): string {
  return input.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function matchesImagePattern(imageName: string, pattern: string): boolean {
  if (!imageName || UNSAFE_IMAGE_CHARS.test(imageName)) {
    return false;
  }
  // Wildcard `*` must not match `/`, preventing tag wildcards like `alpine:*`
  // from matching registry-spoofed references like `alpine:5000/attacker/evil`.
  const regexBody = pattern
    .split('*')
    .map((segment) => escapeRegex(segment))
    .join('[^/]*');
  const regex = new RegExp(`^${regexBody}$`);
  return regex.test(imageName);
}

function isImageAllowlisted(imageName: string, allowlist: string[]): boolean {
  return allowlist.some((pattern) => matchesImagePattern(imageName, pattern));
}

const DIND_PATTERN = /(^|[/:_-])dind($|[:_-])|docker:.*dind/i;

const PRIVILEGED_COMMAND_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: '--privileged flag', regex: /(?:^|\s)--privileged(?:\s|$|=)/i },
  { label: 'docker:dind reference', regex: /docker:[^\s]*dind/i },
  { label: 'Docker socket mount/access', regex: /\/var\/run\/docker\.sock/i },
  { label: 'nsenter privileged namespace escape', regex: /(?:^|\s)nsenter(?:\s|$)/i },
];

function detectPrivilegedVariableViolations(
  scopeLabel: string,
  variables: Record<string, string>,
): string[] {
  const violations: string[] = [];
  for (const [key, value] of Object.entries(variables)) {
    if (/privileged/i.test(key) && /^(true|1|yes)$/i.test(value.trim())) {
      violations.push(
        `${scopeLabel} enables privileged variable "${key}=${value}" while allowPrivileged is false`,
      );
    }
    if (DIND_PATTERN.test(value) || /\/var\/run\/docker\.sock/i.test(value)) {
      violations.push(
        `${scopeLabel} references privileged/DinD resource in variable "${key}" while allowPrivileged is false`,
      );
    }
  }
  return violations;
}

function detectPrivilegedViolations(job: ParsedJob): string[] {
  const violations: string[] = [];

  if (job.image && DIND_PATTERN.test(job.image.name)) {
    violations.push(
      `Job "${job.name}" uses privileged/DinD image "${job.image.name}" while allowPrivileged is false`,
    );
  }

  if (job.image?.entrypoint && job.image.entrypoint.length > 0) {
    const entrypointInputs = [...job.image.entrypoint, job.image.entrypoint.join(' ')];
    for (const pattern of PRIVILEGED_COMMAND_PATTERNS) {
      if (entrypointInputs.some((input) => pattern.regex.test(input))) {
        violations.push(
          `Job "${job.name}" image.entrypoint contains privileged pattern (${pattern.label}) while allowPrivileged is false`,
        );
      }
    }
  }

  if (job.services) {
    for (const service of job.services) {
      if (DIND_PATTERN.test(service)) {
        violations.push(
          `Job "${job.name}" references privileged/DinD service "${service}" while allowPrivileged is false`,
        );
      }
    }
  }

  const allCommands = [...job.beforeScript, ...job.script, ...job.afterScript];
  for (const cmd of allCommands) {
    for (const pattern of PRIVILEGED_COMMAND_PATTERNS) {
      if (pattern.regex.test(cmd)) {
        violations.push(
          `Job "${job.name}" contains privileged pattern (${pattern.label}) while allowPrivileged is false`,
        );
      }
    }
  }

  violations.push(...detectPrivilegedVariableViolations(`Job "${job.name}"`, job.variables));

  return violations;
}

export function validatePipelinePolicy(
  pipeline: ParsedPipeline,
  policy: SecurityPolicy,
): PolicyValidationResult {
  const violations: string[] = [];
  const allowPrivileged = policy.allowPrivileged === true;

  if (!allowPrivileged) {
    violations.push(
      ...detectPrivilegedVariableViolations('Pipeline global variables', pipeline.variables),
    );
  }

  for (const job of pipeline.jobs) {
    if (!job.image || !job.image.name.trim()) {
      violations.push(`Job "${job.name}" is missing a container image`);
    } else if (!isImageAllowlisted(job.image.name, policy.imageAllowlist)) {
      violations.push(
        `Job "${job.name}" uses image "${job.image.name}" which is not in the imageAllowlist`,
      );
    }

    if (job.timeoutSec !== undefined && job.timeoutSec > policy.maxJobTimeoutSec) {
      violations.push(
        `Job "${job.name}" timeout (${job.timeoutSec}s) exceeds maxJobTimeoutSec (${policy.maxJobTimeoutSec}s)`,
      );
    }

    if (!allowPrivileged) {
      violations.push(...detectPrivilegedViolations(job));
    }
  }

  return {
    allowed: violations.length === 0,
    violations,
  };
}

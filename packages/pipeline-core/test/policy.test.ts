import { describe, it, expect } from 'vitest';
import { parseGitLabCI } from '../src/parser.js';
import { validatePipelinePolicy } from '../src/policy.js';
import type { SecurityPolicy } from '../src/types.js';

describe('validatePipelinePolicy', () => {
  const basePolicy: SecurityPolicy = {
    imageAllowlist: [
      'returntocorp/semgrep:*',
      'aquasec/trivy:0.58.0',
      'alpine@sha256:abcdef123456',
    ],
    maxJobTimeoutSec: 900,
    allowPrivileged: false,
  };

  it('allows a compliant pipeline matching wildcard, exact tag, and digest allowlist entries', () => {
    const pipeline = parseGitLabCI(`
sast:
  image: returntocorp/semgrep:1.95.0
  timeout: 10m
  script:
    - semgrep --config auto

sca:
  image: aquasec/trivy:0.58.0
  timeout: 15m
  script:
    - trivy fs .

verify:
  image: alpine@sha256:abcdef123456
  script:
    - echo "ok"
`);

    const result = validatePipelinePolicy(pipeline, basePolicy);
    expect(result.allowed).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('rejects jobs with missing image', () => {
    const pipeline = parseGitLabCI(`
no_image_job:
  script:
    - echo "hello"
`);

    const result = validatePipelinePolicy(pipeline, basePolicy);
    expect(result.allowed).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatch(/no_image_job.*image/i);
  });

  it('rejects jobs whose image is not in imageAllowlist', () => {
    const pipeline = parseGitLabCI(`
untrusted_job:
  image: evil/miner:latest
  script:
    - echo "bad"
`);

    const result = validatePipelinePolicy(pipeline, basePolicy);
    expect(result.allowed).toBe(false);
    expect(result.violations.some((v) => /untrusted_job.*evil\/miner:latest/i.test(v))).toBe(true);
  });

  it('rejects jobs exceeding maxJobTimeoutSec', () => {
    const pipeline = parseGitLabCI(`
slow_job:
  image: returntocorp/semgrep:1.95.0
  timeout: 30m
  script:
    - semgrep --config auto
`);

    const result = validatePipelinePolicy(pipeline, basePolicy);
    expect(result.allowed).toBe(false);
    expect(result.violations.some((v) => /slow_job.*timeout/i.test(v))).toBe(true);
  });

  it('rejects docker:dind and privileged patterns when allowPrivileged is false', () => {
    const pipeline = parseGitLabCI(`
dind_image_job:
  image: docker:dind
  script:
    - docker ps

dind_service_job:
  image: returntocorp/semgrep:1.95.0
  services:
    - docker:24-dind
  script:
    - semgrep --config auto

priv_script_job:
  image: returntocorp/semgrep:1.95.0
  script:
    - docker run --privileged alpine sh
`);

    const result = validatePipelinePolicy(pipeline, {
      ...basePolicy,
      imageAllowlist: [...basePolicy.imageAllowlist, 'docker:dind'],
      allowPrivileged: false,
    });

    expect(result.allowed).toBe(false);
    expect(result.violations.some((v) => /dind_image_job.*privileged|dind/i.test(v))).toBe(true);
    expect(result.violations.some((v) => /dind_service_job.*privileged|dind/i.test(v))).toBe(true);
    expect(result.violations.some((v) => /priv_script_job.*privileged/i.test(v))).toBe(true);
  });

  it('allows docker:dind when allowPrivileged is true and image is allowlisted', () => {
    const pipeline = parseGitLabCI(`
dind_job:
  image: docker:dind
  script:
    - docker info
`);

    const result = validatePipelinePolicy(pipeline, {
      imageAllowlist: ['docker:dind'],
      maxJobTimeoutSec: 900,
      allowPrivileged: true,
    });

    expect(result.allowed).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('rejects privileged and DinD references in global pipeline variables when allowPrivileged is false', () => {
    const pipeline = parseGitLabCI(`
variables:
  DOCKER_PRIVILEGED: "true"
  DOCKER_HOST: "unix:///var/run/docker.sock"
  RUNNER_SERVICE: "docker:24-dind"

sast:
  image: returntocorp/semgrep:1.95.0
  script:
    - semgrep --config auto
`);

    const result = validatePipelinePolicy(pipeline, basePolicy);
    expect(result.allowed).toBe(false);
    expect(result.violations.some((v) => /DOCKER_PRIVILEGED/i.test(v))).toBe(true);
    expect(result.violations.some((v) => /DOCKER_HOST/i.test(v))).toBe(true);
    expect(result.violations.some((v) => /RUNNER_SERVICE/i.test(v))).toBe(true);
  });

  it('rejects privileged patterns inside image.entrypoint when allowPrivileged is false', () => {
    const pipeline = parseGitLabCI(`
nsenter_entrypoint:
  image:
    name: returntocorp/semgrep:1.95.0
    entrypoint: ["nsenter", "--target", "1", "--mount"]
  script:
    - echo "hi"

sock_entrypoint:
  image:
    name: returntocorp/semgrep:1.95.0
    entrypoint: ["/bin/sh", "-c", "cat /var/run/docker.sock"]
  script:
    - echo "hi"

flag_entrypoint:
  image:
    name: returntocorp/semgrep:1.95.0
    entrypoint: ["docker", "run", "--privileged", "alpine"]
  script:
    - echo "hi"
`);

    const result = validatePipelinePolicy(pipeline, basePolicy);
    expect(result.allowed).toBe(false);
    expect(result.violations.some((v) => /nsenter_entrypoint.*nsenter/i.test(v))).toBe(true);
    expect(result.violations.some((v) => /sock_entrypoint.*docker socket/i.test(v))).toBe(true);
    expect(result.violations.some((v) => /flag_entrypoint.*--privileged/i.test(v))).toBe(true);
  });

  it('prevents imageAllowlist wildcard from crossing registry slashes (e.g. alpine:* vs alpine:5000/attacker/evil)', () => {
    const policy: SecurityPolicy = {
      imageAllowlist: ['alpine:*', 'returntocorp/semgrep:*'],
      maxJobTimeoutSec: 900,
      allowPrivileged: false,
    };

    const evilPipeline = parseGitLabCI(`
registry_spoof:
  image: alpine:5000/attacker/evil
  script:
    - echo "spoof"

nested_slash:
  image: returntocorp/semgrep:1.0/attacker/evil
  script:
    - echo "spoof2"

space_in_image:
  image: "alpine:3.20 --privileged"
  script:
    - echo "space"
`);

    const evilResult = validatePipelinePolicy(evilPipeline, policy);
    expect(evilResult.allowed).toBe(false);
    expect(evilResult.violations.some((v) => /registry_spoof/i.test(v))).toBe(true);
    expect(evilResult.violations.some((v) => /nested_slash/i.test(v))).toBe(true);
    expect(evilResult.violations.some((v) => /space_in_image/i.test(v))).toBe(true);

    const goodPipeline = parseGitLabCI(`
ok_tag:
  image: alpine:3.20
  script:
    - echo "ok"

ok_digest:
  image: returntocorp/semgrep:1.95.0@sha256:abcdef123456
  script:
    - echo "ok"
`);

    const goodResult = validatePipelinePolicy(goodPipeline, policy);
    expect(goodResult.allowed).toBe(true);
    expect(goodResult.violations).toEqual([]);
  });
});

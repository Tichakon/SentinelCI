import { describe, expect, it } from 'vitest';
import { detectRepoEolFromFiles } from './eol.js';

describe('detectRepoEolFromFiles', () => {
  const fixedNow = new Date('2026-06-01T00:00:00Z');

  it('detects Node.js versions from package.json engines, .nvmrc, and .node-version', () => {
    const report = detectRepoEolFromFiles(
      [
        {
          path: 'package.json',
          content: JSON.stringify({
            name: 'demo',
            engines: { node: '>=18.0.0' },
          }),
        },
        { path: '.nvmrc', content: 'v16.20.2\n' },
        { path: '.node-version', content: '22.12.0\n' },
      ],
      { now: fixedNow, eosWarningDays: 180 },
    );

    const bySource = Object.fromEntries(report.items.map((item) => [item.sourcePath, item]));

    expect(bySource['package.json']).toMatchObject({
      ecosystem: 'nodejs',
      product: 'nodejs',
      detectedVersion: '>=18.0.0',
      cycle: '18',
      status: 'eol',
    });
    expect(bySource['.nvmrc']).toMatchObject({
      ecosystem: 'nodejs',
      product: 'nodejs',
      cycle: '16',
      status: 'eol',
    });
    expect(bySource['.node-version']).toMatchObject({
      ecosystem: 'nodejs',
      product: 'nodejs',
      cycle: '22',
      status: 'supported',
    });
  });

  it('classifies eos-soon when EOL date is within eosWarningDays (180 days)', () => {
    // Node.js 20 EOL is 2026-04-30; test with fixedNow = 2026-01-15 (~105 days before EOL)
    const report = detectRepoEolFromFiles(
      [{ path: '.nvmrc', content: '20\n' }],
      { now: new Date('2026-01-15T00:00:00Z'), eosWarningDays: 180 },
    );

    expect(report.items).toHaveLength(1);
    expect(report.items[0]).toMatchObject({
      product: 'nodejs',
      cycle: '20',
      status: 'eos-soon',
    });
    expect(report.counts.eosSoon).toBe(1);
    expect(report.counts.eol).toBe(0);
  });

  it('detects Python versions from pyproject.toml, .python-version, and runtime.txt', () => {
    const report = detectRepoEolFromFiles(
      [
        {
          path: 'pyproject.toml',
          content: `
[project]
name = "app"
requires-python = ">=3.8"
`,
        },
        { path: '.python-version', content: '3.9.18\n' },
        { path: 'runtime.txt', content: 'python-3.12.4\n' },
      ],
      { now: fixedNow, eosWarningDays: 180 },
    );

    const bySource = Object.fromEntries(report.items.map((item) => [item.sourcePath, item]));

    expect(bySource['pyproject.toml']).toMatchObject({
      ecosystem: 'python',
      product: 'python',
      cycle: '3.8',
      status: 'eol',
    });
    expect(bySource['.python-version']).toMatchObject({
      ecosystem: 'python',
      product: 'python',
      cycle: '3.9',
      status: 'eol',
    });
    expect(bySource['runtime.txt']).toMatchObject({
      ecosystem: 'python',
      product: 'python',
      cycle: '3.12',
      status: 'supported',
    });
  });

  it('detects Docker base images from Dockerfile and docker-compose.yml and ignores scratch/untagged', () => {
    const report = detectRepoEolFromFiles(
      [
        {
          path: 'Dockerfile',
          content: `
FROM node:18-alpine AS builder
WORKDIR /app
FROM alpine:3.16
FROM scratch
`,
        },
        {
          path: 'docker-compose.yml',
          content: `
services:
  db:
    image: postgres:13-alpine
  cache:
    image: redis:7-alpine
  custom:
    image: my-registry.local/internal-app:1.0.0
`,
        },
      ],
      { now: fixedNow, eosWarningDays: 180 },
    );

    expect(report.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ecosystem: 'docker',
          product: 'nodejs',
          cycle: '18',
          status: 'eol',
          sourcePath: 'Dockerfile',
        }),
        expect.objectContaining({
          ecosystem: 'docker',
          product: 'alpine',
          cycle: '3.16',
          status: 'eol',
          sourcePath: 'Dockerfile',
        }),
        expect.objectContaining({
          ecosystem: 'docker',
          product: 'postgresql',
          cycle: '13',
          status: 'eol',
          sourcePath: 'docker-compose.yml',
        }),
        expect.objectContaining({
          ecosystem: 'docker',
          product: 'redis',
          cycle: '7',
          sourcePath: 'docker-compose.yml',
        }),
      ]),
    );

    // scratch must be skipped
    expect(report.items.some((i) => i.product === 'scratch')).toBe(false);
    // unknown internal image should be marked unknown
    expect(
      report.items.some((i) => i.sourcePath === 'docker-compose.yml' && i.status === 'unknown'),
    ).toBe(true);
  });

  it('handles malformed package.json gracefully without throwing', () => {
    const report = detectRepoEolFromFiles(
      [{ path: 'package.json', content: '{ invalid json' }],
      { now: fixedNow },
    );
    expect(report.items).toEqual([]);
    expect(report.counts.total).toBe(0);
  });

  it('detects JS frameworks, Django, Go, PHP/Laravel, Java/Spring Boot, and Ruby/Rails', () => {
    const report = detectRepoEolFromFiles(
      [
        {
          path: 'package.json',
          content: JSON.stringify({
            dependencies: {
              react: '^18.2.0',
              vue: '^2.7.14',
              '@angular/core': '^15.2.0',
            },
          }),
        },
        { path: 'requirements.txt', content: 'Django==3.2.25\nrequests==2.31.0\n' },
        { path: 'go.mod', content: 'module example.com/app\n\ngo 1.20\n' },
        {
          path: 'composer.json',
          content: JSON.stringify({
            require: { php: '^7.4', 'laravel/framework': '^9.0' },
          }),
        },
        {
          path: 'pom.xml',
          content: `
<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>2.7.18</version>
  </parent>
  <properties><java.version>11</java.version></properties>
</project>`,
        },
        { path: 'Gemfile', content: `ruby "3.0.6"\ngem "rails", "~> 6.1.7"\n` },
      ],
      { now: fixedNow, eosWarningDays: 180 },
    );

    expect(report.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ecosystem: 'nodejs', product: 'vue', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'nodejs', product: 'angular', cycle: '15', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'python', product: 'django', cycle: '3.2', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'go', product: 'go', cycle: '1.20', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'php', product: 'php', cycle: '7.4', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'php', product: 'laravel', cycle: '9', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'java', product: 'spring-boot', cycle: '2.7', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'ruby', product: 'ruby', cycle: '3.0', status: 'eol' }),
        expect.objectContaining({ ecosystem: 'ruby', product: 'rails', cycle: '6.1', status: 'eol' }),
      ]),
    );
  });

  it('uses eos fallback when eol is null (React 15-18) and marks legacy Node 1-3 as eol', () => {
    const report = detectRepoEolFromFiles(
      [
        {
          path: 'package.json',
          content: JSON.stringify({
            engines: { node: '2.5.0' },
            dependencies: { react: '^18.2.0' },
          }),
        },
        {
          path: 'legacy/package.json',
          content: JSON.stringify({
            dependencies: { react: '^19.0.0' },
          }),
        },
      ],
      { now: fixedNow, eosWarningDays: 180 },
    );

    const react18 = report.items.find(
      (i) => i.product === 'react' && i.sourcePath === 'package.json',
    );
    const react19 = report.items.find(
      (i) => i.product === 'react' && i.sourcePath === 'legacy/package.json',
    );
    const node2 = report.items.find((i) => i.product === 'nodejs');

    expect(react18).toMatchObject({
      cycle: '18',
      status: 'eol',
      eosDate: '2024-12-05',
    });
    expect(react19).toMatchObject({
      cycle: '19',
      status: 'supported',
    });
    expect(node2).toMatchObject({
      cycle: '2',
      status: 'eol',
    });
  });

  it('does not crash on prototype keys like FROM constructor:1.0 and extracts Docker tag version accurately', () => {
    const report = detectRepoEolFromFiles(
      [
        {
          path: 'Dockerfile',
          content: `
FROM constructor:1.0
FROM toString:2.0
FROM node:alpine3.19
FROM node:20-alpine3.19
`,
        },
      ],
      { now: new Date('2026-01-15T00:00:00Z'), eosWarningDays: 180 },
    );

    const ctorItem = report.items.find((i) => i.detectedVersion === 'constructor:1.0');
    const nodeAlpineNoVer = report.items.find((i) => i.detectedVersion === 'node:alpine3.19');
    const node20Alpine = report.items.find((i) => i.detectedVersion === 'node:20-alpine3.19');

    expect(ctorItem).toMatchObject({
      product: 'constructor',
      status: 'unknown',
    });
    // Tag "alpine3.19" has no leading Node.js version, so it must NOT match Node 3
    expect(nodeAlpineNoVer).toMatchObject({
      product: 'nodejs',
      cycle: null,
      status: 'unknown',
    });
    // Tag "20-alpine3.19" must extract cycle "20", not "3.19"
    expect(node20Alpine).toMatchObject({
      product: 'nodejs',
      cycle: '20',
      status: 'eos-soon',
    });
  });
});

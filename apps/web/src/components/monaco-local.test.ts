import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const monacoRoot = join(dirname(require.resolve('monaco-editor')), '../..');

describe('self-hosted Monaco', () => {
  it('still imports dompurify by the path next.config.ts replaces', () => {
    const source = readFileSync(join(monacoRoot, 'esm/vs/base/browser/domSanitize.js'), 'utf8');
    expect(source).toContain("from './dompurify/dompurify.js'");
    const config = readFileSync(new URL('../../next.config.ts', import.meta.url), 'utf8');
    expect(config).toContain("/^\\.\\/dompurify\\/dompurify\\.js$/, 'dompurify'");
  });

  it('replaces it with a dompurify newer than the vulnerable 3.4.18', () => {
    const entry = require.resolve('dompurify', { paths: [monacoRoot] });
    const { version } = JSON.parse(readFileSync(join(dirname(entry), '../package.json'), 'utf8'));
    const [major, minor, patch] = version.split('.').map(Number);
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThan(3_004_018);
  });
});

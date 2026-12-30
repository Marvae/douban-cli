import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

/** Only the test's own freshly created directory is eligible for cleanup. */
export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'douban-test-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

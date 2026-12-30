import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const network = new URL('./test-network.mjs', import.meta.url).href;
// The welcome command can read or migrate legacy account files, too.
const home = resolve(tmpdir(), `douban-test-${randomUUID()}`);

export const pause = () => wait(20_000);

export function runCli(args, { input = '', liveRequests = 0 } = {}) {
  const result = spawnSync(process.execPath, ['--import', network, cli, ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home, DOUBAN_CLI_HOME: home, DOUBAN_TEST_LIVE: String(liveRequests) },
    input, encoding: 'utf8', timeout: 45_000 * Math.max(1, liveRequests)
  });
  if (result.error) throw result.error;
  return result;
}

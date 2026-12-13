// Запускает все тесты из test/*.test.js через node --test (одинаково в Node 20/22 и в Windows).
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const files = readdirSync('test').filter((n) => n.endsWith('.test.js')).map((n) => join('test', n));
if (files.length === 0) {
  process.stderr.write('Тесты не найдены\n');
  process.exit(1);
}
const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(run.status ?? 1);

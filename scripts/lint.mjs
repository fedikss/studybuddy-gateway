import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const roots = ['src', 'shared', 'test', 'scripts'].filter((r) => existsSync(r));

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

let failed = false;
const files = roots.flatMap(walk).filter((f) => /\.(js|mjs)$/.test(f));

for (const file of files) {
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) {
    failed = true;
    process.stderr.write(`${file}: синтаксическая ошибка\n${check.stderr}\n`);
  }
  const text = readFileSync(file, 'utf8');
  if (/^(src|shared)[\\/]/.test(file) && /console\.log\(/.test(text)) {
    failed = true;
    process.stderr.write(`${file}: console.log запрещён в src/\n`);
  }
  if (/\t/.test(text)) {
    failed = true;
    process.stderr.write(`${file}: используйте пробелы вместо табуляции\n`);
  }
}

process.stdout.write(`Проверено файлов: ${files.length}\n`);
process.exit(failed ? 1 : 0);

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('./server');

if (process.env.NODE_ENV === 'production' && !process.env.INTERNAL_KEY) {
  process.stderr.write('В production нужно задать INTERNAL_KEY\n');
  process.exit(1);
}

const port = Number(process.env.PORT || 3000);
// Собранный фронтенд (если есть): позволяет запускать всё без отдельного веб-сервера
const candidates = [process.env.STATIC_DIR, path.join(__dirname, '..', 'public')].filter(Boolean);
const staticDir = candidates.find((d) => fs.existsSync(path.join(d, 'index.html')));

createServer({ staticDir }).listen(port, () => {
  process.stdout.write(`gateway слушает порт ${port}${staticDir ? ` (фронтенд: ${staticDir})` : ''}\n`);
});

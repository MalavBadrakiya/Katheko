import { access, cp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const website = fileURLToPath(new URL('./', import.meta.url));
const web = resolve(website, '..');
const demo = process.argv.includes('--demo');
const target = process.argv.slice(2).find(value => value !== '--demo');
const output = resolve(target || join(website, 'dist'));
if (demo && !target) throw new Error('Give the demo a separate output directory.');
if (demo && await access(join(output, 'app', 'config.js')).then(() => true, () => false)) {
  throw new Error('The demo output directory contains a production configuration. Use a new directory.');
}
await mkdir(join(output, 'app', 'assets'), { recursive: true });
for (const name of ['index.html', '404.html', 'site.css', '_headers', '_redirects']) {
  await copyFile(join(website, name), join(output, name));
}
for (const route of ['pricing', 'download']) {
  await cp(join(website, route), join(output, route), { recursive: true });
}
for (const name of ['index.html', 'config.js', 'v2.js', 'v2-core.js', 'v2.css', 'manifest.json',
  'service-worker.js', 'personal-support.html', 'personal-support.css', 'personal-support-payment.html']) {
  if (!demo || !['config.js', 'index.html', 'service-worker.js'].includes(name)) {
    await copyFile(join(web, name), join(output, 'app', name));
  }
}
for (const name of ['katheko-wordmark.svg', 'katheko-logo.png', 'katheko-icon-192.png', 'katheko-icon-512.png']) {
  await copyFile(join(web, 'assets', name), join(output, 'app', 'assets', name));
}
await cp(join(web, 'tutorial'), join(output, 'app', 'tutorial'), { recursive: true });
if (demo) {
  await copyFile(join(web, 'preview-v2.html'), join(output, 'app', 'index.html'));
  await writeFile(join(output, '_headers'), '/*\n  X-Robots-Tag: noindex\n');
}

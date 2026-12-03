import { mkdir, writeFile } from 'node:fs/promises';
const directory = new URL('../tests/fixtures/oj/', import.meta.url);
await mkdir(directory, { recursive: true });
for (const [name, url] of [
  ['atcoder-abc100-a.html', 'https://atcoder.jp/contests/abc100/tasks/abc100_a?lang=en'],
]) {
  const response = await fetch(url, { signal: AbortSignal.timeout(25000), headers: { 'User-Agent': 'mini-pi-agent/0.1 (problem parser development)' } });
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const html = await response.text();
  await writeFile(new URL(name, directory), html);
  console.log(`${name}: ${Buffer.byteLength(html)} bytes`);
}
console.log('Codeforces uses the explicitly synthetic codeforces-structure.html fixture; live fetching returned HTTP 403 during development.');

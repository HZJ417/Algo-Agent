import { validateSolution } from '../src/competitive/runner/index.ts';
import { importProblem } from '../src/competitive/oj/index.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(root, '.tools', 'smoke-'));
try {
  const problem = await importProblem(path.join(root, 'examples/problems/a-plus-b.md'));
  const report = await validateSolution('#include <iostream>\nint main(){ long long a,b;std::cin>>a>>b;std::cout<<a+b; }', problem, directory, { mode: 'native' });
  if (report.status !== 'sample_passed') throw new Error(JSON.stringify(report));
  console.log('Local C++17 compile/run smoke test passed.');
} finally { await rm(directory, { recursive: true, force: true }); }

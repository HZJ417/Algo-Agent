import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { importProblem } from "../src/competitive/oj/index.ts";
import { probeRunners } from "../src/competitive/runner/index.ts";
import { stressRun, generateSumCases } from "../src/competitive/stress.ts";

test("seeded differential inputs are reproducible and bounded", () => {
  assert.deepEqual(generateSumCases(42, 5), generateSumCases(42, 5));
  assert.notDeepEqual(generateSumCases(43, 5), generateSumCases(42, 5));
  assert.throws(() => generateSumCases(1, 0));
  assert.throws(() => generateSumCases(-1, 10));
});

const probes = await probeRunners();
test("differential testing captures actual reference outputs and saves a counterexample", { skip: !probes.native.available, timeout: 60000 }, async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "stress-tests-"));
  try {
    const problem = await importProblem(fileURLToPath(new URL("../examples/problems/a-plus-b.md", import.meta.url)));
    const run = path.join(workspace, "runs", "test-run");
    await mkdir(run, { recursive: true });
    await writeFile(path.join(run, "problem.json"), JSON.stringify(problem));
    const reference = fileURLToPath(new URL("../examples/reference/sum.cpp", import.meta.url));
    await writeFile(path.join(run, "main.cpp"), await readFile(reference, "utf8"));
    const good = await stressRun(workspace, "test-run", reference, { mode: "native", cases: 5, seed: 42 });
    assert.equal(good.report.status, "differential_passed");
    assert.equal(good.report.reference.status, "reference_executed");
    assert.equal(good.report.reference.samples.length, 5);
    await writeFile(path.join(run, "main.cpp"), "#include <iostream>\nint main(){std::cout<<0;}\n");
    const bad = await stressRun(workspace, "test-run", reference, { mode: "native", cases: 5, seed: 42 });
    assert.equal(bad.report.status, "differential_failed");
    assert.ok(bad.report.counterexample);
    assert.equal(bad.report.counterexample?.actual, "0");
    assert.equal(JSON.parse(await readFile(path.join(bad.directory, "inputs.json"), "utf8")).seed, 42);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

import path from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { problemSchema } from "./types.ts";
import { validateSolution } from "./runner/index.ts";
import type { RunnerOptions } from "./runner/types.ts";
import { writeJson } from "./artifact-store.ts";
import { z } from "zod";

export function generateSumCases(seed: number, count: number): string[] {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isSafeInteger(count) || count < 1 || count > 1000) throw new Error("seed 必须是 uint32，cases 必须是 1～1000");
  let state = seed >>> 0;
  const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state; };
  return Array.from({ length: count }, () => `${next() % 2001 - 1000} ${next() % 2001 - 1000}\n`);
}

export async function stressRun(workspace: string, runId: string, referenceFile: string, options: RunnerOptions & {
  seed?: number; cases?: number; inputsFile?: string;
} = {}) {
  options = { ...options, signal: AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(300000)]) };
  if (!/^[a-z0-9_-]+$/i.test(runId)) throw new Error("run-id 无效");
  const runDirectory = path.resolve(workspace, "runs", runId);
  const problem = problemSchema.parse(JSON.parse(await readFile(path.join(runDirectory, "problem.json"), "utf8")));
  const seed = options.seed ?? 1;
  const inputs = options.inputsFile ? z.array(z.string().max(100000)).min(1).max(1000).parse(JSON.parse(await readFile(options.inputsFile, "utf8"))) : generateSumCases(seed, options.cases ?? 30);
  if (inputs.reduce((size, input) => size + input.length, 0) > 2_000_000) throw new Error("对拍输入超过 2MB");
  const directory = path.join(runDirectory, "stress", `${Date.now()}-${randomUUID()}`);
  await writeJson(path.join(directory, "inputs.json"), { seed: options.inputsFile ? null : seed, inputs });
  const referenceCode = await readFile(referenceFile, "utf8");
  const candidateCode = await readFile(path.join(runDirectory, "main.cpp"), "utf8");
  const generatedProblem = { ...problem, samples: inputs.map(input => ({ input, output: "" })) };
  const reference = await validateSolution(referenceCode, generatedProblem, path.join(directory, "reference"), { ...options, captureOutputs: true });
  let candidate;
  if (reference.status === "reference_executed") {
    generatedProblem.samples = inputs.map((input, index) => ({ input, output: reference.samples[index]!.process.stdout }));
    candidate = await validateSolution(candidateCode, generatedProblem, path.join(directory, "candidate"), { ...options, captureOutputs: false });
  }
  const mismatch = candidate?.samples.find(sample => sample.status !== "sample_passed");
  const report = { runId, status: candidate?.status === "sample_passed" ? "differential_passed" : candidate ? "differential_failed" : "reference_unavailable",
    seed: options.inputsFile ? null : seed, generator: options.inputsFile ? path.resolve(options.inputsFile) : "sum-pair-v1", cases: inputs.length,
    reference, candidate, counterexample: mismatch ? { input: inputs[mismatch.index - 1], expected: mismatch.expected, actual: mismatch.process.stdout, status: mismatch.status } : null,
    note: "对拍结果以所提供参考程序为准；参考程序也可能错误，通过对拍不等于 AC" };
  await writeJson(path.join(directory, "report.json"), report);
  return { directory, report };
}

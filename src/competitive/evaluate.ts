import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { fetchProblem, importProblem } from "./oj/index.ts";
import { solveProblem } from "./workflow.ts";
import type { SolveOptions } from "./workflow.ts";
import { writeJson } from "./artifact-store.ts";
import { errorMessage } from "../types.ts";

const datasetSchema = z.object({
  name: z.string().min(1),
  problems: z.array(z.object({ id: z.string().min(1), category: z.string().optional(), ref: z.string().optional(), file: z.string().optional() })
    .refine(p => Boolean(p.ref) !== Boolean(p.file), "每条题目需要一个 ref 或 file")).min(1).max(100),
});
export interface EvaluationItem {
  id: string; category?: string; fetched: boolean; generated: boolean; compiled: boolean; samplePassed: boolean;
  status: string; error?: string; runId?: string; problemHash?: string; directory?: string;
  calls: number; totalTokens: number; usageComplete: boolean; durationMs: number;
}

export function evaluationMetrics(items: EvaluationItem[], requested: number) {
  const fetched = items.filter(i => i.fetched).length, generated = items.filter(i => i.generated).length;
  const compiled = items.filter(i => i.compiled).length, samplePassed = items.filter(i => i.samplePassed).length;
  const rate = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;
  return { requested, completed: items.length, fetched, generated, compiled, samplePassed,
    fetchRate: rate(fetched, requested), generationRate: rate(generated, fetched),
    compileRate: rate(compiled, generated), samplePassRate: rate(samplePassed, generated),
    overallSamplePassRate: rate(samplePassed, requested), calls: items.reduce((n, i) => n + i.calls, 0),
    totalTokens: items.reduce((n, i) => n + i.totalTokens, 0), usageComplete: items.every(i => i.usageComplete),
    note: "样例通过率不是 OJ AC 率；分母为 0 的比例为 null" };
}

export async function evaluateDataset(file: string, options: Omit<SolveOptions, "onProgress"> & {
  maxBatchCalls?: number; maxBatchTokens?: number; onProgress?: (message: string) => void;
}) {
  const data = datasetSchema.parse(JSON.parse(await readFile(file, "utf8")));
  if (new Set(data.problems.map(p => p.id)).size !== data.problems.length) throw new Error("评测题集 id 必须唯一");
  const evaluationId = `${new Date().toISOString().replace(/[:.]/g, "-")}_${randomUUID()}`;
  const directory = path.resolve(options.workspace, "evaluations", evaluationId);
  const items: EvaluationItem[] = [];
  const maxBatchCalls = options.maxBatchCalls ?? 60, maxBatchTokens = options.maxBatchTokens ?? 500000;
  if (![maxBatchCalls, maxBatchTokens].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error("批量预算必须是正整数");
  const report = { schemaVersion: 1, evaluationId, dataset: data.name, datasetFile: path.resolve(file), model: options.model,
    startedAt: new Date().toISOString(), finishedAt: null as string | null, status: "running",
    budget: { maxBatchCalls, maxBatchTokens }, items, metrics: evaluationMetrics(items, data.problems.length) };
  await writeJson(path.join(directory, "dataset.json"), data);
  const save = async () => { report.metrics = evaluationMetrics(items, data.problems.length); await writeJson(path.join(directory, "report.json"), report); };
  await save();
  try {
    for (const task of data.problems) {
      const started = Date.now();
      const item: EvaluationItem = { id: task.id, category: task.category, fetched: false, generated: false, compiled: false, samplePassed: false,
        status: "pending", calls: 0, totalTokens: 0, usageComplete: true, durationMs: 0 };
      const totals = evaluationMetrics(items, data.problems.length);
      const remaining = maxBatchCalls - totals.calls;
      if (options.signal?.aborted || remaining <= 0 || totals.totalTokens >= maxBatchTokens) {
        item.status = options.signal?.aborted ? "cancelled" : "budget_skipped"; items.push(item); await save(); continue;
      }
      options.onProgress?.(`评测 ${task.id}（${items.length + 1}/${data.problems.length}）`);
      try {
        const problem = task.file ? await importProblem(path.resolve(path.dirname(file), task.file)) :
          (await fetchProblem(task.ref!, { workspace: options.workspace, signal: options.signal })).problem;
        item.fetched = true; item.problemHash = problem.source.contentHash;
        const result = await solveProblem(problem, { ...options, maxCalls: Math.min(options.maxCalls ?? 6, remaining),
          maxTotalTokens: Math.min(options.maxTotalTokens ?? 64000, maxBatchTokens - totals.totalTokens),
          provider: context => {
            item.runId = context.runId;
            const underlying = options.provider(context);
            return { async complete(messages, tools, signal) {
              item.calls++;
              const completion = await underlying.complete(messages, tools, signal);
              if (completion.usage) item.totalTokens += completion.usage.total_tokens;
              else item.usageComplete = false;
              return completion;
            } };
          },
        });
        item.directory = result.directory; item.generated = true; item.status = result.validation;
        item.compiled = result.report?.compile?.status === "finished" && result.report.compile.exitCode === 0;
        item.samplePassed = result.validation === "sample_passed";
      } catch (error) {
        item.status = "error"; item.error = errorMessage(error);
        if (item.calls) item.usageComplete = false;
        // A later repair can exhaust its budget after an earlier candidate was saved.
        // Count that valid generation separately from the failed overall workflow.
        if (item.runId) {
          item.directory = path.resolve(options.workspace, "runs", item.runId);
          try {
            const manifest = JSON.parse(await readFile(path.join(item.directory, "manifest.json"), "utf8"));
            const savedReport = JSON.parse(await readFile(path.join(item.directory, "report.json"), "utf8"));
            item.generated = manifest.candidates > 0;
            item.compiled = savedReport.validationReport?.compile?.status === "finished" && savedReport.validationReport.compile.exitCode === 0;
            item.samplePassed = savedReport.validation === "sample_passed";
          } catch { /* Keep the original workflow failure; artifacts may be incomplete. */ }
        }
      }
      item.durationMs = Date.now() - started; items.push(item); await save();
    }
    report.status = options.signal?.aborted ? "cancelled" : "completed";
  } catch (error) { report.status = "error"; throw error; }
  finally { report.finishedAt = new Date().toISOString(); await save(); }
  return { evaluationId, directory, report };
}

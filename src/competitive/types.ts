import { z } from "zod";

export interface ProblemRef {
  oj: "codeforces" | "atcoder" | "luogu";
  problemId: string;
  contestId: string;
  key: string;
  url: string;
}

const text = z.string().trim().min(1).max(200000);
export const problemSchema = z.object({
  schemaVersion: z.literal(1),
  key: z.string().regex(/^[a-z0-9:_-]+$/i),
  source: z.object({
    oj: z.enum(["codeforces", "atcoder", "luogu", "local"]), url: z.string(), fetchedAt: z.string(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/), parserVersion: z.string().min(1),
  }),
  title: text, statementMarkdown: text, inputMarkdown: text, outputMarkdown: text,
  constraintsMarkdown: text,
  samples: z.array(z.object({ input: z.string(), output: z.string(), explanation: z.string().optional() })).max(200),
  timeLimitMs: z.number().positive().nullable(), memoryLimitMb: z.number().positive().nullable(),
  language: z.string(), kind: z.enum(["standard", "interactive", "output-only", "unknown"]),
  checker: z.enum(["exact", "tokens", "float", "special", "unknown"]),
  assets: z.array(z.object({ url: z.string(), alt: z.string().optional() })), warnings: z.array(z.string()),
});
export type Problem = z.infer<typeof problemSchema>;

export const solutionSchema = z.object({
  summary: text, approach: text, correctness: text,
  timeComplexity: text, spaceComplexity: text, notes: text,
  language: z.literal("cpp17"), code: z.string().trim().min(20).max(200000),
}).strict();
export type Solution = z.infer<typeof solutionSchema>;

export function solutionMarkdown(solution: Solution): string {
  return `# 题解\n\n## 题意\n\n${solution.summary}\n\n## 算法思路\n\n${solution.approach}\n\n## 正确性论证\n\n${solution.correctness}\n\n## 复杂度\n\n时间：${solution.timeComplexity}\n\n空间：${solution.spaceComplexity}\n\n## 实现注意事项\n\n${solution.notes}\n\n## C++17 代码\n\n\`\`\`cpp\n${solution.code}\n\`\`\`\n`;
}

export function problemMarkdown(problem: Problem): string {
  const samples = problem.samples.map((sample, index) => `## Sample Input ${index + 1}\n\n\`\`\`text\n${sample.input}\n\`\`\`\n\n## Sample Output ${index + 1}\n\n\`\`\`text\n${sample.output}\n\`\`\``).join("\n\n");
  return `# ${problem.title}\n\n来源：${problem.source.url}\n\n## 题目描述\n\n${problem.statementMarkdown}\n\n## 输入格式\n\n${problem.inputMarkdown}\n\n## 输出格式\n\n${problem.outputMarkdown}\n\n## 数据范围\n\n${problem.constraintsMarkdown}\n\n${samples}\n`;
}

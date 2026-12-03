import { load } from "cheerio";
import { z } from "zod";
import { problemSchema } from "../types.ts";
import type { Problem, ProblemRef } from "../types.ts";
import { createHash } from "node:crypto";

const contentSchema = z.object({
  name: z.string().optional(), background: z.string().optional(), description: z.string().min(1),
  formatI: z.string(), formatO: z.string().trim().min(1), hint: z.string().optional(), locale: z.string().optional(),
});
const rawSchema = z.object({
  pid: z.string(), name: z.string(), content: contentSchema.optional(), contenu: contentSchema.optional(),
  samples: z.array(z.tuple([z.string(), z.string()])),
  limits: z.object({ time: z.array(z.number().positive()), memory: z.array(z.number().positive()) }),
});

export function parseLuogu(html: string, ref: ProblemRef, parserVersion: string): Problem {
  const $ = load(html);
  let data: unknown;
  try {
    const context = $("script#lentille-context[type='application/json']").text();
    if (context) data = JSON.parse(context).data?.problem;
    else {
      // Compatibility with older public pages; never execute scripts or use eval.
      const encoded = html.match(/JSON\.parse\(decodeURIComponent\((['"])(.*?)\1\)\)/s)?.[2];
      if (encoded) data = JSON.parse(decodeURIComponent(encoded)).currentData?.problem;
    }
  } catch { throw new Error("洛谷页面结构化数据解析失败，可刷新或使用 --file 导入"); }
  const parsed = rawSchema.safeParse(data);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.join(".") || "problem"))].join("、");
    throw new Error(`洛谷未找到完整公开题面数据，字段校验失败：${fields}。这是解析/数据问题，不能据此判断题目不存在或需要登录；可用 --file 导入`);
  }
  const p = parsed.data;
  if (p.pid.toUpperCase() !== ref.problemId) throw new Error("洛谷返回的题号与请求不一致");
  const c = p.content ?? p.contenu;
  if (!c) throw new Error("洛谷题目内容为空");
  // Executable fill-in tasks have no input; these are not output-file submissions.
  const input = c.formatI.trim();
  const fixedAnswer = !input && /结果填空|答案填空|填空题|无需输入|没有输入|无输入/i.test(`${c.description}\n${c.formatO}`);
  if (!input && !fixedAnswer) throw new Error("洛谷输入格式为空，且题面未明确说明无输入或结果填空，无法确认题面完整性；请核对原题或用 --file 导入");
  const hint = c.hint?.trim() ?? "";
  // Some statements put constraints in description rather than hint: preserve both.
  const constraints = hint || c.description;
  const statement = [c.background, c.description].filter(Boolean).join("\n\n");
  const allText = `${p.name}\n${statement}\n${hint}`;
  const assets: Problem["assets"] = [];
  for (const match of allText.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g)) assets.push({ url: match[2]!, alt: match[1]! });
  const warnings: string[] = [];
  if (fixedAnswer) warnings.push("本题为无输入的结果填空题，需生成程序输出计算结果；空输入格式是原题内容，不是抓取失败");
  if (!hint) warnings.push("原题未提供独立说明/提示，完整约束与常量保留在题目描述中，不另行补造数据范围");
  if (!p.samples.length) warnings.push("题面未提供样例，不能报告样例通过");
  if (assets.length) warnings.push("题面含图片，当前未启用视觉识别");
  if (new Set(p.limits.time).size > 1 || new Set(p.limits.memory).size > 1) warnings.push("原题存在多组资源限制，报告保留最大值；本地限制可单独配置");
  return problemSchema.parse({
    schemaVersion: 1, key: ref.key,
    source: { oj: "luogu", url: ref.url, fetchedAt: new Date().toISOString(), parserVersion, contentHash: createHash("sha256").update(html).digest("hex") },
    title: `${p.pid} ${p.name}`, statementMarkdown: statement,
    inputMarkdown: input || "本题无输入（原页面输入格式为空；题面明确要求结果填空）。", outputMarkdown: c.formatO, constraintsMarkdown: constraints,
    samples: p.samples.map(([input, output]) => ({ input, output })),
    timeLimitMs: p.limits.time.length ? Math.max(...p.limits.time) : null,
    memoryLimitMb: p.limits.memory.length ? Math.max(...p.limits.memory) / 1024 : null,
    language: c.locale ?? "zh-CN", kind: /交互题|interactive/i.test(allText) ? "interactive" : /输出答案题|output.only/i.test(allText) ? "output-only" : "standard",
    checker: /绝对误差|相对误差|absolute.*error|relative.*error/i.test(allText) ? "float" : /special judge|特殊判题|多组合法|任意.*方案/i.test(allText) ? "special" : "unknown",
    assets, warnings,
  });
}

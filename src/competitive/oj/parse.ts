import { createHash } from "node:crypto";
import { load } from "cheerio";
import TurndownService from "turndown";
import { problemSchema } from "../types.ts";
import type { Problem, ProblemRef } from "../types.ts";
import { parseLuogu } from "./luogu.ts";

export const PARSER_VERSION = "3";
export const hash = (content: string): string => createHash("sha256").update(content).digest("hex");

export function markdown(html: string): string {
  const $ = load(html, {}, false);
  const formulas: string[] = [];
  const placeholder = (formula: string) => {
    const marker = `MATHPLACEHOLDER${formulas.length}END`;
    formulas.push(formula);
    return marker;
  };
  $(".katex").each((_, node) => {
    const tex = $(node).find("annotation[encoding='application/x-tex']").first();
    if (tex.length) $(node).replaceWith(placeholder(tex.text()));
  });
  $("script[type^='math/tex'], var").each((_, node) => { $(node).replaceWith(placeholder($(node).text())); });
  $("script, style, .katex-html, annotation").remove();
  const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  service.addRule("super-sub", {
    filter: ["sup", "sub"], replacement: (content, node) => node.nodeName === "SUP" ? `^{${content}}` : `_{${content}}`,
  });
  service.addRule("table", { filter: "table", replacement: (_content, node) => `\n\n${node.outerHTML}\n\n` });
  return service.turndown($.html()).replace(/MATHPLACEHOLDER(\d+)END/g, (_, index: string) => `$${formulas[Number(index)]}$`).replace(/\$\$\$/g, "$").trim();
}

export function parseProblem(html: string, ref: ProblemRef): Problem {
  if (ref.oj === "luogu") return parseLuogu(html, ref, PARSER_VERSION);
  const $ = load(html);
  const warnings: string[] = [];
  let title = "", statement = "", input = "", output = "", constraints = "", language = "en";
  const samples: Problem["samples"] = [];
  let content;
  if (ref.oj === "atcoder") {
    const root = $("#task-statement");
    if (!root.length) throw new Error("AtCoder 未找到题面，可能需要登录或页面结构变化");
    content = root.find(".lang-en").first();
    if (!content.length) { content = root.find(".lang-ja").first(); language = "ja"; }
    if (!content.length) { content = root; language = /問題文/.test(root.find("h3").text()) ? "ja" : "unknown"; }
    title = $("#main-container .h2").first().clone().children().remove().end().text().trim();
    if (!title) title = $("title").text().trim();
    const ins = new Map<string, string>(), outs = new Map<string, string>(), explanations = new Map<string, string>();
    content.find("h3").each((_, header) => {
      // Old tasks put h3 beside section; modern tasks put it inside section.
      const element = $(header).parent();
      const heading = $(header).text().trim();
      const body = element.clone(); body.find("h3").first().remove();
      const md = markdown(body.html() ?? "");
      if (/^(Problem Statement|問題文)$/i.test(heading)) statement = md;
      else if (/^(Input|入力)$/i.test(heading)) input = md;
      else if (/^(Output|出力)$/i.test(heading)) output = md;
      else if (/^(Constraints|制約)$/i.test(heading)) constraints = md;
      else {
        const inMatch = heading.match(/^(?:Sample Input|入力例)\s*(\d+)$/i);
        const outMatch = heading.match(/^(?:Sample Output|出力例)\s*(\d+)$/i);
        if (inMatch || outMatch) {
          const pre = element.find("pre").first();
          if (!pre.length) throw new Error(`样例缺少 pre：${heading}`);
          (inMatch ? ins : outs).set((inMatch ?? outMatch)![1]!, pre.text().replace(/\r\n/g, "\n"));
          if (outMatch) {
            body.find("pre").first().remove();
            const explanation = markdown(body.html() ?? "");
            if (explanation) explanations.set(outMatch[1]!, explanation);
          }
        }
      }
    });
    if (ins.size !== outs.size || [...ins.keys()].some(key => !outs.has(key))) throw new Error("AtCoder 样例输入输出未配对");
    for (const [key, value] of ins) samples.push({ input: value, output: outs.get(key)!, explanation: explanations.get(key) });
    if (!constraints && /[≤≦<>]|\\le|\\ge|between|以上|以下/i.test(input)) {
      constraints = input;
      warnings.push("旧题没有单独的 Constraints 章节，数据范围保留自输入说明");
    }
  } else {
    content = $(".problem-statement").first();
    if (!content.length) throw new Error("Codeforces 未找到题面，可能被访问限制或页面结构变化");
    title = content.find(".header .title").first().text().trim();
    input = markdown(content.find(".input-specification").html() ?? "");
    output = markdown(content.find(".output-specification").html() ?? "");
    const body = content.clone();
    body.children(".header, .input-specification, .output-specification, .sample-tests").remove();
    statement = markdown(body.html() ?? "");
    // CF usually puts constraints directly in the Input section; preserve that section in full.
    constraints = input;
    const ins = content.find(".sample-test .input pre");
    const outs = content.find(".sample-test .output pre");
    if (ins.length !== outs.length) throw new Error("Codeforces 样例输入输出未配对");
    const preText = (node: Parameters<typeof $>[0]): string => {
      const pre = $(node).clone();
      pre.find("br").replaceWith("\n");
      pre.find(".test-example-line").each((_, line) => { $(line).replaceWith(`${$(line).text()}\n`); });
      return pre.text().replace(/\r\n/g, "\n");
    };
    ins.each((index, node) => { samples.push({ input: preText(node), output: preText(outs[index]!) }); });
  }
  const entire = content.text();
  const limits = ref.oj === "codeforces" ? content.find(".header").text() : $("#main-container").text();
  const time = limits.match(/(?:Time Limit:|time limit per test)\s*([\d.]+)\s*(sec|second|ms|millisecond)/i);
  const memory = limits.match(/(?:Memory Limit:|memory limit per test)\s*([\d.]+)\s*(MiB|MB|megabyte|KiB|KB)/i);
  if (!samples.length) warnings.push("没有提取到样例，需对照原题确认；未进行样例验证");
  if (!constraints.trim()) throw new Error("未提取到数据范围，拒绝使用不完整题面");
  const assets: Problem["assets"] = [];
  content.find("img").each((_, image) => {
    const src = $(image).attr("src");
    if (src) assets.push({ url: new URL(src, ref.url).href, alt: $(image).attr("alt") });
  });
  if (assets.length) warnings.push("题面含图片，请确认文本是否足以解题；当前未启用视觉识别");
  const kind = /interactive|交互题|インタラクティブ/i.test(`${title}\n${entire}`) ? "interactive" :
    /output.only|输出答案题/i.test(title) ? "output-only" : "standard";
  return problemSchema.parse({
    schemaVersion: 1, key: ref.key,
    source: { oj: ref.oj, url: ref.url, fetchedAt: new Date().toISOString(), contentHash: hash(html), parserVersion: PARSER_VERSION },
    title, statementMarkdown: statement, inputMarkdown: input, outputMarkdown: output, constraintsMarkdown: constraints,
    samples, timeLimitMs: time ? Number(time[1]) * (/^(ms|millisecond)/i.test(time[2]!) ? 1 : 1000) : null,
    memoryLimitMb: memory ? Number(memory[1]) / (/^(KiB|KB)$/i.test(memory[2]!) ? 1024 : 1) : null,
    language, kind, checker: /absolute.*error|relative.*error/i.test(entire) ? "float" : "unknown",
    assets, warnings,
  });
}

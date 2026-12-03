import type { ProblemRef } from "./types.ts";

export function parseProblemRef(input: string): ProblemRef {
  let match: RegExpMatchArray | null;
  if (/^https?:/i.test(input)) {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error("只支持无凭证的官方 HTTPS 题目链接");
    if (["codeforces.com", "www.codeforces.com"].includes(url.hostname)) {
      match = url.pathname.match(/^\/(?:problemset\/problem\/(\d+)\/([a-z]\d*)|contest\/(\d+)\/problem\/([a-z]\d*))\/?$/i);
      if (match) return cf(match[1] ?? match[3]!, match[2] ?? match[4]!);
    }
    if (url.hostname === "atcoder.jp") {
      match = url.pathname.match(/^\/contests\/([a-z0-9_-]+)\/tasks\/([a-z0-9_-]+)\/?$/i);
      if (match) return atcoder(match[1]!, match[2]!);
    }
    if (["www.luogu.com.cn", "luogu.com.cn"].includes(url.hostname)) {
      match = url.pathname.match(/^\/problem\/(P[1-9]\d*)\/?$/i);
      if (match) return luogu(match[1]!);
    }
    throw new Error("不支持的 OJ 链接；支持 Codeforces 普通题库和 AtCoder 任务页");
  }
  match = input.match(/^(?:cf|codeforces):([1-9]\d*)([a-z]\d*)$/i);
  if (match) return cf(match[1]!, match[2]!);
  // Explicit contest/task notation also supports historical task slugs.
  match = input.match(/^(?:atcoder|atc):([a-z0-9_-]+)\/([a-z0-9_-]+)$/i);
  if (match) return atcoder(match[1]!, match[2]!);
  match = input.match(/^(?:atcoder|atc):(abc\d+|arc\d+|agc\d+)_([a-z]\d*)$/i);
  if (match) return atcoder(match[1]!, `${match[1]}_${match[2]}`);
  match = input.match(/^(?:luogu:)?(P[1-9]\d*)$/i);
  if (match) return luogu(match[1]!);
  throw new Error("题号格式无效。示例：cf:4A、atcoder:abc100_a、atcoder:practice/practice_1 或官方题目链接");
}

function luogu(id: string): ProblemRef {
  const problemId = id.toUpperCase();
  return { oj: "luogu", contestId: "public", problemId, key: `luogu:${problemId}`, url: `https://www.luogu.com.cn/problem/${problemId}` };
}

function cf(contest: string, index: string): ProblemRef {
  if (!/^[1-9]\d*$/.test(contest)) throw new Error("Codeforces contestId 无效");
  const problemId = index.toUpperCase();
  return { oj: "codeforces", contestId: contest, problemId, key: `codeforces:${contest}:${problemId}`, url: `https://codeforces.com/problemset/problem/${contest}/${problemId}?locale=en` };
}

function atcoder(contest: string, task: string): ProblemRef {
  contest = contest.toLowerCase();
  task = task.toLowerCase();
  return { oj: "atcoder", contestId: contest, problemId: task, key: `atcoder:${contest}:${task}`, url: `https://atcoder.jp/contests/${contest}/tasks/${task}?lang=en` };
}

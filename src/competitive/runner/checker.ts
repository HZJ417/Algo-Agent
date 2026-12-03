import type { CheckerOptions } from "./types.ts";

export function checkOutput(actual: string, expected: string, options: CheckerOptions): { passed: boolean; difference?: string } {
  const normalize = (text: string) => text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const tokens = (text: string) => text.trim() ? text.trim().split(/\s+/) : [];
  if (options.mode === "exact") {
    const passed = normalize(actual) === normalize(expected);
    return { passed, ...(!passed ? { difference: `输出不一致；期望 ${JSON.stringify(expected.slice(0, 1000))}，实际 ${JSON.stringify(actual.slice(0, 1000))}` } : {}) };
  }
  const a = tokens(actual), e = tokens(expected);
  if (a.length !== e.length) return { passed: false, difference: `Token 数不一致：期望 ${e.length}，实际 ${a.length}` };
  if (options.mode === "float") {
    if (options.absoluteTolerance === undefined && options.relativeTolerance === undefined) throw new Error("浮点比较必须显式指定绝对或相对容差");
    for (const value of [options.absoluteTolerance, options.relativeTolerance]) if (value !== undefined && (!Number.isFinite(value) || value < 0)) throw new Error("浮点容差必须是有限非负数");
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] === e[i]) continue;
    if (options.mode === "float" && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(a[i]!) && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(e[i]!)) {
      const av = Number(a[i]), ev = Number(e[i]);
      if (Number.isFinite(av) && Number.isFinite(ev) && Math.abs(av - ev) <= Math.max(options.absoluteTolerance ?? 0, (options.relativeTolerance ?? 0) * Math.abs(ev))) continue;
    }
    return { passed: false, difference: `第 ${i + 1} 个 Token 不一致：期望 ${e[i]!.slice(0, 1000)}，实际 ${a[i]!.slice(0, 1000)}` };
  }
  return { passed: true };
}

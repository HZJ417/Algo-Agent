import type { ProblemRef } from "../types.ts";

export type RemoteOJ = ProblemRef["oj"];
export interface Account {
  schemaVersion: 1;
  oj: RemoteOJ;
  alias: string;
  uid: string;
  handle: string;
  boundAt: string;
  checkedAt: string;
}
export interface Identity { uid: string; handle: string }
export interface Language { id: string; name: string }
export type RemoteState = "prepared" | "submitting" | "submitted" | "judging" | "judged" | "unknown" | "rejected" | "needs_login" | "needs_verification";
export interface JudgeResult {
  state: "submitted" | "judging" | "judged";
  rawVerdict: string;
  verdict?: "AC" | "WA" | "CE" | "RE" | "TLE" | "MLE" | "PARTIAL" | "OTHER";
  score?: number;
  maxScore?: number;
  timeMs?: number;
  memoryBytes?: number;
  testset?: string;
  terminal: boolean;
}
export interface Submission {
  schemaVersion: 1;
  localId: string;
  intentId: string;
  account: Account;
  problem: ProblemRef;
  sourceHash: string;
  sourceBytes: number;
  sourcePath: string;
  runId?: string;
  languageRequested: string;
  language?: Language;
  state: RemoteState;
  preparedAt: string;
  submittedAt?: string;
  updatedAt: string;
  submissionId?: string;
  recordUrl?: string;
  result?: JudgeResult;
  reason?: string;
  queryError?: string;
}
export class RemoteError extends Error {
  readonly state: "rejected" | "needs_login" | "needs_verification" | "unknown";
  readonly definitive: boolean;
  constructor(state: RemoteError["state"], message: string, definitive = false) { super(message); this.name = "RemoteError"; this.state = state; this.definitive = definitive; }
}
export interface RemoteOptions { signal?: AbortSignal; onProgress?: (text: string) => void }
export interface PreparedRemote {
  language: Language;
  send(): Promise<{ submissionId: string; recordUrl: string }>;
  close(): Promise<void>;
}
export interface RemoteGateway {
  login(oj: RemoteOJ, alias: string, options?: RemoteOptions): Promise<Account>;
  check(oj: RemoteOJ, alias: string, options?: RemoteOptions): Promise<Account>;
  logout(oj: RemoteOJ, alias: string): Promise<void>;
  prepare(submission: Submission, source: string, options?: RemoteOptions): Promise<PreparedRemote>;
  query(submission: Submission, options?: RemoteOptions): Promise<JudgeResult>;
}

export function validateAlias(value: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(value)) throw new Error("账号别名只能使用 1～40 位字母、数字、下划线或连字符");
  return value;
}
export function remoteOJ(value: string): RemoteOJ {
  if (value === "cf") return "codeforces";
  if (!["luogu", "atcoder", "codeforces"].includes(value)) throw new Error("OJ 必须为 luogu、atcoder 或 codeforces");
  return value as RemoteOJ;
}

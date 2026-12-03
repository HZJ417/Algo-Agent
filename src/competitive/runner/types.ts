import type { Problem } from "../types.ts";

export type RunnerMode = "auto" | "docker" | "native";
export type ValidationStatus = "not_run" | "sample_passed" | "executed_unverified" | "reference_executed" | "compile_error" | "runtime_error" | "time_limit" | "output_limit" | "memory_limit" | "wrong_answer" | "infrastructure_error" | "cancelled" | "unsupported";
export interface ProcessResult {
  command: string;
  args: string[];
  status: "finished" | "timeout" | "output_limit" | "spawn_error" | "cancelled";
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
  oomKilled?: boolean;
}
export interface CheckerOptions {
  mode: "exact" | "tokens" | "float";
  absoluteTolerance?: number;
  relativeTolerance?: number;
}
export interface RunnerOptions {
  mode?: RunnerMode;
  compiler?: string;
  docker?: string;
  image?: string;
  timeLimitMs?: number;
  compileTimeoutMs?: number;
  memoryMb?: number;
  outputLimitBytes?: number;
  checker?: CheckerOptions;
  signal?: AbortSignal;
  /** Internal reference-run mode used by differential testing, never a successful judge verdict. */
  captureOutputs?: boolean;
  /** Run once with this stdin, without comparing to an expected answer. Empty string is valid. */
  executionInput?: string;
}
export interface ValidationReport {
  status: ValidationStatus;
  reason?: string;
  runner: string;
  isolation: "container" | "none";
  codeHash: string;
  problemHash: string;
  compilerVersion?: string;
  imageId?: string;
  checker: CheckerOptions;
  limits: { timeLimitMs: number; compileTimeoutMs: number; memoryMb: number; outputLimitBytes: number };
  warnings: string[];
  compile?: ProcessResult;
  samples: Array<{ index: number; status: ValidationStatus; expected: string; process: ProcessResult; difference?: string }>;
  createdAt: string;
  executionInput?: string;
}
export type Validator = (code: string, problem: Problem, directory: string, options: RunnerOptions) => Promise<ValidationReport>;

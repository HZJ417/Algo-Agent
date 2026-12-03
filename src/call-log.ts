import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export interface CallLog {
  schemaVersion: 1;
  id: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  status: "pending" | "success" | "error";
  model: string;
  prompt: unknown;
  request: { url: string; body: unknown };
  response: { httpStatus: number; body: unknown } | null;
  error: { name: string; message: string } | null;
  context?: { runId: string; problemKey: string; stage: string; attempt: number };
}

export class CallLogger {
  readonly file: string;
  private apiKey: string;

  constructor(directory: string, id: string, startedAt: string, apiKey: string) {
    this.file = path.resolve(directory, `${startedAt.replace(/[:.]/g, "-")}_${id}.json`);
    this.apiKey = apiKey;
  }

  async write(record: CallLog): Promise<void> {
    let json = JSON.stringify(record, (key, value) =>
      /^(authorization|api[_-]?key|x-api-key)$/i.test(key) ? "[REDACTED]" : value, 2);
    // A model or proxy might echo the configured key in a message or error body.
    if (this.apiKey) json = json.split(JSON.stringify(this.apiKey).slice(1, -1)).join("[REDACTED]");
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${json}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, this.file);
  }
}

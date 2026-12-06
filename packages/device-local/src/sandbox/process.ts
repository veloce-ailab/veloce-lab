import { execFile, spawn } from "node:child_process";
import path from "node:path";

export interface ProcessOutcome {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: string;
}

/** The shell and its children belong to this invocation until its pipes close. */
export function runCommandProcess(file: string, args: string[], options: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxBuffer: number;
  signal?: AbortSignal;
}): Promise<ProcessOutcome> {
  const { signal } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const windows = process.platform === "win32";
    const child = spawn(file, args, {
      cwd: options.cwd, env: options.env, windowsHide: true, detached: !windows,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    let stopping = false;
    let spawnError: string | undefined;
    const stop = () => {
      if (stopping || !child.pid) return;
      stopping = true;
      if (windows) {
        // Terminate descendants before their shell disappears from the Windows process tree.
        const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
        execFile(taskkill, ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true }, error => {
          if (error && child.exitCode === null && child.signalCode === null) child.kill();
        });
      } else {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") reject(error); }
      }
    };
    const capture = (stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      stream.on("data", (chunk: Buffer) => {
        const remaining = options.maxBuffer - bytes;
        if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
        bytes += chunk.length;
        if (bytes > options.maxBuffer) stop();
      });
      return chunks;
    };
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
    child.once("error", (error: NodeJS.ErrnoException) => { spawnError = error.code || error.message; });
    child.once("close", code => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) reject(signal.reason);
      else resolve({ exitCode: spawnError ? 1 : code ?? 1, stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(), timedOut, spawnError });
    });
  });
}

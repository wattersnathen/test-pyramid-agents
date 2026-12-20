import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';

export interface StartedGoServer {
  baseUrl: string;
  stop(): void;
}

export async function startOrderFlowGoServer(port: number): Promise<StartedGoServer> {
  const baseUrl = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn('go', ['run', './cmd/server'], {
    cwd: resolve(__dirname, '../../../backend-go'),
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore'
  });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        return {
          baseUrl,
          stop() {
            proc.kill('SIGTERM');
          }
        };
      }
    } catch {
      // Booting
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  proc.kill('SIGTERM');
  throw new Error(`OrderFlow Go backend did not become healthy at ${baseUrl}`);
}

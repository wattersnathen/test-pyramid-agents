import { execFileSync } from 'node:child_process';
import type { BurnInTriggerOptions, CIProviderAdapter, CiRunSummary } from './interface.js';

export class GitHubActionsAdapter implements CIProviderAdapter {
  readonly provider = 'github-actions';

  constructor(
    private readonly options: {
      repo?: string;
      burnInWorkflow?: string;
      defaultRef?: string;
    } = {}
  ) {}

  async triggerBurnIn(
    options: BurnInTriggerOptions
  ): Promise<{ triggered: boolean; message: string; ref: string }> {
    const workflow = this.options.burnInWorkflow ?? 'burn-in.yml';
    const ref = options.ref ?? this.options.defaultRef ?? 'main';
    const layers = (options.layers ?? ['unit', 'integration', 'contract', 'e2e']).join(',');
    const iterations = String(options.iterations ?? 3);

    const token = process.env.GITHUB_TOKEN;
    if (token && this.options.repo) {
      const res = await fetch(
        `https://api.github.com/repos/${this.options.repo}/actions/workflows/${workflow}/dispatches`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/vnd.github+json',
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            ref,
            inputs: { layers, iterations }
          })
        }
      );
      if (!res.ok) {
        throw new Error(`GitHub Actions dispatch failed (HTTP ${res.status})`);
      }
      return {
        triggered: true,
        ref,
        message: `Dispatched ${workflow} on ${ref} (layers=${layers}, iterations=${iterations})`
      };
    }

    const args = [
      'workflow',
      'run',
      workflow,
      '--ref',
      ref,
      '-f',
      `layers=${layers}`,
      '-f',
      `iterations=${iterations}`
    ];
    if (this.options.repo) args.push('-R', this.options.repo);
    execFileSync('gh', args, { encoding: 'utf8' });
    return {
      triggered: true,
      ref,
      message: `Dispatched ${workflow} on ${ref} via gh CLI`
    };
  }

  async pollLatestRun(options?: { workflow?: string; ref?: string }): Promise<CiRunSummary> {
    const workflow = options?.workflow ?? this.options.burnInWorkflow ?? 'burn-in.yml';
    const args = [
      'run',
      'list',
      '--workflow',
      workflow,
      '--limit',
      '1',
      '--json',
      'databaseId,status,conclusion,url,displayTitle'
    ];
    if (this.options.repo) args.push('-R', this.options.repo);
    const out = execFileSync('gh', args, { encoding: 'utf8' });
    const runs = JSON.parse(out) as Array<{
      databaseId: number;
      status: string;
      conclusion?: string;
      url?: string;
      displayTitle?: string;
    }>;
    const latest = runs[0];
    if (!latest) {
      return {
        runId: 'none',
        status: 'completed',
        summary: `No runs found for workflow ${workflow}.`
      };
    }
    return {
      runId: String(latest.databaseId),
      status:
        latest.status === 'completed'
          ? 'completed'
          : latest.status === 'in_progress'
            ? 'in_progress'
            : 'queued',
      conclusion: latest.conclusion,
      url: latest.url,
      summary: `${latest.displayTitle ?? workflow}: ${latest.status}${latest.conclusion ? ` (${latest.conclusion})` : ''}`
    };
  }
}

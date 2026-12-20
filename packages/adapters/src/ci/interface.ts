import type { PyramidLayer } from '@tpa/core';

export interface BurnInTriggerOptions {
  ref?: string;
  layers?: PyramidLayer[];
  iterations?: number;
}

export interface CiRunSummary {
  runId: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion?: 'success' | 'failure' | 'cancelled' | 'timed_out' | string;
  url?: string;
  flakeRate?: number;
  summary: string;
}

export interface CIProviderAdapter {
  readonly provider: string;
  triggerBurnIn(options: BurnInTriggerOptions): Promise<{ triggered: boolean; message: string; ref: string }>;
  pollLatestRun(options?: { workflow?: string; ref?: string }): Promise<CiRunSummary>;
}

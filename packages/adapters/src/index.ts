import type { RunnerConfig, TpaConfig } from '@tpa/core';
import { VitestRunnerAdapter } from './runners/vitest-adapter.js';
import { PlaywrightRunnerAdapter } from './runners/playwright-adapter.js';
import { GoTestRunnerAdapter } from './runners/go-test-adapter.js';
import { PytestRunnerAdapter } from './runners/pytest-adapter.js';
import type { TestRunnerAdapter } from './runners/interface.js';
import { GitHubIssuesAdapter } from './issues/github-issues-adapter.js';
import { JiraIssueAdapter } from './issues/jira-adapter.js';
import type { IssueTrackerAdapter } from './issues/interface.js';
import { GitHubActionsAdapter } from './ci/github-actions-adapter.js';
import type { CIProviderAdapter } from './ci/interface.js';

export * from './reports/ctrf.js';
export * from './reports/junit.js';
export * from './runners/interface.js';
export * from './runners/vitest-adapter.js';
export * from './runners/playwright-adapter.js';
export * from './runners/go-test-adapter.js';
export * from './runners/pytest-adapter.js';
export * from './issues/interface.js';
export * from './issues/github-issues-adapter.js';
export * from './issues/jira-adapter.js';
export * from './ci/interface.js';
export * from './ci/github-actions-adapter.js';

export function createRunnerAdapter(config: RunnerConfig): TestRunnerAdapter {
  switch (config.adapter) {
    case 'vitest':
      return new VitestRunnerAdapter(config);
    case 'playwright':
      return new PlaywrightRunnerAdapter(config);
    case 'go-test':
      return new GoTestRunnerAdapter(config);
    case 'pytest':
      return new PytestRunnerAdapter(config);
  }
}

export function createIssueTrackerAdapter(config: TpaConfig): IssueTrackerAdapter {
  if (config.issueTracker.provider === 'jira') {
    return new JiraIssueAdapter({
      baseUrlEnv: config.issueTracker.jiraBaseUrlEnv,
      projectKey: config.issueTracker.jiraProjectKey,
      defaultLabels: config.issueTracker.defaultLabels
    });
  }
  return new GitHubIssuesAdapter({
    repo: config.issueTracker.repo,
    defaultLabels: config.issueTracker.defaultLabels
  });
}

export function createCIProviderAdapter(config: TpaConfig): CIProviderAdapter {
  return new GitHubActionsAdapter({
    repo: config.ci.repo,
    burnInWorkflow: config.ci.burnInWorkflow,
    defaultRef: config.ci.defaultRef
  });
}

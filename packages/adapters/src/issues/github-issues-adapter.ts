import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { BugIssueDraft } from '@tpa/core';
import type { ExternalIssue, IssueTrackerAdapter } from './interface.js';

export class GitHubIssuesAdapter implements IssueTrackerAdapter {
  readonly provider = 'github-issues';

  constructor(
    private readonly options: {
      repo?: string;
      defaultLabels?: string[];
    } = {}
  ) {}

  async fetchIssue(issueRef: string): Promise<ExternalIssue> {
    const num = issueRef.replace(/^#/, '');
    const token = process.env.GITHUB_TOKEN;
    if (token && this.options.repo) {
      const res = await fetch(`https://api.github.com/repos/${this.options.repo}/issues/${num}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json'
        }
      });
      if (!res.ok) {
        throw new Error(`GitHub issue fetch failed (HTTP ${res.status})`);
      }
      const json = (await res.json()) as {
        number: number;
        title: string;
        body?: string;
        html_url?: string;
        labels?: Array<{ name?: string }>;
      };
      return {
        id: `#${json.number}`,
        title: json.title,
        body: json.body ?? '',
        labels: (json.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
        url: json.html_url
      };
    }

    const args = ['issue', 'view', num, '--json', 'number,title,body,labels,url'];
    if (this.options.repo) args.push('-R', this.options.repo);
    const out = execFileSync('gh', args, { encoding: 'utf8' });
    const parsed = JSON.parse(out) as {
      number: number;
      title: string;
      body?: string;
      url?: string;
      labels?: Array<{ name?: string }>;
    };
    return {
      id: `#${parsed.number}`,
      title: parsed.title,
      body: parsed.body ?? '',
      labels: (parsed.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
      url: parsed.url
    };
  }

  draftBugIssue(input: {
    title: string;
    bodyMarkdown: string;
    labels?: string[];
    confidence: number;
    evidenceSummary: string;
    affectedEndpoints?: string[];
  }): BugIssueDraft {
    return {
      draftId: `bug-${randomUUID().slice(0, 8)}`,
      title: input.title,
      bodyMarkdown: input.bodyMarkdown,
      labels: [...new Set([...(this.options.defaultLabels ?? ['bug']), ...(input.labels ?? [])])],
      confidence: input.confidence,
      evidenceSummary: input.evidenceSummary,
      affectedEndpoints: input.affectedEndpoints ?? [],
      approvedByHuman: false
    };
  }

  async createApprovedIssue(draft: BugIssueDraft): Promise<{ id: string; url: string }> {
    if (!draft.approvedByHuman) {
      throw new Error(
        `Refusing to create GitHub issue for draft ${draft.draftId}: human approval is strictly required.`
      );
    }

    const token = process.env.GITHUB_TOKEN;
    if (token && this.options.repo) {
      const res = await fetch(`https://api.github.com/repos/${this.options.repo}/issues`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          title: draft.title,
          body: draft.bodyMarkdown,
          labels: draft.labels
        })
      });
      if (!res.ok) {
        throw new Error(`GitHub issue creation failed (HTTP ${res.status})`);
      }
      const json = (await res.json()) as { number: number; html_url: string };
      return { id: `#${json.number}`, url: json.html_url };
    }

    const args = ['issue', 'create', '--title', draft.title, '--body', draft.bodyMarkdown];
    for (const label of draft.labels) args.push('--label', label);
    if (this.options.repo) args.push('-R', this.options.repo);
    const url = execFileSync('gh', args, { encoding: 'utf8' }).trim();
    const id = url.split('/').pop() ?? draft.draftId;
    return { id: `#${id}`, url };
  }
}

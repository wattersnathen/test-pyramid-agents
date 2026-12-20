import { randomUUID } from 'node:crypto';
import type { BugIssueDraft } from '@tpa/core';
import type { ExternalIssue, IssueTrackerAdapter } from './interface.js';

export class JiraIssueAdapter implements IssueTrackerAdapter {
  readonly provider = 'jira';

  constructor(
    private readonly options: {
      baseUrlEnv?: string;
      projectKey?: string;
      defaultLabels?: string[];
    } = {}
  ) {}

  private authHeaders(): { baseUrl: string; headers: Record<string, string> } {
    const baseUrl = process.env[this.options.baseUrlEnv ?? 'JIRA_BASE_URL'];
    const email = process.env.JIRA_EMAIL;
    const token = process.env.JIRA_API_TOKEN;
    if (!baseUrl || !email || !token) {
      throw new Error('JIRA adapter requires JIRA_BASE_URL, JIRA_EMAIL, and JIRA_API_TOKEN env vars.');
    }
    const basic = Buffer.from(`${email}:${token}`).toString('base64');
    return {
      baseUrl: baseUrl.replace(/\/$/, ''),
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/json',
        accept: 'application/json'
      }
    };
  }

  async fetchIssue(issueKey: string): Promise<ExternalIssue> {
    const { baseUrl, headers } = this.authHeaders();
    const res = await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}`, {
      headers
    });
    if (!res.ok) throw new Error(`JIRA fetch failed (HTTP ${res.status})`);
    const json = (await res.json()) as {
      key: string;
      fields?: { summary?: string; description?: unknown; labels?: string[] };
    };
    return {
      id: json.key,
      title: json.fields?.summary ?? json.key,
      body:
        typeof json.fields?.description === 'string'
          ? json.fields.description
          : JSON.stringify(json.fields?.description ?? ''),
      labels: json.fields?.labels ?? [],
      url: `${baseUrl}/browse/${json.key}`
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
      draftId: `jira-${randomUUID().slice(0, 8)}`,
      title: input.title,
      bodyMarkdown: input.bodyMarkdown,
      labels: [...new Set([...(this.options.defaultLabels ?? ['tpa-triaged']), ...(input.labels ?? [])])],
      confidence: input.confidence,
      evidenceSummary: input.evidenceSummary,
      affectedEndpoints: input.affectedEndpoints ?? [],
      approvedByHuman: false
    };
  }

  async createApprovedIssue(draft: BugIssueDraft): Promise<{ id: string; url: string }> {
    if (!draft.approvedByHuman) {
      throw new Error(
        `Refusing to create JIRA issue for draft ${draft.draftId}: human approval is strictly required.`
      );
    }
    if (!this.options.projectKey) {
      throw new Error('JIRA projectKey must be configured in tpa.config.json.');
    }
    const { baseUrl, headers } = this.authHeaders();
    const res = await fetch(`${baseUrl}/rest/api/3/issue`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fields: {
          project: { key: this.options.projectKey },
          summary: draft.title,
          issuetype: { name: 'Bug' },
          labels: draft.labels,
          description: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: draft.bodyMarkdown }]
              }
            ]
          }
        }
      })
    });
    if (!res.ok) throw new Error(`JIRA issue creation failed (HTTP ${res.status})`);
    const json = (await res.json()) as { key: string };
    return { id: json.key, url: `${baseUrl}/browse/${json.key}` };
  }
}

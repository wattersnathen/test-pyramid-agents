import type { BugIssueDraft } from '@tpa/core';

export interface ExternalIssue {
  id: string;
  title: string;
  body: string;
  labels: string[];
  url?: string;
}

export interface IssueTrackerAdapter {
  readonly provider: string;
  fetchIssue(issueRef: string): Promise<ExternalIssue>;
  draftBugIssue(input: {
    title: string;
    bodyMarkdown: string;
    labels?: string[];
    confidence: number;
    evidenceSummary: string;
    affectedEndpoints?: string[];
  }): BugIssueDraft;
  createApprovedIssue(draft: BugIssueDraft): Promise<{ id: string; url: string }>;
}

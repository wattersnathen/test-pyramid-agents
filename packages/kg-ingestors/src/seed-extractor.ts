import YAML from 'yaml';
import type { ModelRoleConfig } from '@tpa/core';
import { GoldenSeedFileSchema, type GoldenSeedFile } from './ingestors/golden-yaml-seed-ingestor.js';

export type SeedExtractionFocus = 'test-vectors' | 'personas' | 'api-seeding' | 'domain-rules' | 'all';

/**
 * Offline assisted extraction utility: uses the configured `advisor` model to turn
 * messy third-party or product domain docs into a schema-validated Golden YAML draft.
 * Always emits `status: draft_requires_human_review` so humans verify before committing.
 */
export async function extractGoldenSeedDraft(options: {
  sourceText: string;
  domain: string;
  focus: SeedExtractionFocus;
  advisorModel: ModelRoleConfig;
}): Promise<{ seed: GoldenSeedFile; yamlText: string }> {
  const apiKey = process.env[options.advisorModel.apiKeyEnv] ?? '';
  const url = `${options.advisorModel.baseUrl.replace(/\/$/, '')}/chat/completions`;

  const systemPrompt = [
    'You extract structured QA test-pyramid Knowledge Graph golden seeds from documentation.',
    'Return ONLY valid JSON matching this schema (no markdown fences):',
    '{',
    '  "seedVersion": "1.0",',
    `  "domain": "${options.domain}",`,
    '  "status": "draft_requires_human_review",',
    '  "testVectors": [{ "id": "...", "name": "...", "summary": "...", "tags": [], "inputs": {}, "expected": {}, "recommendedLayer": "unit|integration|contract|e2e" }],',
    '  "personas": [{ "id": "...", "name": "...", "summary": "...", "tags": [], "attributes": {} }],',
    '  "apiSeedingRecipes": [{ "id": "...", "name": "...", "summary": "...", "targetEndpoints": ["POST /api/..."], "steps": [{ "method": "POST", "path": "/api/...", "body": {} }] }],',
    '  "domainRules": [{ "id": "...", "name": "...", "summary": "...", "constraints": [] }]',
    '}',
    'Prefer pushing recommendedLayer as far DOWN the testing pyramid as possible (unit > integration > contract > e2e).'
  ].join('\n');

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
    },
    body: JSON.stringify({
      model: options.advisorModel.model,
      temperature: 0.1,
      max_tokens: options.advisorModel.maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `Focus: ${options.focus}\nDomain: ${options.domain}\n\nSource document:\n${options.sourceText.slice(0, 12000)}`
        }
      ]
    })
  });

  if (!response.ok) {
    throw new Error(`Advisor seed extraction failed (HTTP ${response.status}): ${await response.text()}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawText = data.choices?.[0]?.message?.content ?? '';
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json|yaml)?\s*/i, '')
    .replace(/\s*```$/, '');

  const parsedJson = JSON.parse(cleaned);
  const seed = GoldenSeedFileSchema.parse({
    ...parsedJson,
    domain: options.domain,
    status: 'draft_requires_human_review'
  });

  const header = [
    '# DRAFT Golden YAML Seed extracted offline via `tpa kg extract-seed`.',
    '# Review every value carefully, then change `status: verified` before committing.',
    ''
  ].join('\n');

  return {
    seed,
    yamlText: `${header}${YAML.stringify(seed)}`
  };
}

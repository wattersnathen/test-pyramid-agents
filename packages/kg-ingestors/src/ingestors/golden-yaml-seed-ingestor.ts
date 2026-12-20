import YAML from 'yaml';
import { z } from 'zod';
import type { TpaConfig } from '@tpa/core';
import type { KgEdgeInput, KgNodeInput } from '@tpa/kg';
import type { IngestDelta, IngestFileContext, KgIngestor } from '../interface.js';

export const GoldenSeedFileSchema = z.object({
  seedVersion: z.literal('1.0').default('1.0'),
  domain: z.string().min(1),
  status: z.enum(['verified', 'draft_requires_human_review']).default('verified'),
  owner: z.string().optional(),
  testVectors: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        summary: z.string().min(1),
        tags: z.array(z.string()).default([]),
        inputs: z.record(z.unknown()),
        expected: z.record(z.unknown()),
        recommendedLayer: z.enum(['unit', 'integration', 'contract', 'e2e']).optional()
      })
    )
    .default([]),
  personas: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        summary: z.string().min(1),
        tags: z.array(z.string()).default([]),
        attributes: z.record(z.unknown())
      })
    )
    .default([]),
  apiSeedingRecipes: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        summary: z.string().min(1),
        targetEndpoints: z.array(z.string()).default([]),
        steps: z.array(
          z.object({
            method: z.string(),
            path: z.string(),
            body: z.record(z.unknown()).optional(),
            extract: z.record(z.string()).optional()
          })
        )
      })
    )
    .default([]),
  domainRules: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        summary: z.string().min(1),
        constraints: z.array(z.string()).default([])
      })
    )
    .default([])
});

export type GoldenSeedFile = z.infer<typeof GoldenSeedFileSchema>;

export class GoldenYamlSeedIngestor implements KgIngestor {
  readonly name = 'golden-yaml';

  getPatterns(config: TpaConfig): string[] {
    return config.kg.sources.goldenSeeds;
  }

  supports(relativePath: string): boolean {
    return /\.ya?ml$/i.test(relativePath);
  }

  async ingest(ctx: IngestFileContext): Promise<IngestDelta> {
    const raw = YAML.parse(ctx.content);
    const parsed = GoldenSeedFileSchema.parse(raw);
    const confidence = parsed.status === 'verified' ? 1.0 : 0.6;
    const nodes: KgNodeInput[] = [];
    const edges: KgEdgeInput[] = [];

    for (const v of parsed.testVectors) {
      nodes.push({
        id: `vector:${parsed.domain}:${v.id}`,
        kind: 'TestVector',
        name: v.name,
        summary: v.summary,
        filePath: ctx.relativePath,
        layer: v.recommendedLayer,
        domain: parsed.domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        confidence,
        metadata: {
          status: parsed.status,
          tags: v.tags,
          inputs: v.inputs,
          expected: v.expected
        }
      });
    }

    for (const p of parsed.personas) {
      nodes.push({
        id: `persona:${parsed.domain}:${p.id}`,
        kind: 'Persona',
        name: p.name,
        summary: p.summary,
        filePath: ctx.relativePath,
        domain: parsed.domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        confidence,
        metadata: {
          status: parsed.status,
          tags: p.tags,
          attributes: p.attributes
        }
      });
    }

    for (const recipe of parsed.apiSeedingRecipes) {
      const id = `seed:${parsed.domain}:${recipe.id}`;
      nodes.push({
        id,
        kind: 'ApiSeedingRecipe',
        name: recipe.name,
        summary: recipe.summary,
        filePath: ctx.relativePath,
        domain: parsed.domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        confidence,
        metadata: {
          status: parsed.status,
          targetEndpoints: recipe.targetEndpoints,
          steps: recipe.steps
        }
      });

      for (const ep of recipe.targetEndpoints) {
        const [method, pathStr] = ep.split(/\s+/);
        if (method && pathStr) {
          edges.push({
            sourceId: id,
            targetId: `endpoint:${method.toUpperCase()}:${pathStr}`,
            relation: 'SEEDS_FOR'
          });
        }
      }
    }

    for (const rule of parsed.domainRules) {
      nodes.push({
        id: `rule:${parsed.domain}:${rule.id}`,
        kind: 'DomainFact',
        name: rule.name,
        summary: rule.summary,
        filePath: ctx.relativePath,
        domain: parsed.domain,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        confidence,
        metadata: {
          status: parsed.status,
          constraints: rule.constraints
        }
      });
    }

    return { nodes, edges };
  }
}

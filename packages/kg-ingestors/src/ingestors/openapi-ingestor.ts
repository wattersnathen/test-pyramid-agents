import YAML from 'yaml';
import type { TpaConfig } from '@tpa/core';
import type { KgEdgeInput, KgNodeInput } from '@tpa/kg';
import type { IngestDelta, IngestFileContext, KgIngestor } from '../interface.js';

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;

interface OpenApiDocument {
  openapi?: string;
  info?: { title?: string; version?: string };
  paths?: Record<string, Record<string, OpenApiOperation>>;
  components?: {
    schemas?: Record<string, OpenApiSchema>;
  };
}

interface OpenApiOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Array<{ name?: string; in?: string; required?: boolean }>;
  requestBody?: {
    required?: boolean;
    content?: Record<string, { schema?: { $ref?: string; type?: string } }>;
  };
  responses?: Record<
    string,
    {
      description?: string;
      content?: Record<string, { schema?: { $ref?: string; type?: string } }>;
    }
  >;
}

interface OpenApiSchema {
  type?: string;
  required?: string[];
  properties?: Record<string, { type?: string; format?: string }>;
}

export class OpenApiIngestor implements KgIngestor {
  readonly name = 'openapi';

  getPatterns(config: TpaConfig): string[] {
    return config.kg.sources.openapi;
  }

  supports(relativePath: string): boolean {
    return /\.(ya?ml|json)$/i.test(relativePath);
  }

  async ingest(ctx: IngestFileContext): Promise<IngestDelta> {
    const doc = parseSpec(ctx.content, ctx.relativePath);
    if (!doc || (!doc.openapi && !doc.paths)) {
      return { nodes: [], edges: [] };
    }

    const nodes: KgNodeInput[] = [];
    const edges: KgEdgeInput[] = [];

    // 1. Schemas
    const schemas = doc.components?.schemas ?? {};
    for (const [schemaName, schema] of Object.entries(schemas)) {
      const schemaId = `schema:${schemaName}`;
      const propKeys = Object.keys(schema.properties ?? {});
      nodes.push({
        id: schemaId,
        kind: 'Schema',
        name: schemaName,
        summary: `OpenAPI schema ${schemaName} (${schema.type ?? 'object'}): fields [${propKeys.join(', ')}]`,
        filePath: ctx.relativePath,
        sourceIngestor: this.name,
        contentHash: ctx.contentHash,
        metadata: {
          required: schema.required ?? [],
          properties: propKeys
        }
      });
    }

    // 2. Endpoints, ErrorContracts, and candidate ApiSeedingRecipes
    for (const [pathStr, pathItem] of Object.entries(doc.paths ?? {})) {
      for (const method of HTTP_METHODS) {
        const op = pathItem[method];
        if (!op) continue;
        const upperMethod = method.toUpperCase();
        const endpointId = `endpoint:${upperMethod}:${pathStr}`;
        const domain = op.tags?.[0]?.toLowerCase() ?? inferDomainFromPath(pathStr);
        const statuses = Object.keys(op.responses ?? {});

        nodes.push({
          id: endpointId,
          kind: 'Endpoint',
          name: `${upperMethod} ${pathStr}`,
          summary:
            op.summary ??
            op.description ??
            `${upperMethod} ${pathStr} (statuses: ${statuses.join(', ')})`,
          filePath: ctx.relativePath,
          domain,
          sourceIngestor: this.name,
          contentHash: ctx.contentHash,
          metadata: {
            method: upperMethod,
            path: pathStr,
            operationId: op.operationId,
            tags: op.tags ?? [],
            statuses,
            parameters: (op.parameters ?? []).map((p) => `${p.in}:${p.name}`)
          }
        });

        // Link request & response schemas
        const reqRef = op.requestBody?.content?.['application/json']?.schema?.$ref;
        if (reqRef) {
          const refName = extractRefName(reqRef);
          if (refName) {
            edges.push({
              sourceId: endpointId,
              targetId: `schema:${refName}`,
              relation: 'VALIDATES_SCHEMA',
              metadata: { direction: 'request' }
            });
          }
        }

        for (const [status, resp] of Object.entries(op.responses ?? {})) {
          const respRef = resp.content?.['application/json']?.schema?.$ref;
          if (respRef) {
            const refName = extractRefName(respRef);
            if (refName) {
              edges.push({
                sourceId: endpointId,
                targetId: `schema:${refName}`,
                relation: 'VALIDATES_SCHEMA',
                metadata: { direction: 'response', status }
              });
            }
          }

          if (/^[45]\d\d$/.test(status)) {
            const errId = `error:${upperMethod}:${pathStr}:${status}`;
            nodes.push({
              id: errId,
              kind: 'ErrorContract',
              name: `${status} on ${upperMethod} ${pathStr}`,
              summary: resp.description ?? `HTTP ${status} error contract`,
              filePath: ctx.relativePath,
              domain,
              sourceIngestor: this.name,
              contentHash: ctx.contentHash,
              metadata: { status: Number(status), endpoint: `${upperMethod} ${pathStr}` }
            });
            edges.push({
              sourceId: endpointId,
              targetId: errId,
              relation: 'CONTAINS'
            });
          }
        }

        // POST/PUT endpoints can act as API seeding candidates
        if (upperMethod === 'POST' || upperMethod === 'PUT') {
          const seedId = `seed-candidate:${upperMethod}:${pathStr}`;
          nodes.push({
            id: seedId,
            kind: 'ApiSeedingRecipe',
            name: `Seed via ${upperMethod} ${pathStr}`,
            summary: `OpenAPI write endpoint candidate for test data seeding (${op.summary ?? pathStr})`,
            filePath: ctx.relativePath,
            domain,
            sourceIngestor: this.name,
            contentHash: ctx.contentHash,
            confidence: 0.75,
            metadata: {
              method: upperMethod,
              endpoint: pathStr,
              requestSchema: reqRef ? extractRefName(reqRef) : undefined
            }
          });
          edges.push({
            sourceId: seedId,
            targetId: endpointId,
            relation: 'SEEDS_FOR'
          });
        }
      }
    }

    return { nodes, edges };
  }
}

function parseSpec(content: string, path: string): OpenApiDocument | null {
  try {
    if (path.endsWith('.json')) {
      return JSON.parse(content) as OpenApiDocument;
    }
    return YAML.parse(content) as OpenApiDocument;
  } catch {
    return null;
  }
}

function extractRefName(ref: string): string | null {
  const parts = ref.split('/');
  return parts[parts.length - 1] ?? null;
}

function inferDomainFromPath(pathStr: string): string {
  const seg = pathStr
    .split('/')
    .filter((s) => s && s !== 'api' && !s.startsWith('v') && !s.startsWith('{'))[0];
  return (seg ?? 'general').toLowerCase();
}

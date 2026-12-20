import type { KgIngestor } from './interface.js';
import { OpenApiIngestor } from './ingestors/openapi-ingestor.js';
import { TestSuiteAstIngestor } from './ingestors/test-suite-ast-ingestor.js';
import { GoldenYamlSeedIngestor } from './ingestors/golden-yaml-seed-ingestor.js';
import { MarkdownDocsIngestor } from './ingestors/markdown-docs-ingestor.js';

export * from './interface.js';
export * from './ingestors/openapi-ingestor.js';
export * from './ingestors/test-suite-ast-ingestor.js';
export * from './ingestors/golden-yaml-seed-ingestor.js';
export * from './ingestors/markdown-docs-ingestor.js';
export * from './seed-extractor.js';

export function createDefaultIngestors(): KgIngestor[] {
  // OpenAPI runs first so TestSuiteAst and MarkdownDocs can link directly to Endpoint nodes
  return [
    new OpenApiIngestor(),
    new GoldenYamlSeedIngestor(),
    new TestSuiteAstIngestor(),
    new MarkdownDocsIngestor()
  ];
}

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { defineTool, type TpaToolDefinition } from '@tpa/mcp-server';

function assertInsideWorkspace(projectRoot: string, relPath: string): string {
  const root = resolve(projectRoot);
  const target = resolve(root, relPath);
  if (target !== root && !target.startsWith(`${root}/`) && !target.startsWith(`${root}\\`)) {
    throw new Error(`Path escapes workspace root: ${relPath}`);
  }
  return target;
}

export function createWorkspaceTools(projectRoot: string): TpaToolDefinition[] {
  return [
    defineTool({
      name: 'fs_read_file',
      description: 'Read a slice of a workspace file by line range (capped to <4KB).',
      readOnly: true,
      inputShape: {
        path: z.string().min(1),
        startLine: z.number().int().min(1).optional(),
        endLine: z.number().int().min(1).optional()
      },
      async execute(args) {
        const abs = assertInsideWorkspace(projectRoot, args.path);
        if (!existsSync(abs)) return { error: `File not found: ${args.path}` };
        const lines = readFileSync(abs, 'utf8').split('\n');
        const start = Math.max(1, args.startLine ?? 1);
        const end = Math.min(lines.length, args.endLine ?? start + 120);
        return {
          path: args.path,
          totalLines: lines.length,
          startLine: start,
          endLine: end,
          content: lines.slice(start - 1, end).join('\n')
        };
      }
    }),
    defineTool({
      name: 'fs_list_files',
      description: 'List files inside a workspace directory prefix (excluding node_modules/.git).',
      readOnly: true,
      inputShape: {
        dir: z.string().optional(),
        limit: z.number().int().min(1).max(60).optional()
      },
      async execute(args) {
        const base = assertInsideWorkspace(projectRoot, args.dir ?? '.');
        if (!existsSync(base)) return { files: [] };
        const files: string[] = [];
        const ignored = new Set(['node_modules', '.git', '.tpa', 'dist', 'coverage']);
        const limit = args.limit ?? 40;
        const walk = (d: string) => {
          if (files.length >= limit) return;
          for (const e of readdirSync(d, { withFileTypes: true })) {
            if (ignored.has(e.name)) continue;
            const full = join(d, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile()) {
              files.push(relative(projectRoot, full).replace(/\\/g, '/'));
              if (files.length >= limit) return;
            }
          }
        };
        walk(base);
        return { files };
      }
    }),
    defineTool({
      name: 'fs_write_file',
      description: 'Create or overwrite a test/helper file inside the workspace.',
      readOnly: false,
      inputShape: {
        path: z.string().min(1),
        content: z.string()
      },
      async execute(args) {
        const abs = assertInsideWorkspace(projectRoot, args.path);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, args.content, 'utf8');
        return { written: true, path: args.path, bytes: Buffer.byteLength(args.content, 'utf8') };
      }
    }),
    defineTool({
      name: 'fs_patch_file',
      description: 'Replace an exact target snippet inside an existing workspace file.',
      readOnly: false,
      inputShape: {
        path: z.string().min(1),
        target: z.string().min(1),
        replacement: z.string()
      },
      async execute(args) {
        const abs = assertInsideWorkspace(projectRoot, args.path);
        if (!existsSync(abs)) return { error: `File not found: ${args.path}` };
        const original = readFileSync(abs, 'utf8');
        if (!original.includes(args.target)) {
          return { error: `Target snippet not found in ${args.path}` };
        }
        const updated = original.replace(args.target, args.replacement);
        writeFileSync(abs, updated, 'utf8');
        return { patched: true, path: args.path };
      }
    }),
    defineTool({
      name: 'git_diff_summary',
      description: 'Get a compact list of modified files and diff stats from git.',
      readOnly: true,
      inputShape: {
        baseRef: z.string().optional()
      },
      async execute(args) {
        try {
          const refArgs = args.baseRef ? ['diff', '--stat', args.baseRef] : ['status', '--short'];
          const out = execFileSync('git', refArgs, { cwd: projectRoot, encoding: 'utf8' });
          return { summary: out.trim() || 'No working tree changes.' };
        } catch {
          return { summary: 'Git repository unavailable in workspace.' };
        }
      }
    })
  ];
}

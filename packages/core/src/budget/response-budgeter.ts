/**
 * Deterministic < 4 KB response budgeter.
 * Guarantees every MCP and headless tool response stays safely under the byte ceiling
 * so smaller / open-weight models (e.g. Qwen) never choke on oversized logs or dumps.
 */

export interface BudgetOptions {
  maxBytes?: number;
  hint?: string;
}

export interface BudgetMetadata {
  bytes: number;
  maxBytes: number;
  truncated: boolean;
  omittedCount: number;
  hint?: string;
}

export interface BudgetedResult<T = unknown> {
  data: T;
  _budget: BudgetMetadata;
  serialized: string;
}

const DEFAULT_MAX_BYTES = 3800;

export function byteLength(str: string): number {
  return Buffer.byteLength(str, 'utf8');
}

export function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 16) return value.slice(0, maxChars);
  return `${value.slice(0, maxChars - 14)}...[truncated]`;
}

export function enforceByteBudget<T>(
  payload: T,
  options: BudgetOptions = {}
): BudgetedResult<unknown> {
  const maxBytes = Math.min(options.maxBytes ?? DEFAULT_MAX_BYTES, 4096);
  const hint = options.hint;

  const initialEnvelope = buildEnvelope(payload, maxBytes, false, 0, hint);
  if (byteLength(initialEnvelope) <= maxBytes) {
    return {
      data: payload,
      _budget: {
        bytes: byteLength(initialEnvelope),
        maxBytes,
        truncated: false,
        omittedCount: 0,
        ...(hint ? { hint } : {})
      },
      serialized: initialEnvelope
    };
  }

  // Pass 1: Clone and shrink long strings + trim arrays progressively
  let omittedCount = 0;
  let current: unknown = structuredClone(payload);

  // Shrink individual string fields first (preserving structure)
  for (const strCap of [600, 300, 160, 80]) {
    current = clampStrings(current, strCap);
    const candidate = buildEnvelope(current, maxBytes, true, omittedCount, hint);
    if (byteLength(candidate) <= maxBytes) {
      return finish(current, candidate, maxBytes, true, omittedCount, hint);
    }
  }

  // Pass 2: Progressively trim arrays from the end
  for (let round = 0; round < 20; round++) {
    const trimmed = trimLargestArray(current);
    if (!trimmed.changed) break;
    current = trimmed.value;
    omittedCount += trimmed.removed;
    const candidate = buildEnvelope(current, maxBytes, true, omittedCount, hint);
    if (byteLength(candidate) <= maxBytes) {
      return finish(current, candidate, maxBytes, true, omittedCount, hint);
    }
  }

  // Pass 3: Hard fallback compact summary if object itself has huge keys
  const fallback = {
    summary: truncateString(JSON.stringify(current), Math.max(200, maxBytes - 350))
  };
  const finalStr = buildEnvelope(fallback, maxBytes, true, Math.max(1, omittedCount), hint);
  return finish(fallback, finalStr, maxBytes, true, Math.max(1, omittedCount), hint);
}

function buildEnvelope(
  data: unknown,
  maxBytes: number,
  truncated: boolean,
  omittedCount: number,
  hint?: string
): string {
  const envelope = {
    data,
    _budget: {
      bytes: 0,
      maxBytes,
      truncated,
      omittedCount,
      ...(hint ? { hint } : {})
    }
  };
  const draft = JSON.stringify(envelope);
  envelope._budget.bytes = byteLength(draft);
  return JSON.stringify(envelope);
}

function finish(
  data: unknown,
  serialized: string,
  maxBytes: number,
  truncated: boolean,
  omittedCount: number,
  hint?: string
): BudgetedResult<unknown> {
  return {
    data,
    _budget: {
      bytes: byteLength(serialized),
      maxBytes,
      truncated,
      omittedCount,
      ...(hint ? { hint } : {})
    },
    serialized
  };
}

function clampStrings(value: unknown, maxChars: number): unknown {
  if (typeof value === 'string') {
    return truncateString(value, maxChars);
  }
  if (Array.isArray(value)) {
    return value.map((item) => clampStrings(item, maxChars));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = clampStrings(v, maxChars);
    }
    return out;
  }
  return value;
}

function trimLargestArray(value: unknown): { value: unknown; changed: boolean; removed: number } {
  const arrays: Array<{ arr: unknown[]; size: number }> = [];
  collectArrays(value, arrays);
  arrays.sort((a, b) => b.size - a.size);
  const largest = arrays[0];
  if (!largest || largest.arr.length <= 1) {
    return { value, changed: false, removed: 0 };
  }
  const keep = Math.max(1, Math.floor(largest.arr.length / 2));
  const removed = largest.arr.length - keep;
  largest.arr.length = keep;
  return { value, changed: true, removed };
}

function collectArrays(value: unknown, out: Array<{ arr: unknown[]; size: number }>): void {
  if (Array.isArray(value)) {
    if (value.length > 1) {
      out.push({ arr: value, size: byteLength(JSON.stringify(value)) });
    }
    for (const item of value) {
      collectArrays(item, out);
    }
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectArrays(v, out);
    }
  }
}

// Shared flag parsing and validation helpers for domain CLI commands.

import { UsageError } from './help.js';

export interface ParsedFlags {
  values: Map<string, string>;
  bools: Set<string>;
  pos: string[];
}

export function parseFlags(args: string[], valueFlags: string[], boolFlags: string[]): ParsedFlags | string {
  const vSet = new Set(valueFlags);
  const bSet = new Set(boolFlags);
  const values = new Map<string, string>();
  const bools = new Set<string>();
  const pos: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      pos.push(...args.slice(i + 1));
      break;
    }
    if (vSet.has(a)) {
      if (i + 1 >= args.length) return `Missing value for ${a}`;
      const next = args[i + 1]!;
      if (next !== '--' && (vSet.has(next) || bSet.has(next))) return `Missing value for ${a}`;
      values.set(a, next);
      i++;
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0 && vSet.has(a.slice(0, eq))) {
      values.set(a.slice(0, eq), a.slice(eq + 1));
      continue;
    }
    if (bSet.has(a)) {
      bools.add(a);
      continue;
    }
    if (a.startsWith('-')) return `Unknown option "${a}"`;
    pos.push(a);
  }
  return { values, bools, pos };
}

export function intOpt(parsed: ParsedFlags, flag: string, fallback?: number, min = 1): number | undefined {
  if (!parsed.values.has(flag)) return fallback;
  const raw = parsed.values.get(flag)!;
  if (raw.trim() === '') throw new UsageError(`Invalid value "${raw}" for ${flag}: expected an integer >= ${min}.`);
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) {
    throw new UsageError(`Invalid value "${raw}" for ${flag}: expected an integer >= ${min}.`);
  }
  return n;
}

export function enumOpt<T extends string>(raw: string | undefined, allowed: readonly T[], label: string, fallback: T): T {
  const v = raw ?? fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new UsageError(`Invalid ${label} "${v}": use ${allowed.join(', ')}.`);
  }
  return v as T;
}

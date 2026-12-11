/**
 * Repository hygiene: a short list of terms must not appear in any tracked or
 * new file, nor in any commit message. The terms are stored base64-encoded so
 * that this file does not contain them either.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));
const decode = (b64: string) => Buffer.from(b64, 'base64').toString('utf8');

const TERMS = ['ZGVjb21waWw=', 'amFkeA==', 'eGFwaw==', 'YXBrcHVyZQ==', 'c21hbGk='].map(decode);
const PATTERNS = [...TERMS.map((t) => new RegExp(t, 'i')), new RegExp(`\\.${decode('YXBr')}\\b`, 'i')];

function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function offending(text: string): string[] {
  return PATTERNS.filter((p) => p.test(text)).map((p) => p.source);
}

describe('repository hygiene', () => {
  it('no tracked or new file contains a banned term', () => {
    const files = git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    const hits: string[] = [];
    for (const file of files) {
      const content = readFileSync(join(root, file));
      if (content.includes(0)) continue; // binary
      const found = offending(`${file}\n${content.toString('utf8')}`);
      if (found.length) hits.push(`${file}: ${found.length} match(es)`);
    }
    expect(hits).toEqual([]);
  });

  it('no commit message contains a banned term', () => {
    let log: string;
    try {
      log = git('log', '--format=%B');
    } catch {
      return; // no commits yet
    }
    expect(offending(log)).toEqual([]);
  });
});

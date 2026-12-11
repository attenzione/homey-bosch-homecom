/**
 * Compares two get_node dumps of the same node: python-matter-server (S1) and
 * matterjs-server (S3). Reports top-level fields, attribute paths found in
 * only one dump, value-type differences, and value differences.
 *
 *   node spikes/s3/compare.ts [python.json] [matterjs.json]
 */

import { readFileSync } from 'node:fs';

import { parse, stringify } from './client.ts';

const [pyFile = 'spikes/s1/captures/matter-purifier-node.json', jsFile = 'spikes/s3/captures/node.json'] = process.argv.slice(2);

type Node = Record<string, unknown> & { attributes: Record<string, unknown> };
const load = (file: string): Node => {
  const raw = parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  return (raw.result ?? raw) as Node;
};
const py = load(pyFile);
const js = load(jsFile);

/** A shape signature: type names, struct keys and list element shapes. */
function shape(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `[${[...new Set(v.map(shape))].join('|')}]`;
  if (typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${k}:${shape((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return typeof v;
}

console.log('## top-level fields');
for (const k of [...new Set([...Object.keys(py), ...Object.keys(js)])].filter((k) => k !== 'attributes')) {
  const a = stringify(py[k]);
  const b = stringify(js[k]);
  console.log(`${a === b ? '  ' : '≠ '}${k}: python ${a ?? '(absent)'} | matterjs ${b ?? '(absent)'}`);
}

const pa = py.attributes;
const ja = js.attributes;
const onlyPy = Object.keys(pa).filter((p) => !(p in ja));
const onlyJs = Object.keys(ja).filter((p) => !(p in pa));
const both = Object.keys(pa).filter((p) => p in ja);
console.log(`\n## attribute paths: python ${Object.keys(pa).length}, matterjs ${Object.keys(ja).length}, both ${both.length}`);
console.log(`only in python (${onlyPy.length}): ${onlyPy.join(' ')}`);
console.log(`only in matterjs (${onlyJs.length}): ${onlyJs.join(' ')}`);

const shapeDiffs = both.filter((p) => shape(pa[p]) !== shape(ja[p]));
console.log(`\n## shape differences (${shapeDiffs.length})`);
for (const p of shapeDiffs) console.log(`${p}\n  python   ${stringify(pa[p]).slice(0, 240)}\n  matterjs ${stringify(ja[p]).slice(0, 240)}`);

const valueDiffs = both.filter((p) => !shapeDiffs.includes(p) && stringify(pa[p]) !== stringify(ja[p]));
console.log(`\n## value differences, same shape (${valueDiffs.length})`);
for (const p of valueDiffs) console.log(`${p}: python ${stringify(pa[p]).slice(0, 120)} | matterjs ${stringify(ja[p]).slice(0, 120)}`);

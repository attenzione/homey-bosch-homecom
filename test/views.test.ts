/**
 * The sign-in view exists twice, for pairing and for repair, because Homey
 * serves each from its own folder. The copies must differ only in their mode.
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('sign-in views', () => {
  it('differ only in their mode', () => {
    const pair = read('drivers/purifier/pair/login.html');
    const repair = read('drivers/purifier/repair/login.html');
    expect(pair).toContain("const MODE = 'pair';");
    expect(repair).toBe(pair.replace("const MODE = 'pair';", "const MODE = 'repair';"));
  });

  it('use only strings that exist', () => {
    const locale = JSON.parse(read('locales/en.json')) as Record<string, Record<string, string>>;
    const files = ['drivers/purifier/pair/login.html', 'settings/index.html'];
    const keys = files.flatMap((file) =>
      [...read(file).matchAll(/data-i18n(?:-placeholder)?="([^"]+)"|__\('([^']+)'\)/g)].map((m) => m[1] ?? m[2]!)
    );
    const settingsKeys = [...read('settings/index.html').matchAll(/\bt\('([^']+)'\)/g)].map((m) => `settings.${m[1]!}`);
    for (const key of [...keys, ...settingsKeys]) {
      const [group, name] = key.split('.') as [string, string];
      expect(locale[group]?.[name], key).toBeTypeOf('string');
    }
  });
});

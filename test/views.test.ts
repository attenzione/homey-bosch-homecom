/**
 * The settings page's sign-in view uses only strings the locale has.
 */

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('sign-in views', () => {
  it('use only strings that exist', () => {
    const locale = JSON.parse(read('locales/en.json')) as Record<string, Record<string, string>>;
    const page = read('settings/index.html');
    const keys = [...page.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"|__\('([^']+)'\)/g)].map((m) => m[1] ?? m[2]!);
    const settingsKeys = [...page.matchAll(/\bt\('([^']+)'\)/g)].map((m) => `settings.${m[1]!}`);
    for (const key of [...keys, ...settingsKeys]) {
      const [group, name] = key.split('.') as [string, string];
      expect(locale[group]?.[name], key).toBeTypeOf('string');
    }
  });
});

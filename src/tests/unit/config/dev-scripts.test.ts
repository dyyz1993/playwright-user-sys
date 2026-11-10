import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const packageJson = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf-8')) as {
  scripts: Record<string, string>;
};

describe('development scripts', () => {
  it.each(['dev:env', 'dev:server', 'dev:machine'])(
    'loads the development environment natively for %s',
    (scriptName) => {
      expect(packageJson.scripts[scriptName]).toContain('--env-file=.env.dev');
    }
  );

  it('no longer relies on the removed dotenv CLI', () => {
    const developmentScripts = Object.entries(packageJson.scripts)
      .filter(([name]) => name.startsWith('dev:'))
      .map(([, command]) => command);

    expect(developmentScripts).not.toHaveLength(0);
    for (const command of developmentScripts) {
      expect(command).not.toContain('dotenv -e');
    }
  });
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dir = path.join(root, 'commands');

describe('generated command front matter', () => {
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md'))) {
    it(`${file} parses as YAML and keeps its description`, () => {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      assert.ok(match, 'has front matter');
      const meta = load(match[1]);
      assert.equal(typeof meta.description, 'string');
      assert.ok(meta.description.length > 0);
      const toml = fs.readFileSync(path.join(dir, file.replace(/\.md$/, '.toml')), 'utf8');
      assert.ok(toml.includes(`description="""${meta.description}"""`), 'TOML description matches, unquoted');
    });
  }
});

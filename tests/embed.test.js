import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Embedder, dot } from '../src/embed.js';

const model = 'build/model.bin';
test('semantic similarity ranks paraphrases above unrelated text', { skip: !fs.existsSync(model) && 'run npm run build first' }, () => {
  const e = new Embedder(fs.readFileSync(model));
  const q = e.embed('How do I reset my VPN password?');
  const near = e.embed('Steps to change the credentials for the remote access client');
  const far = e.embed('Quarterly revenue grew by twelve percent');
  assert.ok(dot(q, near) > dot(q, far) + 0.2);
  assert.ok(Math.abs(dot(q, q) - 1) < 1e-5);
  assert.equal(e.embed('   '), null);
});

test('WordPiece tokenisation handles accents and subwords', { skip: !fs.existsSync(model) && 'run npm run build first' }, () => {
  const e = new Embedder(fs.readFileSync(model));
  const ids = e.tokenize('Café unaffordable');
  assert.ok(ids.length >= 3);
  assert.deepEqual(e.tokenize('café'), e.tokenize('cafe'));
});

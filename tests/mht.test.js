import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseMht } from '../src/importers/mht.js';

test('parses MHT html and resources', () => {
  const r = parseMht(new Uint8Array(fs.readFileSync('tests/fixtures/page.mht')));
  assert.match(r.html, /VPN Runbook/);
  assert.match(r.html, /Café/); // quoted-printable utf-8
  assert.match(r.html, /reconnect/); // soft line break joined
  assert.equal(r.url, 'https://example.org/runbook');
  assert.ok(r.resources.get('https://example.org/diagram.png').bytes.length > 10);
});

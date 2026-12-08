import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NoteIndex } from '../src/notes.js';
import { SearchEngine } from '../src/search.js';
import { Embedder } from '../src/embed.js';
import { SparseEncoder } from '../src/sparse.js';
import { Vocabulary, VOCAB_STARTER } from '../src/vocab.js';

// Made-up policy notes (no real client data).
const NOTES = {
  'JobSeeker Payment.md': '---\nphrasings: [looking for work payment]\n---\n## Question\nCan someone get JobSeeker Payment while studying part time?\n\n## Answer\nUsually yes, if they meet mutual obligation requirements.\n',
  'Carer Allowance.md': '## Question\nWho can get Carer Allowance?\n\n## Answer\nA person giving daily care to someone with a disability or medical condition.\n',
  'Family Tax Benefit.md': '## Question\nHow is Family Tax Benefit Part A worked out?\n\n## Answer\nBased on family income and the number and age of children.\n',
  'Change of address.md': '## Question\nHow does a client update their address?\n\n## Answer\nOnline account, app, or phone. Confirm identity first.\n',
  'Overpayments.md': '## Question\nWhat happens when a payment was more than it should have been?\n\n## Answer\nAn overpayment is raised and a repayment arrangement can be set up.\n',
};

function engine() {
  const idx = new NoteIndex();
  for (const [p, t] of Object.entries(NOTES)) idx.set(p, t);
  const s = new SearchEngine(idx);
  s.setVocabulary(VOCAB_STARTER);
  for (const p of idx.notes.keys()) s.upsertKeyword(p);
  return s;
}
const top = (s, q, mode = 'keyword') => s.search(q, mode)[0]?.path;

test('vocabulary parses two-way groups and one-way rules', () => {
  const v = new Vocabulary('- JobSeeker Payment = JSP, Newstart\n- dole -> JobSeeker Payment\nplain = ignored\n- `A = B` ignored\n');
  assert.deepEqual(v.segments('jsp rules').map((s) => s.text), ['jsp', 'rules']);
  assert.ok(v.segments('dole')[0].alts.includes('jobseeker payment'));
  assert.equal(v.segments('jobseeker payment')[0].alts.includes('dole'), false);
  assert.deepEqual(v.mentions('Talked about Newstart today'), ['JobSeeker Payment']);
  assert.equal(v.size, 2);
});

test('keyword search expands acronyms and lay terms', () => {
  const s = engine();
  assert.equal(top(s, 'FTB part A'), 'Family Tax Benefit.md');
  assert.equal(top(s, 'dole while studying'), 'JobSeeker Payment.md');
  assert.equal(top(s, 'debt repayment'), 'Overpayments.md');
});

test('keyword search tolerates misspellings and word forms', () => {
  const s = engine();
  assert.equal(top(s, 'carers alowance'), 'Carer Allowance.md');
  assert.equal(top(s, 'jobseeka'), 'JobSeeker Payment.md');
  assert.equal(top(s, 'adress update'), 'Change of address.md');
  assert.equal(top(s, 'looking for work'), 'JobSeeker Payment.md'); // client phrasing in `phrasings`
});

const ok = fs.existsSync('build/model.bin') && fs.existsSync('build/sparse.bin');
test('sparse and semantic retrieval find paraphrases', { skip: !ok && 'run npm run build first' }, () => {
  const s = engine();
  const e = new Embedder(fs.readFileSync('build/model.bin'));
  s.setEmbedder(e);
  s.setSparse(new SparseEncoder(fs.readFileSync('build/sparse.bin'), e));
  for (const p of s.index.notes.keys()) s.upsertVector(p);
  assert.equal(s.lexical('allowance for caring')[0].path, 'Carer Allowance.md');
  assert.equal(top(s, 'I moved house', 'hybrid'), 'Change of address.md');
  assert.equal(top(s, 'how much family tax will I get for my kids', 'hybrid'), 'Family Tax Benefit.md');
});

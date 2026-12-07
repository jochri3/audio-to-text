#!/usr/bin/env node
// Simple OpenAI connectivity/quota check script
// - Default: non-billable auth check via models.list()
// - Optional: pass --billable to run a tiny embeddings call

const path = require('path');
try {
  // Load .env from project root if present
  require('dotenv').config({ path: path.resolve(process.cwd(), '.env') });
} catch (_) {}

const OpenAI = require('openai');

async function main() {
  const args = process.argv.slice(2);
  const doBillable = args.includes('--billable');

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error('Missing OPENAI_API_KEY in environment or .env');
    process.exit(1);
  }

  const clientOptions = { apiKey };
  if (process.env.OPENAI_BASE_URL) clientOptions.baseURL = process.env.OPENAI_BASE_URL;
  if (process.env.OPENAI_ORG_ID) clientOptions.organization = process.env.OPENAI_ORG_ID;

  const openai = new OpenAI(clientOptions);

  console.log('1) Checking key with models.list() (non-billable)...');
  try {
    const list = await openai.models.list();
    const count = Array.isArray(list?.data) ? list.data.length : 0;
    const sample = (list?.data || []).slice(0, 5).map(m => m.id);
    console.log(`   ✔ Auth OK. Models available: ${count}`);
    if (sample.length) console.log('   Example models:', sample.join(', '));
  } catch (err) {
    const status = err?.status || err?.response?.status;
    const message = err?.message || err?.response?.data || String(err);
    console.error(`   ✖ Models list failed${status ? ` (HTTP ${status})` : ''}: ${message}`);
    console.error('   Tip: Project-scoped keys may block billing endpoints, but models.list() should still work.');
    process.exit(1);
  }

  if (!doBillable) {
    console.log('\nDone. (No billable calls were made)');
    return;
  }

  console.log('\n2) Running tiny embeddings call (billable)...');
  try {
    const model = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
    const res = await openai.embeddings.create({ model, input: 'ping' });
    const dim = res?.data?.[0]?.embedding?.length || 0;
    console.log(`   ✔ Embedding OK. Model: ${model}. Dim: ${dim}`);
    console.log('   Inference succeeded — key is active and has quota.');
  } catch (err) {
    const status = err?.status || err?.response?.status;
    const message = err?.message || err?.response?.data || String(err);
    console.error(`   ✖ Embedding failed${status ? ` (HTTP ${status})` : ''}: ${message}`);
    const lower = (message || '').toLowerCase();
    if (lower.includes('insufficient_quota') || lower.includes('exceeded') || lower.includes('insufficient')) {
      console.error('   Likely cause: insufficient quota or billing issue.');
    }
    process.exit(2);
  }
}

main().catch((e) => {
  console.error('Unexpected error:', e);
  process.exit(1);
});


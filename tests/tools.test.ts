import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEvidenceTools } from '../orchestrator/src/tools.ts';
import { seeded } from './helpers.ts';

const queryQuoteEvents = async () => buildEvidenceTools(await seeded()).find((tool) => tool.schema.name === 'queryQuoteEvents')!;

test('queryQuoteEvents accepts numbers sent as strings, and rejects anything else', async () => {
  const tool = await queryQuoteEvents();
  assert.equal(((await tool.run({ httpStatus: '500', limit: '1' })) as unknown[]).length, 1);
  assert.equal(((await tool.run({ orderType: 'priority', httpStatus: 500 })) as unknown[]).length, 2);
  await assert.rejects(tool.run({ httpStatus: 'five hundred' }), /httpStatus must be a number/);
  await assert.rejects(tool.run({ limit: '' }), /limit must be a number/);
  await assert.rejects(tool.run({ orderType: 'express' }), /orderType must be standard or priority/);
});

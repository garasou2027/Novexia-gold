import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DATA_EXEC_LIMITS,
  detectInputType,
  executeDataOperation,
  registerExecutionHandler,
} from './dataExecutionEngine.ts';

describe('dataExecutionEngine', () => {
  it('detects JSON, INSTRUCTION, PARAMS, TEXT, and FILE cleanly', () => {
    assert.equal(detectInputType('{"a":1}'), 'JSON');
    assert.equal(detectInputType('{"operation":"VALIDATE_JSON","payload":{"x":1}}'), 'INSTRUCTION');
    assert.equal(detectInputType('host=localhost\nport=3000'), 'PARAMS');
    assert.equal(detectInputType('Bonjour NOVEXIA'), 'TEXT');
    assert.equal(detectInputType('anything', 'notes.txt'), 'FILE');
  });

  it('validates and formats JSON accurately', async () => {
    const res = await executeDataOperation('FORMAT_JSON', {
      rawInput: '{"z":1,"a":{"d":4,"b":2}}',
      inputType: 'JSON',
    });
    assert.equal(res.status, 'SUCCESS');
    assert.equal(res.output, '{\n  "a": {\n    "b": 2,\n    "d": 4\n  },\n  "z": 1\n}');
  });

  it('returns clear error on invalid JSON', async () => {
    const res = await executeDataOperation('VALIDATE_JSON', {
      rawInput: '{bad json',
      inputType: 'JSON',
    });
    assert.equal(res.status, 'ERROR');
    assert.ok(res.errorMessage.length > 0);
  });

  it('parses key=value params and flags duplicates as WARNING', async () => {
    const res = await executeDataOperation('PARSE_PARAMS', {
      rawInput: '# comment\nmode=SIMULATION\nmode=LIVE\nretries=3',
      inputType: 'PARAMS',
    });
    assert.equal(res.status, 'WARNING');
    const parsed = JSON.parse(res.output) as { params: Record<string, string>; duplicates: string[] };
    assert.equal(parsed.params.retries, '3');
    assert.deepEqual(parsed.duplicates, ['mode']);
  });

  it('dispatches safe declarative instruction and rejects unknown operations', async () => {
    const ok = await executeDataOperation('STRUCTURED_INSTRUCTION', {
      rawInput: JSON.stringify({ operation: 'EXTRACT_KEYS', payload: { user: { name: 'Ada' } } }),
      inputType: 'INSTRUCTION',
    });
    assert.equal(ok.status, 'SUCCESS');
    assert.ok(ok.output.includes('user.name : string'));

    const denied = await executeDataOperation('STRUCTURED_INSTRUCTION', {
      rawInput: JSON.stringify({ operation: 'SHELL_EXEC', payload: 'ls' }),
      inputType: 'INSTRUCTION',
    });
    assert.equal(denied.status, 'ERROR');
  });

  it('rejects oversized inputs beyond DATA_EXEC_LIMITS.maxRawInputLength', async () => {
    const huge = 'x'.repeat(DATA_EXEC_LIMITS.maxRawInputLength + 1);
    const res = await executeDataOperation('ANALYZE_TEXT', {
      rawInput: huge,
      inputType: 'TEXT',
    });
    assert.equal(res.status, 'ERROR');
  });

  it('supports plugging in custom handlers via registerExecutionHandler', async () => {
    registerExecutionHandler({
      id: 'TEST_UPPER',
      label: 'Test Majuscules',
      description: 'Handler de test',
      builtIn: false,
      execute: ({ rawInput }) => ({
        status: 'SUCCESS',
        summary: 'Converti',
        output: rawInput.toUpperCase(),
      }),
    });
    const res = await executeDataOperation('TEST_UPPER', {
      rawInput: 'novexia',
      inputType: 'TEXT',
    });
    assert.equal(res.status, 'SUCCESS');
    assert.equal(res.output, 'NOVEXIA');
  });
});

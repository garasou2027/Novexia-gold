import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSseBlocks } from './xauusdApi.ts';

test('parseSseBlocks ignores keep-alive comments and parses step/result/error events', () => {
  const chunk =
    ': stream-open\n\n' +
    'event: step\ndata: {"step":1,"label":"Connect"}\n\n' +
    ': keepalive\n\n' +
    'event: result\ndata: {"direction":"NO TRADE"}\n\n';

  const parsed = parseSseBlocks(chunk);
  assert.equal(parsed.rest, '');
  assert.equal(parsed.events.length, 2);
  assert.equal(parsed.events[0].event, 'step');
  assert.equal(JSON.parse(parsed.events[0].data).step, 1);
  assert.equal(parsed.events[1].event, 'result');
  assert.equal(JSON.parse(parsed.events[1].data).direction, 'NO TRADE');
});

test('parseSseBlocks preserves incomplete trailing chunks and handles CRLF line endings', () => {
  const part1 = 'event: step\r\ndata: {"step":2}\r\n\r\nevent: err';
  const r1 = parseSseBlocks(part1);
  assert.equal(r1.events.length, 1);
  assert.equal(r1.events[0].event, 'step');
  assert.equal(r1.rest, 'event: err');

  const part2 = r1.rest + 'or\r\ndata: {"message":"Flux indisponible"}\r\n\r\n';
  const r2 = parseSseBlocks(part2);
  assert.equal(r2.rest, '');
  assert.equal(r2.events.length, 1);
  assert.equal(r2.events[0].event, 'error');
  assert.equal(JSON.parse(r2.events[0].data).message, 'Flux indisponible');
});

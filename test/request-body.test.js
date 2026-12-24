'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { readBody, MAX_BODY_BYTES } = require('../request-body');

function parse(raw, limit) {
  const stream = new PassThrough();
  const result = readBody(stream, limit);
  stream.end(raw);
  return result;
}

test('合法对象及空请求体保持兼容', async () => {
  assert.deepEqual(await parse('{"name":"你好"}'), { name: '你好' });
  assert.deepEqual(await parse(''), {});
});
test('分块 UTF8 按字节合并而不损坏字符', async () => {
  const stream = new PassThrough();
  const result = readBody(stream);
  const bytes = Buffer.from('{"name":"你好"}');
  stream.write(bytes.subarray(0, 10));
  stream.end(bytes.subarray(10));
  assert.deepEqual(await result, { name: '你好' });
});
test('非法 JSON 返回 400', async () => {
  await assert.rejects(parse('{broken'), { statusCode: 400 });
});
test('拒绝 null、数组和原始类型', async () => {
  for (const raw of ['null', '[]', '"text"', '123', 'true', 'false']) {
    await assert.rejects(parse(raw), { statusCode: 400, message: '请求体必须是 JSON 对象' });
  }
});
test('恰好达到字节上限可解析，多一字节返回 413', async () => {
  const raw = '{"x":"你"}';
  const length = Buffer.byteLength(raw);
  assert.deepEqual(await parse(raw, length), { x: '你' });
  await assert.rejects(parse(raw, length - 1), { statusCode: 413 });
});
test('默认限额为 1000000 字节，字符未超限的多字节请求仍被拒绝', async () => {
  assert.equal(MAX_BODY_BYTES, 1_000_000);
  const raw = JSON.stringify({ x: '你'.repeat(400_000) });
  assert.ok(raw.length < MAX_BODY_BYTES);
  assert.ok(Buffer.byteLength(raw) > MAX_BODY_BYTES);
  await assert.rejects(parse(raw), { statusCode: 413 });
});
test('分块超限后不销毁连接并忽略后续数据', async () => {
  const stream = new PassThrough();
  const result = readBody(stream, 4);
  const rejection = assert.rejects(result, { statusCode: 413 });
  stream.write('123');
  stream.write('45');
  assert.equal(stream.destroyed, false);
  stream.end('more data');
  await rejection;
});
test('中断及流错误拒绝 Promise 而不挂起', async () => {
  const aborted = new PassThrough();
  const abortedResult = assert.rejects(readBody(aborted), { statusCode: 400 });
  aborted.emit('aborted');
  await abortedResult;
  const broken = new PassThrough();
  const brokenResult = assert.rejects(readBody(broken), { message: 'test stream error' });
  broken.emit('error', new Error('test stream error'));
  await brokenResult;
});

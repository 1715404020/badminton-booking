'use strict';

// 沿用原先的 1e6 限额，改为准确的字节数（不是 UTF-16 字符数）。
const MAX_BODY_BYTES = 1_000_000;

function bodyError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

// 超限立即释放缓冲，但继续消费流，避免销毁连接而无法返回明确的 413。
function readBody(request, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    function fail(error) {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(error);
    }
    request.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) return fail(bodyError(413, '请求体过大'));
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      chunks.length = 0;
      let body;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return fail(bodyError(400, '请求体不是合法 JSON'));
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        return fail(bodyError(400, '请求体必须是 JSON 对象'));
      }
      settled = true;
      resolve(body);
    });
    request.on('aborted', () => fail(bodyError(400, '请求体传输中断')));
    request.on('error', fail);
  });
}

module.exports = { readBody, MAX_BODY_BYTES };

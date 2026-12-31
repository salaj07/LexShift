// Access control: a user can only reach their own documents and socket events.
// Needs no Redis, MongoDB or AWS: they are stubbed through require.cache. The
// socket tests speak the Socket.IO protocol with Node's own fetch and WebSocket.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const cookieParser = require('cookie-parser');
const { EventEmitter } = require('node:events');
const jwt = require('jsonwebtoken');
const { Types, isObjectIdOrHexString } = require('mongoose');

process.env.JWT_SECRET = 'test-secret';
delete process.env.CLIENT_URL;

const stub = (request, exports) => {
  const filename = require.resolve(request);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
};

const alice = new Types.ObjectId();
const bob = new Types.ObjectId();
const doc = {
  _id: new Types.ObjectId().toString(),
  userId: alice.toString(),
  originalName: 'paper.pdf',
  status: 'Completed',
  convertedS3Key: 'converted/paper.pdf',
};

// Behaves like a Mongoose query: a malformed _id rejects with a CastError
const query = (filter) => ({
  select() { return this; },
  then(resolve, reject) {
    const run = async () => {
      if (!isObjectIdOrHexString(filter._id)) throw new Error('CastError');
      const found = Object.entries(filter).every(([k, v]) => String(doc[k]) === String(v));
      return found ? doc : null;
    };
    return run().then(resolve, reject);
  },
});

const s3Calls = [];
let redis;

stub('bullmq', { Queue: class {} });
stub('ioredis', class extends EventEmitter {
  constructor() { super(); redis = this; }
  subscribe() {}
});
stub('../src/utils/logger', { info() {}, warn() {}, error() {} });
stub('../src/models/document.model', {
  findById: (id) => query({ _id: id }),
  findOne: (filter) => query(filter),
});
stub('../src/services/storage/s3.service.storage', {
  upload: { single: () => (req, res, next) => next() },
  s3: {
    send: async (command) => {
      s3Calls.push(command);
      return { Body: { pipe: (res) => res.end() } };
    },
  },
});

const { getStatus, getResult } = require('../src/controller/doc.controller');
const { initializeSockets, getIO } = require('../src/sockets/index');

// ── REST handlers ────────────────────────────────────────────────────────────

const call = async (handler, userId, docId) => {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader() {},
    end() { this.ended = true; },
  };
  await handler({ params: { docId }, user: { _id: userId } }, res);
  return res;
};

test('owner can read status and download', async () => {
  s3Calls.length = 0;
  const status = await call(getStatus, alice, doc._id);
  assert.equal(status.statusCode, 200);
  assert.equal(status.body.status, 'Completed');

  const result = await call(getResult, alice, doc._id);
  assert.equal(result.statusCode, 200);
  assert.ok(result.ended);
  assert.equal(s3Calls.length, 1);
});

for (const [name, userId, docId] of [
  ['another user', bob, doc._id],
  ['a malformed ID', alice, 'not-an-id'],
]) {
  test(`${name} gets 404 and S3 is not called`, async () => {
    s3Calls.length = 0;
    for (const handler of [getStatus, getResult]) {
      const res = await call(handler, userId, docId);
      assert.equal(res.statusCode, 404);
      assert.deepEqual(res.body, { message: 'Document not found' });
    }
    assert.equal(s3Calls.length, 0);
  });
}

test('every document route answers 401 when signed out', { timeout: 5000 }, async (t) => {
  const app = express().use(cookieParser()).use('/docs', require('../src/routes/doc.routes'));
  const api = app.listen(0, '127.0.0.1');
  t.after(() => api.close());
  await new Promise((resolve) => api.once('listening', resolve));

  for (const [method, path] of [['POST', 'upload'], ['GET', `status/${doc._id}`], ['GET', `result/${doc._id}`]]) {
    for (const cookie of ['', 'token=junk']) {
      const url = `http://127.0.0.1:${api.address().port}/docs/${path}`;
      const res = await fetch(url, { method, headers: { cookie } });
      assert.equal(res.status, 401, `${method} /${path} with cookie "${cookie}"`);
    }
  }
});

// ── Sockets ──────────────────────────────────────────────────────────────────

const server = http.createServer();
initializeSockets(server);
const listening = new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
after(() => getIO().close());

const cookieFor = (id, secret = process.env.JWT_SECRET, expiresIn = '7d') =>
  `token=${jwt.sign({ id: id.toString() }, secret, { expiresIn })}`;

// Minimal Socket.IO client. Resolves once the engine session is open and the
// namespace CONNECT packet has been sent; next() returns one packet at a time.
const open = async (transport, headers) => {
  await listening;
  const path = `127.0.0.1:${server.address().port}/socket.io/?EIO=4&transport=${transport}`;
  const packets = [];
  let client;

  if (transport === 'websocket') {
    const ws = new WebSocket(`ws://${path}`, { headers });
    let wake = () => {};
    ws.onmessage = ({ data }) => { packets.push(data); wake(); };
    ws.onerror = ws.onclose = () => { packets.push('closed'); wake(); };
    client = {
      send: (packet) => ws.send(packet),
      next: async () => {
        while (!packets.length) await new Promise((resolve) => { wake = resolve; });
        return packets.shift();
      },
      close: () => ws.close(),
    };
  } else {
    let url = `http://${path}`;
    const request = async (options) => {
      const res = await fetch(url, { headers, ...options });
      return res.ok ? res.text() : 'closed';
    };
    client = {
      send: (packet) => request({ method: 'POST', body: packet }),
      next: async () => {
        if (!packets.length) packets.push(...(await request()).split('\x1e'));
        return packets.shift();
      },
      close: () => client.send('1'),
    };
    const handshake = await client.next();
    if (handshake === 'closed') return client;
    url += `&sid=${JSON.parse(handshake.slice(1)).sid}`;
    await client.send('40');
    return client;
  }

  if ((await client.next()) !== 'closed') client.send('40');
  return client;
};

for (const transport of ['polling', 'websocket']) {
  test(`${transport}: no token or a bad token is rejected`, { timeout: 5000 }, async () => {
    for (const cookie of ['', 'token=junk', cookieFor(alice, 'wrong-secret')]) {
      const client = await open(transport, { cookie });
      const reply = await client.next();
      await client.close();
      assert.match(reply, /^44.*Unauthorized/, `cookie "${cookie}" got ${reply}`);
    }
  });

  test(`${transport}: a user receives only their own events`, { timeout: 5000 }, async () => {
    const connected = new Promise((resolve) => getIO().once('connection', resolve));
    const client = await open(transport, { cookie: cookieFor(alice) });
    assert.match(await client.next(), /^40/);

    // Try to join Bob's room, and wait until the server has seen the attempt
    const socket = await connected;
    const seen = new Promise((resolve) => socket.on('joinRoom', resolve));
    await client.send(`42["joinRoom","${bob}"]`);
    await seen;

    // Bob's event is published first, so it would arrive first if it leaked
    for (const [userId, docId] of [[bob, 'bobs-doc'], [alice, 'alices-doc']]) {
      const message = JSON.stringify({ docId, userId: userId.toString(), status: 'Completed' });
      redis.emit('message', 'lexshift:progress', message);
    }
    const event = await client.next();
    await client.close();
    assert.equal(event, '42["progressUpdate",{"docId":"alices-doc","status":"Completed"}]');
  });

  test(`${transport}: the socket is closed when the token expires`, { timeout: 5000 }, async () => {
    const client = await open(transport, { cookie: cookieFor(alice, undefined, 2) });
    assert.match(await client.next(), /^40/);
    assert.match(await client.next(), /^(1|41|closed)$/);
  });

  test(`${transport}: another web origin is refused despite a valid cookie`, { timeout: 5000 }, async () => {
    const client = await open(transport, { cookie: cookieFor(alice), origin: 'http://evil.example' });
    assert.equal(await client.next(), 'closed');
  });
}

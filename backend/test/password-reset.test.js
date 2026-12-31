// Password reset through the real routes and the real User schema. The database
// is one saved object, and writes keep only what the schema declares.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const express = require('express');

process.env.JWT_SECRET = 'test-secret';

const stub = (request, exports) => {
  const filename = require.resolve(request);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
};
const pass = (req, res, next) => next();

let sentCode;
stub('../src/services/email.service', { sendOTP: async (email, otp) => { sentCode = otp; } });
stub('../src/services/passport.service', { authenticate: () => pass });
stub('../src/middlewares/rateLimiter.middleware', { authLimiter: pass, otpLimiter: pass });
stub('../src/utils/logger', { info() {}, warn() {}, error() {} });

const User = require('../src/models/user.model');
const email = 'alice@example.com';
let saved;
User.findOne = async (filter) => (filter.email === saved.email ? User.hydrate(saved) : null);
User.updateOne = async (filter, { $set = {}, $inc = {} }) => {
  const matches = Object.entries(filter).every(([key, value]) => (
    value?.$lt === undefined ? String(saved[key] ?? null) === String(value) : saved[key] < value.$lt
  ));
  if (!matches) return { modifiedCount: 0 };
  const doc = User.hydrate(saved);
  doc.set($set);
  for (const [key, by] of Object.entries($inc)) doc.set(key, saved[key] + by);
  saved = doc.toObject();
  return { modifiedCount: 1 };
};

let server;
before(async () => {
  const app = express().use(express.json()).use('/auth', require('../src/routes/auth.routes'));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
});
after(() => server.close());

beforeEach(async () => {
  sentCode = undefined;
  const password = await bcrypt.hash('old-password', 4);
  saved = new User({ username: 'alice', email, password, isVerified: true }).toObject();
});

const post = async (path, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/auth/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.status;
};
const reset = (otp, newPassword = 'new-password') => post('reset-password', { email, otp, newPassword });

test('the emailed code sets a new password, once', async () => {
  assert.equal(await post('forgot-password', { email }), 200);
  assert.match(sentCode, /^\d{6}$/);

  assert.equal(await reset(sentCode), 200);
  assert.equal(await post('login', { email, password: 'old-password' }), 400);
  assert.equal(await post('login', { email, password: 'new-password' }), 200);

  assert.equal(await reset(sentCode, 'another-password'), 400);
});

test('a wrong, expired or never requested code changes nothing', async () => {
  const before = saved.password;
  assert.equal(await reset('123456'), 400);

  await post('forgot-password', { email });
  assert.equal(await reset(sentCode === '111111' ? '222222' : '111111'), 400);

  saved.resetOtpExpiry = new Date(Date.now() - 1000);
  assert.equal(await reset(sentCode), 400);
  assert.equal(saved.password, before);
});

test('five wrong codes block the right one, and a new request does not help', async () => {
  await post('forgot-password', { email });
  const wrong = sentCode === '111111' ? '222222' : '111111';
  for (let i = 0; i < 3; i += 1) assert.equal(await reset(wrong), 400);

  await post('forgot-password', { email });
  const wrongAgain = sentCode === '111111' ? '222222' : '111111';
  for (let i = 0; i < 2; i += 1) assert.equal(await reset(wrongAgain), 400);
  assert.equal(await reset(sentCode), 429);
  assert.equal(await post('forgot-password', { email }), 429);

  // Once the code has run out, the count starts again
  saved.resetOtpExpiry = new Date(Date.now() - 1000);
  assert.equal(await post('forgot-password', { email }), 200);
  assert.equal(await reset(sentCode), 200);
});

test('one code used twice at the same moment works once', async () => {
  await post('forgot-password', { email });
  const statuses = await Promise.all([reset(sentCode, 'password-one'), reset(sentCode, 'password-two')]);
  assert.deepEqual(statuses.sort(), [200, 400]);
});

test('resetting also verifies an account that never confirmed its email', async () => {
  saved.isVerified = false;
  await post('forgot-password', { email });
  assert.equal(await reset(sentCode), 200);
  assert.equal(await post('login', { email, password: 'new-password' }), 200);
});

test('short passwords and values that are not text are refused', async () => {
  await post('forgot-password', { email });
  for (const body of [
    { email, otp: sentCode, newPassword: '' },
    { email, otp: sentCode, newPassword: '12345' },
    { email, otp: sentCode },
    { email: { $ne: null }, otp: sentCode, newPassword: 'new-password' },
  ]) {
    assert.equal(await post('reset-password', body), 400, JSON.stringify(body.newPassword));
  }
  assert.equal(await post('forgot-password', { email: { $ne: null } }), 400);
});

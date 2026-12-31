// Signing in with Google when an account with the same email already exists.
const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';

const User = require('../src/models/user.model');
const passport = require('../src/services/passport.service');

const email = 'alice@example.com';
const profile = { id: 'google-1', displayName: 'Alice', emails: [{ value: email }], photos: [{ value: 'photo' }] };

const signIn = (existing) => new Promise((resolve, reject) => {
  let saved;
  User.findOne = async () => User.hydrate(existing);
  User.prototype.save = async function save() { saved = this.toObject(); };
  passport._strategy('google')._verify('', '', profile, (error) => (error ? reject(error) : resolve(saved)));
});
const account = (isVerified) => new User({ username: 'x', email, password: 'hash', isVerified }).toObject();

test('a password set before the email was confirmed is removed', async () => {
  const saved = await signIn(account(false));
  assert.equal(saved.googleId, 'google-1');
  assert.equal(saved.password, undefined);
});

test('a confirmed account keeps its password', async () => {
  const saved = await signIn(account(true));
  assert.equal(saved.googleId, 'google-1');
  assert.equal(saved.password, 'hash');
});

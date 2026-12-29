const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('./index');
const { issue } = require('./sessions');
const Chat = require('./models/Chat');
const Story = require('./models/Story');
const alice = 'a'.repeat(24);
const bob = 'b'.repeat(24);
let server, base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(() => server.close());
const call = (path, token, method = 'GET') => fetch(base + path, {
  method, headers: token ? { Authorization: 'Bearer ' + token } : {},
});
test('no anonymous reads or uploads', async () => {
  for (const path of ['/users/search', '/posts/feed', '/stories/user/' + bob, '/messages/' + bob]) {
    assert.equal((await call(path)).status, 401);
  }
  assert.equal((await call('/posts/upload', null, 'POST')).status, 401);
  assert.equal((await call('/posts/feed', '0'.repeat(64))).status, 401);
});
test('private paths enforce the authenticated actor', async () => {
  const token = issue(alice);
  for (const path of ['/chats/', '/stories/feed/']) {
    assert.equal((await call(path + bob, token)).status, 403);
  }
});
test('only chat participants can read messages', async t => {
  t.mock.method(Chat, 'exists', async filter => {
    assert.deepEqual(filter, { _id: bob, participants: alice });
    return null;
  });
  assert.equal((await call('/messages/' + bob, issue(alice))).status, 403);
});
test('only story owner can read viewer list', async t => {
  t.mock.method(Story, 'findById', () => ({
    populate: () => ({ populate: async () => ({ user: { _id: bob }, viewers: [] }) }),
  }));
  const path = '/stories/' + alice + '/viewers';
  assert.equal((await call(path, issue(alice))).status, 403);
  assert.equal((await call(path, issue(bob))).status, 200);
});
test('logout revokes the token', async () => {
  const token = issue(alice);
  assert.equal((await call('/users/logout', token, 'POST')).status, 204);
  assert.equal((await call('/users/logout', token, 'POST')).status, 401);
});
test('sign-in issues a usable token without leaking a password hash', async t => {
  const User = require('./models/User');
  const bcrypt = require('bcryptjs');
  const password = require('node:crypto').randomUUID();
  const email = 'demo@example.invalid';
  const hash = await bcrypt.hash(password, 4);
  t.mock.method(User, 'findOne', async () => ({ _id: alice, email, password: hash }));
  t.mock.method(User, 'findById', () => ({
    select(fields) {
      assert.equal(fields, '-password -email');
      return this;
    },
    populate() { return this; },
    _id: alice,
    toObject: () => ({ _id: alice, username: 'demo' }),
  }));
  const response = await fetch(base + '/users/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.user.password, undefined);
  assert.equal((await call('/users/logout', result.token, 'POST')).status, 204);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Writable } = require('node:stream');
const mongoose = require('mongoose');
const cloud = require('cloudinary').v2;
const app = require('./index');

// Never connect to a configured production database. Use a fresh database name.
test('social API with MongoDB and simulated media storage', {
  skip: !process.env.TEST_MONGO_PORT,
}, async t => {
  const port = Number(process.env.TEST_MONGO_PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  const dbName = 'test_' + randomUUID().replaceAll('-', '');
  await mongoose.connect('mongodb://127.0.0.1:' + port + '/' + dbName);
  t.after(async () => {
    if (mongoose.connection.name === dbName) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  t.mock.method(cloud.uploader, 'upload_stream', (opts, done) => new Writable({
    write(chunk, enc, cb) { cb(); },
    final(cb) {
      const id = randomUUID();
      done(null, { secure_url: 'https://example.invalid/' + id, public_id: id });
      cb();
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port + '/api';
  async function call(method, path, session, body, status = 200) {
    const headers = {};
    if (session) headers.Authorization = 'Bearer ' + session.token;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch(root + path, { method, headers, body });
    const raw = await response.text();
    assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status);
    if (!path.startsWith('/users/login') && !path.startsWith('/users/register')) {
      assert.doesNotMatch(raw, /"(password|email|token)"\s*:/);
    }
    return raw ? JSON.parse(raw) : null;
  }
  const get = (path, session, status) => call('GET', path, session, undefined, status);
  const post = (path, session, data, status) => call('POST', path, session, data, status);
  const password = randomUUID();
  async function register(username) {
    const account = await post('/users/register', null, { username, email: username + '@example.invalid', password }, 201);
    assert.ok(account.token && account.user._id);
    return account;
  }
  const a = await register('alpine'), b = await register('birch'), c = await register('cedar');
  const aid = a.user._id, bid = b.user._id;
  await post('/users/login', null, {email: a.user.email, password: randomUUID()}, 400);
  const signed = await post('/users/login', null, {email: a.user.email, password});
  assert.equal(signed.user._id, aid);
  await get('/posts/feed', null, 401);
  await call('PUT', '/users/update-profile', a, {userId: bid, username: 'alpine', bio: 'demo'});
  assert.equal((await get('/users/' + aid, b)).bio, 'demo');
  assert.notEqual((await get('/users/' + bid, a)).bio, 'demo');
  assert.equal((await get('/users/search?query=birch', a)).length, 1);
  await post('/users/follow', b, {targetUserId: aid});
  const upload = field => {
    const form = new FormData();
    form.set('userId', bid);
    form.set(field, new Blob(['fixture'], {type: 'image/png'}), 'sample.png');
    return form;
  };
  const published = (await post('/posts/upload', a, upload('media'), 201)).post;
  assert.equal(published.user._id, aid);
  const pid = published._id;
  assert.equal((await get('/posts/feed', b)).length, 1);
  assert.equal((await get('/posts/user/' + aid, b)).length, 1);
  await get('/posts/reels', b);
  await post('/posts/' + pid + '/like', b, {});
  await post('/posts/' + pid + '/comment', b, {text: 'hello'});
  assert.equal((await get('/posts/' + pid, a)).comments.length, 1);
  const story = (await post('/stories/upload', a, upload('storyMedia'), 201)).story;
  const sp = '/stories/' + story._id;
  await post(sp + '/view', b, {});
  await get(sp + '/viewers', b, 403);
  assert.equal((await get(sp + '/viewers', a)).viewers.length, 1);
  assert.equal((await get('/stories/user/' + aid, b))[0].viewers, undefined);
  assert.equal((await get('/stories/feed/' + bid, b))[0].stories[0].viewers, undefined);
  await call('DELETE', sp, b, {userId: aid}, 403);
  await call('DELETE', sp, a);
  const chat = (await post('/chats/start', a, {targetUserId: bid})).chat;
  const chatId = chat._id;
  await get('/chats/' + aid, c, 403);
  assert.equal((await get('/chats/' + aid, a)).length, 1);
  await post('/messages/send', c, {chatId, senderId: aid, text: 'denied'}, 403);
  await post('/messages/send', a, {chatId, senderId: bid, text: 'demo'});
  await post('/messages/send-post', b, {receiverId: aid, postId: pid});
  await get('/messages/' + chatId, c, 403);
  const messages = await get('/messages/' + chatId, b);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender._id, aid);
  await post('/users/logout', a, {}, 204);
  await get('/posts/feed', a, 401);
});

const { randomBytes, createHash } = require('node:crypto');
const sessions = new Map();
const digest = token => createHash('sha256').update(token).digest('hex');
const ttl = 12 * 60 * 60 * 1000;
const clock = setInterval(() => {
  for (const [key, value] of sessions) {
    if (value.expires <= Date.now()) sessions.delete(key);
  }
}, 60000);
clock.unref();

function issue(userId) {
  const token = randomBytes(32).toString('hex');
  sessions.set(digest(token), { userId: String(userId), expires: Date.now() + ttl });
  return token;
}

function authenticate(req, res, next) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(req.get('Authorization') || '')?.[1];
  const key = token && digest(token);
  const session = sessions.get(key);
  if (!session || session.expires <= Date.now()) {
    return res.status(401).json({ error: 'Sign in again.' });
  }
  req.actor = session.userId;
  req.revoke = () => sessions.delete(key);
  next();
}

function privatePath(req, res, next) {
  if ((req.params.currentUserId ?? req.params.userId) !== req.actor) {
    return res.status(403).json({ error: 'Access denied.' });
  }
  next();
}

module.exports = { issue, authenticate, privatePath };

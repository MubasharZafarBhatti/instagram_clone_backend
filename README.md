# Instagram Clone — Backend API

The REST API behind the Instagram Clone Flutter app. It handles users, authentication, posts, stories, reels, chats, messages, and media uploads.

Built with Node.js, Express, MongoDB Atlas, Mongoose, and Cloudinary. This is a single-process demo for fictional accounts. Use a separate test database and Cloudinary account.

[Flutter client](https://github.com/MubasharZafarBhatti/instagram-clone-app)

Run `npm ci` and `npm test` with Node.js 22 or newer. The default suite uses loopback and simulated database calls. For integration tests, start a disposable MongoDB on 127.0.0.1 and set TEST_MONGO_PORT to its port before running npm test. The test creates and removes a random test database and simulates Cloudinary uploads. Never point it at a production database.

## Tech stack

| Layer | Technology |
|---|---|
| Runtime | Node.js |
| Web framework | Express 5 |
| Database | MongoDB Atlas via Mongoose |
| Authentication | bcryptjs password hashing |
| Media storage | Cloudinary SDK streams |
| File uploads | multer |
| Config | dotenv |
| CORS | cors |
| Hosting | Render (web service) |

## Environment variables

Create a `.env` file in this folder (copy `.env.example`). Never commit the real `.env`.

| Variable | Required | Description |
|---|---|---|
| `MONGO_URI` | Yes | MongoDB Atlas connection string, including the database name |
| `CLOUDINARY_CLOUD_NAME` | Yes | Cloudinary product environment cloud name |
| `CLOUDINARY_API_KEY` | Yes | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Yes | Cloudinary API secret — **server-side only** |
| `PORT` | No | Local port. Defaults to `5000`; Render sets this automatically |

## Run locally

```bash
npm install
cp .env.example .env
# edit .env and fill in your own values
npm start
```

The API starts on `http://localhost:5000`.

The Flutter client requires an HTTPS API_BASE_URL. Keep local HTTP on loopback for development.

## Deploy on Render

1. Push this backend to a GitHub repository (or use the existing one).
2. In the Render dashboard, create a **New Web Service** and connect the repository.
3. Build command: `npm install`
4. Start command: `npm start`
5. Add the environment variables above under **Environment**.
6. Deploy. Render provides a public URL such as `https://your-service.onrender.com`.

The Flutter app's `baseUrl` should then be `https://your-service.onrender.com/api`.

> On Render's free tier the service spins down after inactivity. The first request after a pause can take 30–60 seconds while it wakes up.

## API endpoints

### Users

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/users/register` | Create a new account |
| `POST` | `/api/users/login` | Log in with email and password |
| `GET` | `/api/users/search` | Search users by username |
| `GET` | `/api/users/:id` | Get a user profile |
| `PUT` | `/api/users/update-profile` | Update profile fields and profile image |
| `POST` | `/api/users/follow` | Follow or unfollow a user |

### Posts and reels

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/posts/upload` | Upload a post with media and caption |
| `GET` | `/api/posts/feed` | Get the home feed |
| `GET` | `/api/posts/reels` | Get video posts for the reels tab |
| `GET` | `/api/posts/user/:userId` | Get all posts by a user |
| `POST` | `/api/posts/:postId/like` | Like or unlike a post |
| `POST` | `/api/posts/:postId/comment` | Add a comment |
| `GET` | `/api/posts/:postId` | Get a single post with comments |

### Stories

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/stories/upload` | Upload a story |
| `GET` | `/api/stories/feed/:userId` | Get stories for the feed |
| `GET` | `/api/stories/user/:userId` | Get stories for one user |
| `POST` | `/api/stories/:storyId/view` | Mark a story as viewed |
| `GET` | `/api/stories/:storyId/viewers` | List story viewers |
| `DELETE` | `/api/stories/:storyId` | Delete a story |

### Chats and messages

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/chats/start` | Start or find a chat between two users |
| `GET` | `/api/chats/:currentUserId` | List chats for a user |
| `GET` | `/api/messages/:chatId` | Get messages in a chat |
| `POST` | `/api/messages/send` | Send a text message |
| `POST` | `/api/messages/send-post` | Share a post into a chat |

## Data models

| Model | Purpose |
|---|---|
| `User` | Username, email, hashed password, bio, profile image, followers, following |
| `Post` | Media URL, caption, owner, likes, comments |
| `Story` | Media URL, owner, viewers, expiry |
| `Chat` | Participants and chat metadata |
| `Message` | Sender, chat, text, shared post, timestamps |

## Security notes

- Passwords are hashed with bcrypt before they are stored.
- `MONGO_URI` and the Cloudinary API secret must stay in `.env` or Render environment variables. They must never appear in source code or in the Flutter app.
- `.env`, `node_modules`, and `uploads` are ignored by git.
- If a secret is ever committed by accident, rotate it immediately in MongoDB Atlas / Cloudinary, not just delete the commit.
- Registration and login issue a 12-hour in-memory token. Send `Authorization: Bearer <token>` on other routes. POST /api/users/logout revokes the session. Restarting the server clears all sessions.
- Media URLs can be accessed by anyone who has the URL. Do not upload personal media. Add rate limiting, persistent session controls and managed media deletion before production use.

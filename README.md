# Realtime Chat API

[![CI](https://github.com/muhammadahmad545-code/realtime-chat-api/actions/workflows/ci.yml/badge.svg)](https://github.com/muhammadahmad545-code/realtime-chat-api/actions/workflows/ci.yml)

The server of a real-time group chat: accounts, rooms, live messages, pictures, typing and "seen". Built with NestJS, Socket.IO and MongoDB.

The website that uses it is [realtime-chat-ui](https://github.com/muhammadahmad545-code/realtime-chat-ui), where you can also see screenshots.

## Run it

You need Node 20.12 or newer. Nothing else: this starts the API with a temporary in-memory database.

```bash
npm install
npm run dev:memory
```

It listens on http://localhost:3000, with API docs you can try out at http://localhost:3000/api.

To keep the data, run MongoDB, copy `.env.example` to `.env`, set `MONGODB_URI`, and use `npm run start:dev`.

## What it does

- **Accounts**: sign up with an optional profile picture, sign in, change or remove the picture.
- **Rooms**: any signed-in person can open any room; writing the first message creates it. The list shows the last message, how many people are online and how many messages you have not read.
- **Messages**: text and pictures, saved and delivered live, with history 50 at a time. Messages sent over REST arrive live too.
- **Presence**: who is in the room, who is typing, and how far each person has read.

There are no private rooms. Treat every room as public to everyone with an account.

## How it works

| Decision | Why |
|---|---|
| The token is checked before the socket connects | No event can arrive from someone who is not signed in yet |
| Every socket event gets an answer (`{ ok: true, … }` or `{ ok: false, error }`) | The app always knows whether a message was saved |
| The app gives each message its own id (`clientId`), unique per sender | Trying again after a lost connection never creates a second copy |
| "Seen" is one read position per person and room | Marking 500 messages as read is one small write, and unread counts come from the same record |
| People are counted by connection | Closing one of two tabs does not show you as offline |
| Pictures are stored in MongoDB | Free hosts wipe the disk on every restart |

### Security

- Passwords are hashed with bcrypt and never leave the server, not even as a hash.
- The app does not start on a live site without a strong `JWT_SECRET`.
- Sign-in and sign-up attempts, uploads and messages are rate limited.
- Uploads are checked by their real content, not their name, and served in a way that cannot run as a page.
- Everything sent by a client is validated, on REST and on the socket.
- Usernames ignore capital letters, so nobody can pose as "Ahmad" next to "ahmad".

### Limits to know about

- Who is online and the rate limits are kept in memory, so run one copy of the server. Running several needs a shared store such as Redis.
- Picture links work for anyone who has the link. The addresses are random and cannot be guessed.
- There is no password reset, because accounts have no email address.
- Messages cannot be edited or deleted.

## REST

Send the token as `Authorization: Bearer <token>`. Full details are in the docs at `/api`.

| Method | Path | Sign-in | |
|---|---|---|---|
| POST | `/auth/register` | | Create an account (JSON, or a form with an `avatar` file) |
| POST | `/auth/login` | | Get a token |
| GET | `/auth/me` | yes | The signed-in user |
| PUT, DELETE | `/users/me/avatar` | yes | Change or remove the profile picture |
| GET | `/rooms` | yes | Rooms with last message, people online and unread count |
| GET | `/chat/:room?before=<id>` | yes | One page of messages |
| POST | `/chat/send` | yes | Send a message |
| POST | `/chat/images` | yes | Upload a picture, then send its id with a message |
| GET | `/images/:id` | | A picture |
| GET | `/health` | | Is the API up? |

## Live events

```js
const socket = io('http://localhost:3000', { auth: { token } });
const reply = await socket.emitWithAck('join', { room: 'general' });
```

| You send | With | |
|---|---|---|
| `join` | `room` | Answers with `users` and `readers` (each person's last read message) |
| `leave` | `room` | |
| `message` | `room`, `content`, `imageId?`, `clientId?` | Answers with the saved `message` |
| `typing` | `room`, `typing` | |
| `seen` | `room`, `messageId` | You have read up to this message |

| You receive | When |
|---|---|
| `message`, `typing`, `seen`, `users` | Something happened in a room you joined |
| `room`, `online` | Any room got a message, or people came or went |
| `profile` | Someone changed their picture |

## Settings

All are explained in [.env.example](.env.example): `NODE_ENV`, `PORT`, `MONGODB_URI`, `JWT_SECRET`, `SESSION_HOURS`, `CLIENT_URL`, `TRUST_PROXY`, `AUTH_ATTEMPTS`, `REQUESTS_PER_MINUTE`.

## Tests

```bash
npm test
```

The tests start the whole app and talk to it over real HTTP and socket connections with a real in-memory MongoDB. Nothing is mocked. GitHub Actions runs them on every push, with the type check, linter, build and a package security audit.

## License

[MIT](LICENSE)

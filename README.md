# Realtime Chat API

[![CI](https://github.com/muhammadahmad545-code/realtime-chat-api/actions/workflows/ci.yml/badge.svg)](https://github.com/muhammadahmad545-code/realtime-chat-api/actions/workflows/ci.yml)

The server of a real-time chat: accounts, public and private groups, direct messages, roles, live messages with replies, reactions, documents and stickers, notifications and moderation. Built with NestJS, Socket.IO and MongoDB.

The website that uses it is [realtime-chat-ui](https://github.com/muhammadahmad545-code/realtime-chat-ui), where you can also see screenshots. Both are online at [the-realtime-chat.pages.dev](https://the-realtime-chat.pages.dev).

## Run it

You need Node 20.12 or newer. Nothing else: this starts the API with a temporary in-memory database.

```bash
npm install
npm run dev:memory
```

It listens on http://localhost:3000, with API docs you can try out at http://localhost:3000/api.

`npm run dev:keep` does the same but keeps the data in a `.data` folder. To use your own database, run MongoDB, copy `.env.example` to `.env`, set `MONGODB_URI`, and use `npm run start:dev`.

## What it does

In the code, the addresses and the database a group is called a room.

- **Accounts**: every username exists once, and can be checked before signing up. The name of a deleted account is not given to anybody else. Sign up with an optional picture, sign in, see and end your sign-ins on other devices, change the password, delete the account. No email address is needed: a recovery code, shown once, can set a new password.
- **Profiles**: picture, display name, status and a short description.
- **Groups**: public groups anyone can find and join, or private groups with an invitation link or personal invitation. Each has a name, an owner, admins, a description, a picture or an emoji and a limit on the number of people. Several groups may have the same name: the server gives each its own address.
- **Delete a chat for yourself**: it leaves your list and you never see its old messages again, in no list, search or link. The others keep them, and you stay in a group. What both people have deleted from a direct conversation is erased from the database, with its files.
- **Direct messages**: a conversation between two people. It can be hidden, and people can be blocked. One with yourself is a place for notes.
- **Announcement groups**: a group can be set so that only the owner and admins write. Everyone else reads, reacts, votes and answers events.
- **Messages**: text, pictures, documents, stickers and voice messages, answers, reactions, forwarding, editing, deleting for everyone or only for yourself, pinning and search. History comes 50 at a time.
- **Stickers**: a set that is always there, and up to 50 of your own, made from a picture or kept from a message.
- **Polls**: one or several answers, votes can be changed, and whoever made a poll or an admin can end it.
- **Checklists**: everyone in the chat ticks things off, adds some, and takes back their own.
- **Games**: tic-tac-toe and four in a row between two people in a chat. The server knows the rules and accepts one move at a time.
- **Bills**: a cost divided equally. One person has paid all of it, or nobody has yet. Each ticks off their own part, and whoever paid can tick off all of them. Where messages disappear, a bill stays until everyone has paid. No money goes through the server.
- **One-time pictures**: in a direct conversation, the other person can open the picture one time. Then the file is deleted.
- **Locations and contacts**: a place on the map, or a person, as a message.
- **Calls**: voice and video calls between two people. The server introduces the two browsers; sound and picture go straight from one to the other. Missed calls become a message.
- **Statuses**: a text or picture for 24 hours, seen only by people you have written to in a direct conversation, and never by someone you blocked or who blocked you.
- **Events**: something to meet for, with a time, a place and, if you like, a length. People say if they come and are reminded half an hour before.
- **Reminders**: be told about a message again at the time you choose.
- **Send later**: a message goes out at the time you choose, also when you are offline then.
- **Disappearing messages**: a group or conversation can delete new messages for everyone after a day, a week or 30 days.
- **Find things**: search all your chats at once, or list the pictures, documents, recordings and links of one.
- **For yourself**: star messages for a private list, mark chats as favourites, keep chats at the top, put them on lists of your own, give each a colour, a background and a sound, archive them without notifications, and mark them as unread.
- **Privacy**: people choose if others see when they are online or were here last, and what they have read. Whoever hides it does not see it of others either.
- **Two-step sign-in**: a code from an authenticator app as well as the password (TOTP, RFC 6238). It needs no text messages and no other service.
- **Live**: messages, edits, reactions, typing, who is online, and how far each person has read.
- **Notifications**: mentions (also of `@everyone`), answers, invitations and reports, with a setting per chat: everything, only mentions, or nothing, for a while or always. Ending a mute brings back what was chosen before. They also reach a closed website through Web Push, and can be paused, or be quiet at the same hours of every day in someone's own time zone.
- **Moderation**: mute, remove or ban people, delete messages, handle reports.
- **Owner of the website**: one account, chosen with `SITE_OWNER`, gets reports about people and groups, sees how much is used, and can lock or delete accounts and delete groups. Locked people are out at once and cannot sign in. The owner cannot read private chats here.

## Who may do what

|                                                                                                               | Member                 | Admin   | Owner    |
| ------------------------------------------------------------------------------------------------------------- | ---------------------- | ------- | -------- |
| Read, react, vote, report                                                                                     | yes                    | yes     | yes      |
| Write                                                                                                         | unless only admins may | yes     | yes      |
| Invite people                                                                                                 | public groups          | yes     | yes      |
| Name, picture, description, who may write, pins, invitation link, reports, `@everyone`, disappearing messages |                        | yes     | yes      |
| Mute, remove, ban, delete messages, end polls, cancel events                                                  |                        | members | everyone |
| Roles, private or public, size, hand over, delete                                                             |                        |         | yes      |

In a direct conversation both people are members: each can pin messages, change their own, choose whether new ones disappear, and block the other. A blocked person cannot send direct messages or invitations, pin, or be seen typing, and neither of the two sees whether the other is online.

The rules are in one place, [members.service.ts](src/rooms/members.service.ts), and are checked again on every request. The website only hides the buttons.

## How it works

| Decision                                                                                                                                                  | Why                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The token is checked before the socket connects                                                                                                           | No event can arrive from someone who is not signed in yet                                                            |
| Every token belongs to a session in the database                                                                                                          | Signing out, or ending a sign-in from another device, works at once and also cuts the live connection                |
| Every socket event gets an answer (`{ ok: true, … }` or `{ ok: false, error, status }`)                                                                   | The app always knows whether something worked                                                                        |
| The app gives each message its own id (`clientId`), unique per sender                                                                                     | Trying again after a lost connection never creates a second copy                                                     |
| Joining counts and reserves a place in one database step                                                                                                  | The last free place in a room cannot be given out twice                                                              |
| Opening or joining a private room gives the same answer as a room that does not exist                                                                     | Outsiders are not told which private rooms there are                                                                 |
| "Seen" is one read position per person and room                                                                                                           | Marking 500 messages as read is one small write, and unread counts come from the same record                         |
| People are counted by connection                                                                                                                          | Closing one of two tabs does not show you as offline                                                                 |
| A direct conversation is stored as a private room for two without an owner                                                                                | Messages, read marks, search and live events work the same, and every permission check applies                       |
| Only people who are looking at the public rooms hear about changes there, at most every three seconds                                                     | The list stays current without sending every change to everyone                                                      |
| A vote replaces the earlier one in a single database step                                                                                                 | Two quick clicks can never leave two votes                                                                           |
| Forwarding copies the picture or recording, and says nothing about where it is from                                                                       | Deleting one message leaves the other, and private rooms stay private                                                |
| A message for later gets its `clientId` when it is written, and passes all the checks of a normal message when it is sent                                 | It is never sent twice, even after a crash, and never to a room you have left                                        |
| A room is closed first, then emptied, then deleted                                                                                                        | If the server stops halfway it finishes after the restart, and nobody can take over the name with old messages in it |
| Who is online shows in a direct conversation from the first message on                                                                                    | Nobody can watch someone who does not know about the conversation                                                    |
| Push notifications go through the browser makers' own free services, encrypted for one browser. The keys for it are made by the server on its first start | No account anywhere and no setting to forget                                                                         |
| Only the two connections that take part in a call can send its signals, and a call is bound to the page that answered it                                  | Nobody else can listen in or take over, and it stops ringing on other devices                                        |
| A push is only sent for a sign-in without a page on screen. A hidden page says so itself                                                                  | Nobody is told twice, and a locked phone does not miss anything while its connection is still ending                 |
| Times are kept in the database and checked every three seconds                                                                                            | Nothing is forgotten when the server restarts                                                                        |
| Recordings can be fetched in parts (HTTP ranges)                                                                                                          | Safari does not play sound without it                                                                                |
| Room updates only go to that room's members                                                                                                               | Less traffic, and private rooms stay private                                                                         |
| Pictures and recordings are stored in MongoDB                                                                                                             | Free hosts wipe the disk on every restart                                                                            |

### Security

- Passwords are hashed with bcrypt and never leave the server. Well-known and very simple passwords are refused.
- Password guessing is limited per address and per account. The limit per account is much higher, so one person cannot keep another one out. An IPv6 address counts by its network, because one home has billions of them.
- The recovery code is random (98 bits), stored only as a hash, works once, and ends all sign-ins when used.
- A code for the second step works once, only a few wrong ones are taken in a quarter of an hour, and the recovery code turns the second step off for someone who lost their phone.
- A one-time picture has no address: it is never in a list, search or link, and only the other person can open it. If the connection fails, it can be opened again for a minute.
- The app does not start on a live site without a strong `JWT_SECRET`.
- Someone who is removed from a room stops getting its events on all devices immediately.
- Uploads are checked by their real content, not only their name, limited per person and day (less on an account's first day), and served in a way that cannot run as a page. Documents are always saved, never opened by the server's address. They are not checked for viruses.
- Files are stored and sent in pieces of 256 KB, and only so much is in memory at one moment, per person, per address and in total. Big and small files have separate room, and whoever stops sending or receiving is cut off. The same goes for any other request that announces something and never sends it, and for answers that nobody reads. A person can have 20 live connections, and a network can open 600 per minute, which also counts before anybody signs in.
- How much text and how many files someone can add in a day is limited, per person and for all accounts made in the same network, and so is the number of new accounts per network. This is counted in the database, so a restart changes nothing. The network is stored only as a keyed hash.
- When the database is nearly full, files are refused first, and messages and sign-ups only at the very end.
- A mute stays when someone leaves and comes back. When an admin is removed, the invitations and the link they know stop working.
- Only a bad token ends a sign-in. A database that is away for a moment does not sign anybody out.
- Everything sent by a client is validated, on REST and on the socket. The sender is always taken from the token.
- Push addresses must belong to a known browser maker, so the server cannot be used to call other addresses. They are removed when the sign-in ends.
- An account that is being deleted is locked first, so nobody is still connected to it. Its name is never given to somebody else, who could pose as that person. Only a keyed hash of the name is kept for this.
- Deleting a message really removes its text, picture or recording. The one exception is a message that was reported: the report keeps the text until it is closed, for at most 90 days. Deleting an account takes the name off all its messages.
- The address of a private group ends in random letters, so nobody can guess it or find out that a group with this name exists. A public group that is made private later keeps the address it had.
- Everything for the owner of the website is checked on the server for each request. On a live site nobody can register the name in `SITE_OWNER`, so it cannot be claimed before the owner has it.
- Usernames ignore capital letters, so nobody can pose as "Ahmad" next to "ahmad". Names such as "admin" and "support" cannot be taken, and invisible characters are removed from shown names.

### Limits to know about

- Who is online and the rate limits are kept in memory, so run one copy of the server. Running several needs a shared store such as the Redis adapter for Socket.IO.
- Messages for later, reminders and disappearing messages need a running server. If a free host puts it to sleep, they are handled as soon as it wakes up.
- Disappearing messages are gone from the database, but nobody can take back a screenshot or a forwarded copy.
- Links to pictures, documents and recordings work for anyone who has the link. The addresses are random and cannot be guessed.
- Someone who loses both the password and the recovery code cannot get the account back, because there is no email address to prove who they are.
- Many computers together could still block sign-in to one account for up to 15 minutes. Devices that are already signed in are not affected, and the recovery code always works.
- `TRUST_PROXY` has to be right, or all visitors count as one network. See below.
- Messages are not end-to-end encrypted: whoever runs the server and its database could read them.
- Reports go to the people who run the group, but not to the person the report is about, unless nobody else runs the group. Single direct messages cannot be reported, only the person: they can be blocked, and reported to the owner of the website when `SITE_OWNER` is set.
- Someone whose account was locked can make a new one. Only the limit of new accounts per network slows that down.
- Calls are for two people. Group calls need a media server (SFU), which costs money to run.
- In a call the two browsers learn each other's internet address, as with every call that goes straight from one to the other. On some mobile and office networks they cannot reach each other without a relay: set `TURN_URLS` if you have one.
- Someone in a call who loses the connection to the server has 20 seconds to come back. When the server restarts, running calls end.
- There are no link previews. Fetching any address a user types is a security risk that needs its own protected service.

## REST

Send the token as `Authorization: Bearer <token>`. Try every endpoint in the docs at `/api`.

| Group                | Endpoints                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account              | `POST /auth/register`, `login`, `recover`, `logout`, `password`, `recovery-code` · `GET, POST /auth/two-step` · `POST /auth/two-step/confirm`, `off` · `GET /auth/me`, `/auth/free/:username` · `GET, DELETE /auth/sessions`                                                                                                                                                                                  |
| People               | `GET /users?q=`, `/users/me/known` · `GET /users/:username` · `PATCH /users/me` · `GET, PATCH /users/me/privacy` · `PUT /users/me/lists` · `PUT, DELETE /users/me/avatar` · `POST /users/me/delete`                                                                                                                                                                                                           |
| Groups               | `GET, POST /rooms` · `GET /discover?q=` · `GET, PATCH, DELETE /rooms/:room` · `PUT, DELETE /rooms/:room/picture` · `POST /rooms/:room/join`, `leave`, `owner` · `PATCH /rooms/:room/me` · `POST /rooms/:room/read`, `unread`, `clear` · `PUT /rooms/:room/timer`                                                                                                                                              |
| Direct messages      | `POST /direct` (gives a name to use as the room) · `POST /direct/:room/hide` · `GET /users/me/blocked` · `PUT, DELETE /users/me/blocked/:username`                                                                                                                                                                                                                                                            |
| Members              | `PATCH, DELETE /rooms/:room/members/:username` · `GET /rooms/:room/bans` · `DELETE /rooms/:room/bans/:username`                                                                                                                                                                                                                                                                                               |
| Invitations          | `GET, POST /rooms/:room/invite` · `POST /rooms/:room/invitations` · `DELETE /rooms/:room/invitations/me` · `GET, POST /invites/:code`                                                                                                                                                                                                                                                                         |
| Messages             | `POST /chat/send`, `/chat/images`, `/chat/files`, `/chat/voice` · `GET /chat/:room?before=, after=, around=, limit=` · `PATCH, DELETE /chat/messages/:id` · `POST /chat/messages/:id/hide`, `reactions`, `report`, `forward`, `close` · `PUT /chat/messages/:id/pin`, `vote` · `GET /rooms/:room/pins`, `search?q=`, `shared?kind=&before=`, `reports` · `DELETE /rooms/:room/reports/:id` · `GET /search?q=` |
| Messages for later   | `GET, POST /later` · `PATCH, DELETE /later/:id` · `POST /later/:id/send`                                                                                                                                                                                                                                                                                                                                      |
| Events               | Made with `eventAt`, `eventPlace` and `eventMinutes` in `POST /chat/send` · `GET /events`, `/rooms/:room/events` · `PUT /events/:id/answer` · `POST /events/:id/cancel`                                                                                                                                                                                                                                       |
| Checklists           | Made with `listItems` in `POST /chat/send` · `POST /lists/:id/items` · `PUT, DELETE /lists/:id/items/:item`                                                                                                                                                                                                                                                                                                   |
| Games                | Made with `game` in `POST /chat/send` · `POST /games/:id/moves`, `give-up`                                                                                                                                                                                                                                                                                                                                    |
| Bills                | Made with `billAmount`, `billCurrency`, `billPeople` and `billPaidBy?` in `POST /chat/send` · `GET /bills` · `PUT /bills/:id/paid`                                                                                                                                                                                                                                                                            |
| One-time pictures    | Made with `once` and `imageId` in `POST /chat/send` · `POST /chat/messages/:id/open`                                                                                                                                                                                                                                                                                                                          |
| Statuses             | `GET, POST /statuses` · `POST /statuses/:id/seen` · `DELETE /statuses/:id`                                                                                                                                                                                                                                                                                                                                    |
| Reminders            | `GET /reminders` · `PUT, DELETE /reminders/:id`                                                                                                                                                                                                                                                                                                                                                               |
| Push notifications   | `GET, PUT, DELETE /push` · `PUT /push/pause` · `PUT, DELETE /push/quiet`                                                                                                                                                                                                                                                                                                                                      |
| Stickers             | `GET, POST /stickers` · `POST /stickers/from/:messageId` · `DELETE /stickers/:id`                                                                                                                                                                                                                                                                                                                             |
| Starred messages     | `GET /saved`, `/saved/ids` · `PUT, DELETE /saved/:id`                                                                                                                                                                                                                                                                                                                                                         |
| Owner of the website | `GET /site` · `POST /users/:username/report`, `/rooms/:room/report` · only for the owner: `GET /owner`, `/owner/reports`, `/owner/people?q=, locked=` · `DELETE /owner/reports/:id`, `/owner/groups/:room` · `PUT, DELETE /owner/locked/:username` · `POST /owner/people/:username/delete`                                                                                                                    |
| Other                | `GET /notifications` · `POST /notifications/read` · `GET /images/:id` · `GET /health`                                                                                                                                                                                                                                                                                                                         |

## Live events

```js
const socket = io('http://localhost:3000', { auth: { token } });
const reply = await socket.emitWithAck('join', { room: 'general' });
```

| You send         | With                                                                                                                                                                                                                    |                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `join`           | `room`, `join?`                                                                                                                                                                                                         | Opens a room, and joins it if it is public, unless `join` is `false`. Answers with `online` and `readers` (each person's last read message) |
| `leave`          | `room`                                                                                                                                                                                                                  | Closes it on this device; you stay a member                                                                                                 |
| `message`        | `room`, `content`, `replyTo?`, `clientId?`, and `imageId?`, `fileId?`, `voiceId?`, `sticker?`, `pollOptions?`, `eventAt?`, `listItems?`, `lat?` with `lng?`, `contact?`, `statusId?`, `game?`, `billAmount?` or `once?` | Answers with the saved `message`                                                                                                            |
| `typing`         | `room`, `typing`                                                                                                                                                                                                        |                                                                                                                                             |
| `seen`           | `room`, `messageId`                                                                                                                                                                                                     | You have read up to this message                                                                                                            |
| `call:start`     | `room`, `video`                                                                                                                                                                                                         | Calls the other person of a direct conversation. Answers with `id`, `servers` for the connection, and if they are `online`                  |
| `call:answer`    | `id`                                                                                                                                                                                                                    | Takes the call. Answers with `servers`                                                                                                      |
| `call:connected` | `id`                                                                                                                                                                                                                    | Both can hear each other: from now on the length of the call counts                                                                         |
| `call:signal`    | `id`, `data`                                                                                                                                                                                                            | Goes to the other browser as it is                                                                                                          |
| `call:resume`    | `id`                                                                                                                                                                                                                    | The same page is back after a lost connection                                                                                               |
| `call:end`       | `id`                                                                                                                                                                                                                    | Hangs up, takes back a call, or declines it                                                                                                 |
| `browse`         | `on`                                                                                                                                                                                                                    | Start or stop hearing about changes to the public rooms                                                                                     |
| `away`           | `on`                                                                                                                                                                                                                    | The page is hidden, so notifications go to the browser instead                                                                              |

| You receive                                                                                                                                                                | When                                                                                                  | Who gets it                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `message`, `typing`, `seen`, `member`, `member:left`                                                                                                                       | Something happened in the room                                                                        | People who have it open                                        |
| `message:update`                                                                                                                                                           | A message was edited, deleted, pinned, or got a reaction, a vote or an answer                         | People who have it open; edits and deletions go to all members |
| `messages:changed`                                                                                                                                                         | Many messages changed at once, because someone deleted their account: load them again                 | All members                                                    |
| `messages:gone`                                                                                                                                                            | Messages disappeared by themselves, or you deleted them, or the whole chat up to `upTo`, for yourself | All members, or only you                                       |
| `ready`                                                                                                                                                                    | This connection now hears everything. Load your lists now, not before                                 | You, on this connection                                        |
| `room`, `room:update`, `online`                                                                                                                                            | New message, changed room, someone came or went                                                       | All members                                                    |
| `profile`                                                                                                                                                                  | Someone changed their name, picture or status                                                         | People who share a room with them                              |
| `discover`                                                                                                                                                                 | Public rooms were added, changed or removed                                                           | People who sent `browse`                                       |
| `call:incoming`, `call:answered`, `call:ended`                                                                                                                             | Someone calls you, and what became of it                                                              | You, on all your devices                                       |
| `call:signal`                                                                                                                                                              | From the other browser in a call                                                                      | Only the page that is in the call                              |
| `notification`, `notifications`, `rooms`, `read`, `removed`, `reports`, `blocked`, `saved`, `stickers`, `later`, `reminders`, `pause`, `quiet`, `statuses`, `game`, `site` | Something changed for you                                                                             | You, on all your devices                                       |

## Settings

All are explained in [.env.example](.env.example): `NODE_ENV`, `PORT`, `MONGODB_URI`, `JWT_SECRET`, `SESSION_HOURS`, `CLIENT_URL`, `TRUST_PROXY`, `AUTH_ATTEMPTS`, `REQUESTS_PER_MINUTE`, `STORAGE_MB`, `SITE_OWNER`, `STUN_URLS`, `TURN_URLS`, `TURN_USERNAME`, `TURN_PASSWORD`.

### Going online

| Set           | To                                                                                                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`    | `production`                                                                                                                                                                                                               |
| `MONGODB_URI` | The address of your database, with a user who can only use this one database                                                                                                                                               |
| `JWT_SECRET`  | A new random secret (the command is in `.env.example`). Changing it signs everybody out                                                                                                                                    |
| `CLIENT_URL`  | The exact address of the website, starting with `https://`                                                                                                                                                                 |
| `TRUST_PROXY` | The number of proxies in front of the app, `1` on most hosts. With `0` behind a proxy, all visitors share one sign-in limit; too high, and people can get around it. The log says how many there are after the first visit |
| `SITE_OWNER`  | Your own username, for the owner tools. Create the account first, turn on two-step sign-in, then set this                                                                                                                  |
| `STORAGE_MB`  | The size of your database plan                                                                                                                                                                                             |

| For           | Use                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| Build command | `npm ci --include=dev && npm run build`. Without `--include=dev`, `production` leaves out what builds it |
| Start command | `npm start`                                                                                              |
| Health check  | `/health`                                                                                                |

Set `MONGOMS_DISABLE_POSTINSTALL` to `1` as well, so the host does not download the database that only the tests need. The Node version is in `.node-version`. Run one copy of the server.

The live server is on Railway, with MongoDB Atlas. Railway waits for GitHub Actions, so a new version only starts when all tests pass. Its log counted two proxies, so `TRUST_PROXY` is `2` there.

A free host may put the server to sleep when nobody is there. The website then says that the server is starting, and messages for later are sent when it is awake.

## Tests

```bash
npm test
```

The tests start the whole app and talk to it over real HTTP and socket connections with a real in-memory MongoDB. The only thing replaced is the last step of a push notification, the request to the browser maker. GitHub Actions runs them on every push, with the type check, linter, build and a package security audit.

## License

[MIT](LICENSE)

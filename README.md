# Quietly

Dating for introverts. A mobile-friendly prototype with adult accounts, mutual discovery, and persistent live chat. Built with React 18, TypeScript, Tailwind, Hookstate, NestJS, and SQLite.

## Run locally

Use Node 24 and npm 11. From the repository root:

```sh
npm ci
npm run dev
```

Open [Quietly](http://127.0.0.1:4445). The web server proxies API requests and WebSockets to the API on `127.0.0.1:3000`. Check [API health](http://127.0.0.1:3000/api/health). `npm run dev` builds and starts the API alongside Vite; restart it after backend edits. For an existing production build, use `npm start`. Stop both processes with Ctrl+C.

Create an account and complete your profile to browse. Demo profiles have fictional names and AI-generated portraits, display a Demo tag, and match automatically when liked. Their chat saves your messages but never replies. To test mutual likes and live replies, register two compatible accounts in separate browser profiles or an incognito window.

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run e2e
```

Integration and browser tests start loopback servers with disposable SQLite and upload directories. The browser suite exercises signup, mutual matching, live chat and reconnect, safety controls, responsive discovery, and photo editing. Ubuntu CI runs these checks after `npm ci`.

| Environment variable | Default and behavior |
| --- | --- |
| `PORT` | `3000`. The API binds to loopback. |
| `QUIETLY_WEB_PORT` | `4445`. The web server binds to loopback. For a custom port, include its browser origin in `QUIETLY_ORIGINS`. |
| `QUIETLY_DATA_DIR` | Repository-root `.quietly/`. Holds `quietly.sqlite`, SQLite WAL sidecars if present, and `uploads/`. Use an absolute path to place data elsewhere. |
| `QUIETLY_ORIGINS` | Comma-separated exact origins. Defaults to both `http://localhost` and `http://127.0.0.1` on the API port and port 4445. The frontend dev proxy should forward `/api` and the WebSocket upgrade on `/socket.io`. |
| `QUIETLY_NATIVE_ORIGINS` | Comma-separated exact origins for Android bearer sessions. Empty by default. Use `http://localhost` for the USB debug app or `https://localhost` for a release build. Keep these separate from the web cookie origins. |
| `QUIETLY_SECURE_COOKIES` | Set to `true` only when accessing the API over HTTPS. The local HTTP default is `false`. |

The backend uses one local process per data directory. SQLite opens schema version 1 and seeds demos on startup. Existing seed rows keep their data. Reports can be reviewed locally with a SQLite client, for example:

```sh
sqlite3 -readonly .quietly/quietly.sqlite "SELECT id, reporter_id, target_id, reason, created_at FROM reports ORDER BY id DESC;"
```

The data directory contains private account and conversation data. Back up the SQLite database and uploads together with the API stopped.

## Android prototype

Install JDK 21 and set `JAVA_HOME` to it. Install Android SDK Platform 36, Build Tools 35.0.0, and Platform Tools. Set `ANDROID_HOME` to the SDK and make `adb` available on your path. In Android Studio, select JDK 21 as the Gradle JDK. The checked-in Gradle wrapper builds the Capacitor project with min SDK 24 and target SDK 36.

From the repository root, build the APK, connect a USB-debugging authorized phone, and install it.

```sh
npm ci
npm run android:debug
adb devices
adb reverse tcp:3001 tcp:3001
adb install -r apps/web/android/app/build/outputs/apk/debug/app-debug.apk
```

The debug app loads its bundled Vite assets and connects to `http://127.0.0.1:3001` over the USB reverse tunnel. Start a disposable backend in a separate terminal from the same worktree. This PowerShell example also allows a browser at port 5175 for two-account testing.

```powershell
$env:PORT = '3001'
$env:QUIETLY_NATIVE_ORIGINS = 'http://localhost'
$env:QUIETLY_ORIGINS = 'http://127.0.0.1:5175'
$env:QUIETLY_DATA_DIR = New-Item -ItemType Directory (Join-Path ([IO.Path]::GetTempPath()) "quietly-android-$([guid]::NewGuid())")
npm run dev:api
```

For the browser, start `npm run dev:web` in another terminal with `PORT=3001` and `QUIETLY_WEB_PORT=5175` in that terminal's environment. Open [Quietly on port 5175](http://127.0.0.1:5175) and check [API health](http://127.0.0.1:3001/api/health). Keep the backend and USB connection active while using the debug app. Stop the backend with Ctrl+C and run `adb reverse --remove tcp:3001` when finished.

`npm run android:sync:debug` prepares the bundled assets for opening `apps/web/android` in Android Studio. For an unsigned release build, set `QUIETLY_ANDROID_RELEASE_API` to the HTTPS backend origin and run `npm run android:release`. The release backend must allow the app's `https://localhost` origin and serve API and WebSocket traffic over TLS. The release build rejects HTTP and requires an explicit backend origin. CI publishes the debug APK under the `quietly-android-debug` artifact.

### Check on a phone

1. Register, complete onboarding, upload a portrait, and open your profile. The portrait should render. Sign in as a compatible second account in the browser to check that this account can see the photo in Discover.
2. Match the two accounts and exchange messages. Background the app, send another message from the browser, and resume. The open chat and unread state should reconcile. Open a profile dialog and press Back to close it. Further presses should return to Matches, then Discover, then minimize Quietly. Check that the keyboard leaves the message composer reachable.
3. Relaunch the app and confirm the session is restored. Disconnect the tunnel and try to sign out. The app should show a connection error and keep the session. Restore the tunnel, sign out, and relaunch. The app should open to sign-in. Account deletion also clears the app session.

Android login and registration send `X-Quietly-Session: bearer` from an allowed native origin and receive `{ account, token }`. The app uses `Authorization: Bearer <token>` for API requests, uploads, and protected photos, and Socket.IO `auth: { token }` for chat. Android Keystore protects the encrypted token in private storage excluded from backup. The backend stores only the token hash, with the same seven-day expiry and revocation rules as web sessions.

## HTTP API

All paths below have an `/api` prefix. JSON requests use `Content-Type: application/json` and reject unknown fields. Use the browser's cookie handling with credentials enabled. Every mutation requires an allowed `Origin` header, including register, login and logout. Session cookies are host-only `quietly_session` cookies with `HttpOnly`, `SameSite=Lax`, `Path=/` and a seven-day expiry. A successful sign-in replaces any session presented by that browser. A separate browser session stays active until it is revoked, expires or the account is deleted.

Except health, register, login and logout, all routes require a session. Error bodies contain `statusCode` and `message`. Invalid input generally returns 400, missing or expired sessions return 401, disallowed mutation origins return 403, unavailable or inaccessible resources return 404, oversized bodies return 413, and rate limits return 429.

### Accounts and profiles

| Method and path | Input | Success |
| --- | --- | --- |
| `GET /health` | — | 200 `{ status: "ok" }` |
| `POST /auth/register` | `{ email, password, dateOfBirth, isIntrovert: true }` | 201 `Account` and session cookie. 409 for duplicate email. |
| `POST /auth/login` | `{ email, password }` | 200 `Account` and session cookie. 401 for invalid credentials. |
| `GET /auth/me` | — | 200 `Account` |
| `POST /auth/logout` | — | 204, clears the cookie and disconnects sockets on that session. |
| `GET /profile` | — | 200 `{ profile: OwnProfile \| null }`. Profile is null until the first complete save. |
| `PATCH /profile` | Writable profile fields below | 200 `{ profile: OwnProfile }` |
| `POST /profile/photo` | Multipart form with one `photo` file | 201 `{ photoUrl: string }` |
| `DELETE /profile/photo` | — | 204 |
| `GET /photos/:file` | Use a returned `photoUrl` | 200 `image/webp` if the viewer can access the owner’s profile or owns the photo. |
| `DELETE /account` | — | 204, clears the cookie. Removes the account, owned uploads, likes, blocks, matches, chat history and authored reports. Other users' reports about the account retain their reason with a null target. Disconnects all account sessions and updates affected peers. |

`Account` is `{ id: string, email: string, profileComplete: boolean }`. Registration uses a real `YYYY-MM-DD` date and a minimum age of 18 as of the current UTC day. Email is trimmed, lowercased and capped at 254 characters. Passwords require at least 10 characters and at most 128 UTF-8 bytes.

A public `Profile` contains:

```ts
type Gender = 'woman' | 'man' | 'nonbinary' | 'other';

interface Profile {
  id: string;
  name: string;
  age: number;
  city: string;
  gender: Gender;
  bio: string;
  idealWeekend: string;
  interests: string[];
  relationshipIntent: string;
  photoUrl: string | null;
  isDemo: boolean;
}

type OwnProfile = Profile & { preferredGenders: Gender[]; minAge: number; maxAge: number };
```

The initial profile save requires `name` (1–60 characters), `city` (1–80), `gender`, `preferredGenders` (1–4 supported values) and ordered integer `minAge`/`maxAge` values from 18 to 9999. Later edits can send any subset. Optional fields default to empty and can be cleared with an empty string or array. Bounds are 500 characters for `bio`, 300 for `idealWeekend`, 120 for `relationshipIntent`, and 10 `interests` of 1–30 characters each. Text is trimmed. The API derives `age` and keeps email, date of birth and preferences out of other users' profile responses.

Photo input accepts JPEG, PNG, and WebP up to 4 MiB and 16 megapixels. The API verifies and decodes the actual image, normalizes orientation, limits output dimensions to 1024 pixels per side, and strips metadata when encoding WebP. Uploading again replaces the prior URL. Demo URLs point to bundled assets under `/demo/`; no external images are fetched. See [portrait provenance](docs/demo-portraits.md).

### Discovery, matches and safety

| Method and path | Input | Success |
| --- | --- | --- |
| `GET /discovery` | — | 200 `{ profiles: Profile[] }`. Both users' gender and age preferences must match. Incomplete profiles, self, prior outgoing likes, blocked pairs and closed matches are omitted. City is display data. |
| `GET /discovery/:userId` | — | 200 `{ profile: Profile }` for a compatible candidate or active match. |
| `POST /likes/:userId` | — | 200 `{ match: Match \| null }`. A demo reciprocates when liked. Repeating a like cannot create another match. |
| `GET /matches` | — | 200 `{ matches: Match[] }`. Active matches ordered by most recent activity. |
| `GET /matches/:matchId/messages` | Optional `?before=<id>&limit=<n>` | 200 `{ messages: Message[], nextBefore: number \| null }`. Returns up to 50 by default, at most 100, with each page in oldest-first order. Use `nextBefore` as the exclusive cursor for older pages. |
| `POST /matches/:matchId/read` | `{ throughMessageId: number }` | 204. Marks incoming messages through that message, inclusive. The ID must belong to the match. |
| `DELETE /matches/:matchId` | — | 204. Closes chat and prevents the pair from matching again. |
| `POST /blocks/:userId` | — | 204. Hides the pair from each other and closes an existing match. Safe to repeat. |
| `POST /reports/:userId` | `{ reason: string }`, 1–500 characters | 201 with an empty body. Accepts a visible profile, current or former match, or someone the reporter previously liked or blocked. Reporting alone leaves the match active. |

```ts
interface Match {
  id: string;
  createdAt: string;
  other: Profile;
  isDemo: boolean;
  unreadCount: number;
  lastMessage: Message | null;
}

interface Message {
  id: number;
  matchId: string;
  senderId: string;
  text: string;
  clientMessageId: string;
  createdAt: string;
}
```

The timestamps are ISO 8601 UTC strings. Match IDs are UUIDs. User IDs are opaque strings. Messages use increasing integer IDs. Reading history leaves unread counts unchanged until the read request; a lower read watermark cannot undo an existing read. Closed matches disappear from both users’ lists, and both lose history and send access.

All eight demo profiles are labeled with `isDemo: true`. Demo participants have no credentials and send no messages. The expected portrait filenames are `fern-fable.png`, `milo-murmur.png`, `quill-quartz.png`, `juniper-jot.png`, `otto-orbit.png`, `bixie-birch.png`, `pippin-pause.png` and `lark-lantern.png`.

### Socket.IO

Connect on the default namespace and `/socket.io` path with `transports: ['websocket']` and credentials enabled. The handshake requires the same allowed origin and valid session cookie; an invalid session yields `connect_error` with `Sign in required`. A forbidden origin or unsupported transport rejects the upgrade. The server assigns account rooms.

- Send `message:send` with `{ matchId, clientMessageId, text }` and an acknowledgement callback. Use an ID of 1–80 ASCII letters, digits, underscores or hyphens. Text is trimmed and limited to 2,000 characters. The server confirms the current session and active membership before persisting.
- The acknowledgement is `{ ok: true, message: Message, duplicate: boolean }` or `{ ok: false, error: { code, message } }`. Codes are `UNAUTHENTICATED`, `NOT_FOUND`, `INVALID_PAYLOAD`, `RATE_LIMITED` and `INTERNAL_ERROR`. An inaccessible match returns the same `NOT_FOUND` response as an unknown one.
- Retry ambiguous sends with the original `clientMessageId`. Deduplication is scoped to the match and sender. A duplicate acknowledgement contains the original message and triggers no broadcast.
- The server emits `message:new` with the persisted `Message` to both participants, including the sender's connected clients. Merge acknowledgements and events by message ID.
- The server emits `matches:changed` with `{ matchId: string }` after creation, a new message, closure, or account deletion. A read update emits it only to the reader's clients. Re-fetch matches when notified and reconcile matches and relevant history on reconnect. Unread counts are server-side.

## Prototype scope

Email verification, password reset, public-launch hardening, deployment, PostgreSQL, location filtering, replies from demos, attachments, typing indicators, read receipts and push notifications are deferred. Limits are process-local. Run only with disposable or authorized local data.

Implementation references include [Node 24 SQLite](https://github.com/nodejs/node/blob/v24.19.0/doc/api/sqlite.md), [Node crypto](https://nodejs.org/docs/latest-v24.x/api/crypto.html), [NestJS file upload](https://docs.nestjs.com/techniques/file-upload), [Sharp output](https://sharp.pixelplumbing.com/api-output/), and [Socket.IO server options](https://socket.io/docs/v4/server-options/).

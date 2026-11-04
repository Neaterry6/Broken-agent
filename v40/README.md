# wa-agent

A real WhatsApp agent, rebuilt from scratch. No command prefix — you just talk to it.
It runs on **Agnes AI** (OpenAI-compatible tool-calling, vision, image generation, and video
generation — see [Agnes AI docs](https://agnes-ai.com/en/docs/)) so the model itself decides
which real action to take, instead of a chatbot that just talks about doing things.

## What it can actually do

**Talk, see & build**
- Natural conversation, no prefix, no slash commands required.
- **Vision** — send it a photo (with or without a caption) and it looks at it directly and answers, describes it, or acts on what it sees.
- **Image generation** — `generate an image of a cyberpunk city at night` → sends a real AI image straight into the chat (Agnes Image 2.1 Flash: text-to-image, image-to-image, multi-image composition).
- **Video generation** — `make a video of a cat walking on the beach at sunset` → sends a short AI video into the chat once it's done rendering (Agnes Video V2.0: text-to-video, image-to-video, keyframe animation). This is async and can take up to a couple of minutes.
- `build me a website for a coffee shop` → generates a full site, **neatly structured into real folders** (`index.html`, `css/style.css`, `js/script.js`, `README.md`, ...), sent as `site.zip`.
- `build me a CLI tool that renames files by date` → same neat structure, but for any non-website project (`src/`, `tests/`, `package.json`, `README.md`) → sent as `<project-name>.zip`.
- `push that to github, repo https://github.com/me/my-repo, token ghp_xxxx` → pushes the most recently built project as **one clean commit** (creates the branch if it doesn't exist yet). Uses GitHub's Git Data API directly — no local git binary required.
- `what's 18% of 240`, `weather in Lagos`, `search for the latest iPhone price` — real tool calls, real answers.

**Stickers**
- Send it a sticker and it saves it to its collection.
- It sends one back most of the time when you send it one (`STICKER_REPLY_CHANCE`, default 90%).
- Once it's got a few saved, it'll occasionally drop a random one into a reply unprompted (`STICKER_RANDOM_DROP_CHANCE`, default 3% per reply).
- Ask it directly too — "send a sticker" works as a tool call.

**Economy** (virtual currency, configurable name)
- `what's my balance`, `claim my daily`, `let me work`, `send 50 coins to @user`, `show the leaderboard`.

**Group moderation** (admin/owner only — enforced in code, not just by prompt)
- `kick @user`, `promote @user`, `demote @user`, `mute this group`, `unmute this group`, `tag everyone`.
- `turn on antilink` — auto-deletes **any** external link posted by anyone who is not an admin.
- Anti group-invite-link protection is **on by default** (auto-deletes `chat.whatsapp.com/...` links from non-admins).
- `turn on antitag` — blocks mass-mention/tag-spam.
- `turn on antigroupmention` — auto-deletes the special message WhatsApp posts into the group when a non-admin mentions/tags the group in their own Status update.
- `turn on antidelete` — recovers and reposts "deleted for everyone" messages (text, images, video, stickers, voice notes) with the sender tagged. Only caches messages while it's on for that chat, so toggle it before you need it.
- `turn on antibadword` — deletes messages containing this group's banned words. Manage the list with `ban the word xyz` / `unban the word xyz` / `show banned words`.
- `turn on antiflood` — auto-deletes messages and warns a user sending too many messages too fast (default: more than 5 in 8 seconds), then auto-kicks after repeated warnings, same as the other moderation strikes.
- `lock this group` / `unlock this group` — only admins can edit group name/icon/description while locked.
- `accept all pending requests` / `reject all pending requests` — bulk-resolve pending "join group" requests (needs the group's *Approve New Members* setting on, and the bot itself to be a group admin).
- `turn on autoAcceptRequests` — auto-approves join requests as they arrive, instead of doing it manually. Best-effort: depends on your installed Baileys version emitting the join-request event; if it doesn't fire for you, use the manual "accept all pending requests" command instead.
- `enable welcome messages` / `enable goodbye messages` with customizable text — tags the user(s) and includes their profile picture when one is available.
- Repeated violations (links, mass-tagging, banned words, flooding) auto-warn, then auto-kick after 3 strikes (configurable).

**AFK**
- `brb, studying` (or `afk`, `away`, `gtg`) sets you away with that reason — works automatically, no need to address the bot.
- Anyone who @mentions you or replies to you while you're AFK gets an automatic note back.
- Clears itself the next time you post any message.

**Reminders**
- `remind me in 20 minutes to check the oven` — persists in `data/`, so it survives a bot restart. `show my reminders` / `cancel reminder <id>` also work.

**Notes**
- A personal scratchpad per user: `save a note: pick up dry cleaning`, `show my notes`, `delete note <id>`.

**Polls**
- `make a poll: favorite food? pizza, sushi, tacos` — sends a real WhatsApp poll message, not just text.

**In-group games** (deterministic, no AI needed — instant & can't be talked around)
- `trivia` — multiple-choice quiz, first correct answer wins coins
- `scramble` — unscramble the jumbled word
- `guess a number` — guess the number 1-100 (higher/lower hints)
- `riddle` — solve the riddle
- `blackjack 100` — casino-style 21 against the bot, betting your coins
- `coin flip` / `heads or tails` — bet coins on a coin toss
- `game leaderboard` — see the top game winners
- `stop the game` — end the current game
- Games auto-expire after a short timer. Winnings/losses are applied to the same economy
  as the rest of the bot, and there's a per-group leaderboard of wins.

**OBSIDIAN command set** (no prefix — say the word)
- *Owner:* `block <jid>`, `unblock`, `broadcast <msg>`, `leave`, `join <link>`, `restart`,
  `shutdown`, `uptime`, `mode public|private`, `curfew 23:00-06:00`, `my-gc`, `contact`, `botinfo`
- *Roles (owner):* `addowner <num>` / `delowner`, `addsudo <num>` / `delsudo`,
  `addadmin <num>` / `deladmin`, `roles` (list all). Hierarchy: owner > sudo > admin.
  Runtime roles persist across restarts and work everywhere (deterministic commands + AI tools).
- *Group admin:* `ban`/`unban` (permanent + re-add blocked), `warn`/`warnings`/`resetwarn`
  (3 strikes = kick), `seal`/`unseal`, `anoint`/`disgrace` (promote/demote), `mass`/`summon`
  (tag all), `tagall <msg>` (visible tag all), `hidetag <msg>` / `pingall` (notify all without
  visible @list), `tag <number> <msg>` (tag one member by phone number), `shield`, `dossier`,
  `remember x = reply` / `forget x`, `welcome`, `antilink`
- *Fun:* `8ball <q>`, `dare`, `truth`, `dice`, `flip`, `joke`, `quote`, `rps rock|paper|scissors`
- *Utils:* `calc <expr>`, `time`, `convert <amt> <unit> to <unit>`, `status <text>`

**Names** — the bot addresses users by their WhatsApp display name (push name, auto-captured
from every message) or a per-group nickname. Users can set one: `set my name <name>` (and
`my name` to check). Game/economy wins and AI replies use the known name. WhatsApp has no
"username" system — this uses the profile/push name + group nickname.

**Music & voice** (BROKEN API + edge-tts)
- `play <song>` — search + send the song's audio right into the chat (falls back to the
  OmniSave pipeline when YouTube blocks yt-dlp)
- `lyrics <artist> - <title>` — fetch and show lyrics
- `music <query>` — search music and list results
- `vn <text>` / `voice note <text>` / `say <text>` — send a spoken voice note (edge-tts)

**Media & attachments** — the bot sees anything you send or reply to: images (vision), video,
audio/voice notes (transcribe + answer), and documents (name/type/contents preview). Reply to a
file and ask about it — it understands.

**Zip editing / fix-my-zip** — reply to a `.zip` with "fix this" / "it has an error / bug /
not working" and the bot unzips it, reads the code, fixes the reported problem with reasoning,
and sends back a corrected `fixed.zip`. Works via a deterministic handler and an AI `fix_zip` tool.

**Self-extending tools** — if you ask for something the bot has no tool for, it CREATES one
at runtime (`create_tool`), persists it to `tools/custom/`, and uses it (`execute_custom_tool`).
It can run shell commands via `ctx.exec`. List them with `list_custom_tools`.

## v8 additions
- **Text cleanup**: outgoing messages auto-collapse blank lines (no more huge gaps) and strip
  stray asterisks/slashes (URLs are preserved).
- **Strict gate**: in groups the bot replies ONLY when @tagged or called by name
  ("broken"/"axon"); it stays silent on random group chatter. DMs reply to everything.
- **Key rotation**: multiple Agnes keys via `AGNES_API_KEY`, `_2`, `_3`, `_4` — round-robins
  and auto-fails-over on rate limits/quota.
- **New games**: tic-tac-toe vs bot, hangman.
- **Info/ops**: `id`, `qrcode <text>`, `shorten <url>`, `news <topic>`, `track <crypto>`,
  `crypto`, `fact`, `stats`, `ctx`, `compact`, `todo <task>`/`todos`, `remember <fact>`/`facts`,
  `scamcheck <url>`, `lockdown`/`unlockdown` (owner), `visit <url>`, `imgsearch <q>`,
  `download apk <pkg>`, `schedule <msg> in|at <time>` (owner), `backup` (owner), `clear-media`/`clean` (admin).
- The bot no longer reveals which model/brain it runs on.

> Note: pairing is configured for number `2348148804813` (pairing code) and owner is set to
> both `2348120478393` and the LID. The zip ships without node_modules — run `npm install` once
> after unzipping.

**Translate**
- `translate "hello" to French` — quick one-off translation.

**Owner**
- Any number listed in `OWNER_IDS` bypasses group-admin checks and can use `broadcast <message>`.
- `leave this group` — makes the bot leave. Owner-only, even other group admins can't trigger it.

## Setup

```bash
npm install
cp .env.example .env
# edit .env: set WHATSAPP_PAIRING_NUMBER, OWNER_IDS, AGNES_API_KEY
npm start
```

On first run you'll get a pairing code printed in the terminal (or a QR code if
`USE_PAIRING_CODE=false`) — link it from WhatsApp → Linked Devices.

### AI provider: Agnes AI
The bot is wired to [Agnes AI](https://agnes-ai.com/en/docs/) by default — an
OpenAI-compatible API that covers chat, tool-calling, vision, image generation, and video
generation from one key.

1. Grab your key from the Agnes AI dashboard and set `AGNES_API_KEY` in `.env` (already
   pre-filled in this project's `.env` from what you gave me — rotate it if you ever share
   this project or repo).
2. Everything else has sane defaults:

| Var | Default | Used for |
|---|---|---|
| `AI_BASE_URL` | `https://apihub.agnes-ai.com/v1` | all Agnes endpoints |
| `AI_MODEL` | `agnes-2.5-flash` | chat + vision |
| `AI_FALLBACK_MODEL` | `agnes-2.0-flash` | auto-retry if `AI_MODEL` isn't enabled on your key yet (2.5 Flash is a gray release) |
| `AI_IMAGE_MODEL` | `agnes-image-2.1-flash` | `generate_image` tool |
| `AI_VIDEO_MODEL` | `agnes-video-v2.0` | `generate_video` tool |
| `AI_VIDEO_POLL_TIMEOUT_MS` / `AI_VIDEO_POLL_INTERVAL_MS` | `180000` / `5000` | how long/how often to poll a video-gen task before giving up |

If you ever want to point at a different OpenAI-compatible provider instead, just swap
`AI_BASE_URL` + `AI_MODEL` (image/video generation are Agnes-specific endpoints, though, so
those tools are Agnes-only).

## Project layout

```
src/
  index.js            entrypoint — wires connection, router, welcome/goodbye + join-request events
  config.js            all env config in one place
  db.js                 tiny JSON-file persistence layer (no external DB needed)
  ai/
    client.js            chat/tool-calling loop + generateImage()/generateVideo() (Agnes AI)
    tools.js              every tool schema + its real implementation
    persona.js            system prompt
  core/
    router.js             per-message pipeline: moderation -> shortcuts -> vision -> agent
    memory.js              short rolling conversation memory per chat
    siteBuilder.js          turns AI code-blocks into a downloadable site.zip
  features/
    economy.js              balances, daily, work, transfer, leaderboard
    moderation.js            per-group settings + violation checks (antilink/antigroupmention/etc)
    groupAdmin.js             thin wrappers over Baileys group management + join-request calls
    github.js                  push a project to GitHub as one commit (Git Data API)
    stickers.js                 save/replay/random-pick saved stickers
  whatsapp/
    connection.js             Baileys connect/pairing/reconnect
    sender.js                  send text (chunked)/files/images/videos/stickers/typing
  utils/
    helpers.js, permissions.js
```

## GitHub push — how it works
1. Ask the bot to build a website or project. It remembers the generated files for that chat (in memory, not persisted).
2. Say something like: `push that to github, repo https://github.com/me/my-repo, token ghp_xxxxxxxx`
3. The bot resolves the repo's default branch, builds a tree with all the generated files (nested folders included), creates one commit, and moves the branch pointer — all via GitHub's REST + Git Data API, no local git required.
4. If the branch doesn't exist yet, it's created from that commit.

**Token safety:** by default `GITHUB_DEFAULT_TOKEN` is blank, so every push requires the
user to paste their own token in the chat itself — it's only ever used for that one request
and is never logged or persisted to disk. Only give a bot a token scoped to the repos you're
comfortable having it write to.

## Notes
- Persistence is JSON files under `data/` — fine for a self-hosted single-instance bot.
  Swap `db.js` for a real database later if you need multi-instance scale.
- Moderation checks (antilink, antitag, antigroupmention) run **before** the message ever
  reaches the AI — they're deterministic and can't be talked around.
- Group-admin tool calls (kick/promote/demote/mute/settings/join-requests) re-check
  permission inside the tool implementation itself, not just in the prompt, so a jailbreak
  attempt on the model still can't grant someone admin powers they don't have.
- Vision images are sent to Agnes AI as base64 data URIs (no external image hosting
  required). Keep in mind this means image bytes leave your server and go to Agnes AI's API
  for processing, same as any cloud vision API.
- The `antigroupmention` detector uses the known Baileys field name
  (`groupStatusMentionMessage`) with a case-insensitive fallback scan, since this field has
  been renamed across Baileys versions before. If it doesn't seem to trigger with your
  installed Baileys version, check `src/utils/helpers.js#isGroupStatusMentionMessage` and
  log `Object.keys(msg.message)` on an actual status-mention message to confirm the field
  name and adjust it.
- The economy is virtual play-money only — no real payments are involved anywhere.


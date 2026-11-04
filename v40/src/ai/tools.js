// ai/tools.js — tool definitions (OpenAI function-calling format) + their real
// implementations. This is what makes the bot an "agent" rather than a chatbot:
// the LLM decides which of these to call, we execute them for real, and feed the
// result back so the model can respond with facts instead of guesses.
const axios = require('axios');
const os = require('os');
const fs = require('fs');
const { create, all } = require('mathjs');
const math = create(all, {});

const economy = require('../features/economy');
const cardGame = require('../features/cardGame');
const leveling = require('../features/leveling');
const canvasFeature = require('../features/canvas');
const shop = require('../features/shop');
const marriage = require('../features/marriage');
const achievements = require('../features/achievements');
const birthdays = require('../features/birthdays');
const moderation = require('../features/moderation');
const groupAdmin = require('../features/groupAdmin');
const github = require('../features/github');
const stickers = require('../features/stickers');
const reminders = require('../features/reminders');
const notes = require('../features/notes');
const afk = require('../features/afk');
const perms = require('../utils/permissions');
const roles = require('../features/roles');
const config = require('../config');
const { fmtCurrency, numFromJid } = require('../utils/helpers');
const names = require('../features/names');
const { parseFiles, buildZip } = require('../core/siteBuilder');
const localPreview = require('../core/localPreview');
const lastBuild = require('../core/lastBuild');
const logger = require('../logger');
const gamehost = require('../features/gamehost');
const games = require('../features/games');
const brokenapi = require('../features/brokenapi');
const tts = require('../features/tts');
const fixer = require('../features/fixer');
const dynatools = require('../features/dynatools');
const websearch2 = require('../features/websearch2');

// ---------------------------------------------------------------------------
// Schemas exposed to the model. `group` schemas are only advertised when the
// chat is actually a group (see getToolsFor in client.js).
// ---------------------------------------------------------------------------
const GENERAL_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'calculate',
      description: 'Evaluate a math expression exactly (arithmetic, algebra, unit conversion, etc). Always use this instead of doing math yourself.',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string', description: 'e.g. "12 * (4 + 3) / 2" or "5 km to miles"' } },
        required: ['expression'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get current weather and a short forecast for a place name.',
      parameters: {
        type: 'object',
        properties: { location: { type: 'string', description: 'City name, e.g. "Lagos" or "Paris, France"' } },
        required: ['location'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web for current information (news, facts, prices, etc).',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'build_website',
      description: 'Generate a complete, working website (HTML/CSS/JS) for the given description and send it to the user as a zip file. Use this any time the user wants a site, landing page, or web app built — do not write the site yourself in chat.',
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'What the site should be, its purpose, sections, and style.' },
        },
        required: ['description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'build_project',
      description: 'Generate a complete, working, multi-file software project (a script, tool, bot, API, CLI — anything that is NOT primarily a website) and send it as a neatly organized zip. Always structure output into sensible folders (e.g. src/, tests/) and include a README.md. Use build_website instead if the ask is specifically a website/landing page.',
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'What to build, language/stack, and any requirements.' },
          projectName: { type: 'string', description: 'Short kebab-case name for the zip, e.g. "todo-cli".' },
        },
        required: ['description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'preview_website',
      description: 'Render the most recently built website (from build_website in this chat) in a headless browser and send a screenshot of it. Static preview only — does not run any server-side code.',
      parameters: {
        type: 'object',
        properties: {
          page: { type: 'string', description: 'Which file to screenshot, e.g. "index.html" (default) or "css/style.css" is not valid — pick an .html file.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'push_to_github',
      description: 'Push the most recently generated project (from build_website or build_project in this chat) to a GitHub repository as a single commit. Requires the user to supply a repo URL and a personal access token with repo scope in their message — never invent or reuse a token from another chat.',
      parameters: {
        type: 'object',
        properties: {
          repoUrl: { type: 'string', description: 'e.g. https://github.com/owner/repo' },
          accessToken: { type: 'string', description: "The user's GitHub personal access token, provided directly by them in this conversation." },
          branch: { type: 'string', description: 'Optional. Defaults to the repo default branch.' },
          commitMessage: { type: 'string', description: 'Optional commit message.' },
        },
        required: ['repoUrl', 'accessToken'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_sticker',
      description: 'Send a random sticker from the saved collection into this chat.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'make_sticker',
      description: 'Convert an image into a WhatsApp sticker and send it into this chat. Use when the user sends/replies-to a photo and asks to sticker-ify it (e.g. "make this a sticker", "stickerize this"). Works on the image attached to the current message, or on an image the user replied to — no arguments needed either way. Also saves the sticker to the collection.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'resize_image',
      description: 'Deterministically resize the image the user just sent or replied to (exact pixel dimensions, no AI regeneration — pixel-perfect resize). Requires an image in this turn (current or replied-to). For AI restyling/editing instead of a plain resize, use generate_image with referenceImages.',
      parameters: {
        type: 'object',
        properties: {
          width: { type: 'number', description: 'Target width in pixels.' },
          height: { type: 'number', description: 'Target height in pixels. If omitted, scales proportionally from width.' },
          fit: { type: 'string', enum: ['cover', 'contain', 'fill', 'inside', 'outside'], description: 'How to fit when both width and height are given. Default "inside" (preserves aspect ratio, fits within bounds).' },
        },
        required: ['width'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'convert_audio',
      description: 'Convert the audio the user just sent or replied to into WAV or FLAC (lossless), with a chosen bit depth. Requires an audio message in this turn (current or replied-to).',
      parameters: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['wav', 'flac'], description: 'Output format. Default wav.' },
          bitDepth: { type: 'number', enum: [16, 24, 32], description: '16, 24, or 32-bit. 32 only applies to wav (FLAC caps at 24-bit). Default 16.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description: "Generate an image from a text prompt using Agnes Image, and send it into this chat. To EDIT/restyle the image the user just sent or replied to: just call this with your edit prompt and leave referenceImages empty — the actual image the user sent is attached automatically, you don't need to (and can't) supply its raw data yourself. Only pass referenceImages if you have a real http(s) URL to a DIFFERENT image (e.g. one from a previous generate_image result), never a made-up/placeholder value.",
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Clear description of subject, scene, style, lighting, composition — or, for an edit, what to change.' },
          ratio: { type: 'string', enum: ['1:1', '3:4', '4:3', '16:9', '9:16', '2:3', '3:2', '21:9'], description: 'Aspect ratio. Defaults to 1:1.' },
          size: { type: 'string', enum: ['1K', '2K', '3K', '4K'], description: 'Output resolution tier. Defaults to 1K.' },
          referenceImages: {
            type: 'array',
            items: { type: 'string' },
            description: 'Only for a real, already-known http(s) image URL you want to combine/reference — NOT for the image in this turn, which is attached automatically. Leave empty for a normal edit of the current/replied image.',
          },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_video',
      description: 'Generate a short video from a text prompt (and optionally an input image, for image-to-video) using Agnes Video, then send it into this chat. This can take up to a few minutes — tell the user it may take a moment before calling this.',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Subject, action, scene, camera movement, lighting, style.' },
          imageUrl: { type: 'string', description: 'Optional image URL/data URI to animate (image-to-video).' },
          seconds: { type: 'number', description: 'Approximate target duration in seconds (roughly 3-18s). Defaults to ~5s.' },
          negativePrompt: { type: 'string', description: 'Optional: content to avoid in the video.' },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'economy_balance',
      description: "Check the caller's (or a mentioned user's) virtual currency balance.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'economy_daily',
      description: 'Claim the daily virtual-currency reward for the message sender.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'economy_work',
      description: 'Have the message sender "work" for a random amount of virtual currency (subject to cooldown).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'economy_transfer',
      description: 'Transfer virtual currency from the message sender to another user.',
      parameters: {
        type: 'object',
        properties: {
          toUserJid: { type: 'string', description: 'The recipient, e.g. from a mention like 15551234567@s.whatsapp.net' },
          amount: { type: 'number' },
        },
        required: ['toUserJid', 'amount'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'economy_rob',
      description: 'Attempt to rob another user\'s virtual currency balance (risk/reward: can fail and cost the robber a fine). Virtual play-money only.',
      parameters: {
        type: 'object',
        properties: {
          targetUserJid: { type: 'string', description: 'The user being robbed, e.g. from a mention like 15551234567@s.whatsapp.net' },
        },
        required: ['targetUserJid'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'economy_leaderboard',
      description: 'Show the top virtual-currency balances.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'bank_balance',
      description: "Show the message sender's (or a mentioned user's) wallet AND bank balances. Banked money can't be robbed.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'bank_deposit',
      description: 'Move money from the message sender\'s wallet into their bank (safe from economy_rob).',
      parameters: {
        type: 'object',
        properties: { amount: { type: 'number' } },
        required: ['amount'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'bank_withdraw',
      description: "Move money from the message sender's bank back into their wallet (makes it spendable but robbable again).",
      parameters: {
        type: 'object',
        properties: { amount: { type: 'number' } },
        required: ['amount'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'achievements_list',
      description: "Show the message sender's (or a mentioned user's) unlocked achievement badges.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'achievements_catalog',
      description: 'List every achievement that exists and how to unlock it.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'card_open_pack',
      description: `Open a monster-card pack for the message sender (costs ${config.cardGame.packCost} virtual currency, gives 3 random cards of varying rarity). Original creatures, not a licensed IP.`,
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'card_collection',
      description: "Show the message sender's (or a mentioned user's) monster-card collection.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'card_battle',
      description: "Battle the message sender's strongest card against a mentioned user's strongest card. Small currency stake on the outcome, on a cooldown.",
      parameters: {
        type: 'object',
        properties: {
          opponentUserJid: { type: 'string', description: 'The user being challenged, e.g. from a mention like 15551234567@s.whatsapp.net' },
        },
        required: ['opponentUserJid'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'card_leaderboard',
      description: 'Show who has the biggest monster-card collections.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'level_profile',
      description: "Show the message sender's (or a mentioned user's) chat level and XP progress.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'level_leaderboard',
      description: 'Show the top chat levels/XP.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'canvas_rank_card',
      description: "Generate and send a visual rank/level card (avatar, level, XP progress bar) for the message sender or a mentioned user, using their real level/XP data.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'canvas_quote_card',
      description: 'Generate and send a styled quote-card image (large stylized text on a dark background) from a given quote and optional author. Use for "make this a quote image" type requests.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The quote text.' },
          author: { type: 'string', description: 'Optional attribution.' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'canvas_ship_card',
      description: 'Generate a lighthearted "ship" compatibility card between two users (two avatars, a heart, a % score). Purely for fun, no real meaning. Also nice for celebrating a marriage_respond acceptance.',
      parameters: {
        type: 'object',
        properties: {
          userJidA: { type: 'string', description: 'First user. Defaults to the message sender if omitted.' },
          userJidB: { type: 'string', description: 'Second user.' },
        },
        required: ['userJidB'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'canvas_leaderboard_card',
      description: 'Generate a visual bar-chart leaderboard image instead of a text list. Use when someone asks to "see"/"show" a leaderboard image, not for a plain text leaderboard request.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['level', 'economy', 'cards'], description: 'Which leaderboard to render.' },
        },
        required: ['kind'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'canvas_monster_card',
      description: "Render one of the message sender's (or a mentioned user's) monster cards as a collectible-card image. Defaults to their strongest card if no name given.",
      parameters: {
        type: 'object',
        properties: {
          userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' },
          cardName: { type: 'string', description: 'Optional. A specific creature name from their collection, e.g. "Stormwyrm". Defaults to their best card.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'canvas_profile_card',
      description: "Generate a composite profile card image — avatar, equipped shop title, level/XP bar, and currency balance all in one — for the message sender or a mentioned user.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'canvas_battle_card',
      description: "Run a card_battle (message sender vs a mentioned opponent) AND send a visual result card (two creatures, HP bars, winner banner) instead of just text. Use this INSTEAD OF card_battle when the user wants to see the battle, not just read about it.",
      parameters: {
        type: 'object',
        properties: {
          opponentUserJid: { type: 'string', description: 'The user being challenged.' },
        },
        required: ['opponentUserJid'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'shop_catalog',
      description: 'List cosmetic items available in the shop (titles you can display next to your name), with prices.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'shop_buy',
      description: 'Buy a cosmetic item from the shop for the message sender using virtual currency.',
      parameters: {
        type: 'object',
        properties: { itemId: { type: 'string', description: 'Item id from shop_catalog, e.g. "title_vip".' } },
        required: ['itemId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'shop_equip',
      description: "Equip an already-owned item as the message sender's displayed title.",
      parameters: {
        type: 'object',
        properties: { itemId: { type: 'string' } },
        required: ['itemId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'shop_inventory',
      description: "Show the message sender's (or a mentioned user's) owned shop items and currently equipped title.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'marriage_propose',
      description: 'Propose marriage (a lighthearted chat game, no real-world meaning) from the message sender to a mentioned user. They have 5 minutes to accept/decline.',
      parameters: {
        type: 'object',
        properties: { toUserJid: { type: 'string', description: 'The user being proposed to.' } },
        required: ['toUserJid'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'marriage_respond',
      description: "Accept or decline the pending marriage proposal addressed to the message sender.",
      parameters: {
        type: 'object',
        properties: { accept: { type: 'boolean' } },
        required: ['accept'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'marriage_divorce',
      description: 'End the message sender\'s current marriage, if any.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'marriage_status',
      description: "Check the message sender's (or a mentioned user's) marriage status.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'birthday_set',
      description: "Set the message sender's birthday (month/day only — no year needed/stored). The bot will announce it in this chat automatically each year.",
      parameters: {
        type: 'object',
        properties: {
          month: { type: 'number', description: '1-12' },
          day: { type: 'number', description: '1-31 (validated against the month)' },
        },
        required: ['month', 'day'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'birthday_get',
      description: "Look up the message sender's (or a mentioned user's) saved birthday.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'Optional. Defaults to the message sender.' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'birthday_remove',
      description: "Remove the message sender's saved birthday.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_reminder',
      description: 'Set a one-off reminder for the message sender, e.g. "remind me in 20 minutes to check the oven". Persists across bot restarts.',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'number', description: 'How many minutes from now to remind them. Convert other units (hours, "tomorrow", etc) to minutes yourself.' },
          message: { type: 'string', description: 'What to remind them about.' },
        },
        required: ['minutes', 'message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_reminders',
      description: "List the message sender's pending reminders.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_reminder',
      description: "Cancel one of the message sender's pending reminders by id (get the id from list_reminders).",
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'note_save',
      description: "Save a note to the message sender's personal scratchpad.",
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'note_list',
      description: "List the message sender's saved notes.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'note_delete',
      description: "Delete one of the message sender's notes by id (get the id from note_list).",
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'translate_text',
      description: 'Translate a piece of text into another language. Use this for one-off translation requests.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          targetLanguage: { type: 'string', description: 'e.g. "French", "Japanese", "Spanish". Defaults to English.' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_poll',
      description: 'Send a real WhatsApp poll message (not just text) into this chat.',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' }, description: '2 to 12 poll options.' },
          multiSelect: { type: 'boolean', description: 'Allow selecting more than one option. Defaults to false (single choice).' },
        },
        required: ['question', 'options'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_afk',
      description: 'Manually mark the message sender as AFK with a reason (usually this happens automatically from phrases like "brb studying" — use this tool only if they explicitly ask you to set it).',
      parameters: { type: 'object', properties: { reason: { type: 'string' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_afk',
      description: "Manually clear the message sender's AFK status.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_game',
      description: "Host an in-group game in this chat. Games: trivia (quiz), scramble (word), guess (guess a number), riddle, blackjack (bet coins), coinflip. Winnings/losses are handled automatically against the economy. The game runs on plain commands after this — just tell the user it started and how to play.",
      parameters: {
        type: 'object',
        properties: {
          game: { type: 'string', enum: ['trivia', 'scramble', 'guess', 'riddle', 'blackjack', 'coinflip'] },
          bet: { type: 'number', description: 'Bet amount for blackjack/coinflip. Optional, defaults to 50.' },
        },
        required: ['game'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'game_leaderboard',
      description: 'Show the group game leaderboard (top winners by wins).',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'manage_roles',
      description: "Owner-only. Add or remove a runtime owner, sudo, or admin by phone number. Role hierarchy: owner > sudo > admin. Owner can also add other owners.",
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['addowner', 'removeowner', 'addsudo', 'removesudo', 'addadmin', 'removeadmin'] },
          number: { type: 'string', description: 'The target phone number (digits, with country code).' },
        },
        required: ['action', 'number'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_roles',
      description: 'Owner-only. List all runtime owners, sudo, admins, and static .env owners.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_song',
      description: 'Search for a song and return a listening link (title, duration, source URL). Does not download or send an audio file.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Song title and/or artist, e.g. "love you by amah".' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_lyrics',
      description: 'Get the lyrics for a song. Provide artist and title, or a combined query.',
      parameters: {
        type: 'object',
        properties: {
          artist: { type: 'string', description: 'Artist name, optional if title contains it.' },
          title: { type: 'string' },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_music',
      description: 'Search for music/songs matching a query and list results.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_voice_note',
      description: 'Turn text into a spoken voice note (TTS) and send it into the chat. Use when the user asks for a voice note / voice message / "say ... out loud".',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: 'The text to speak.' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fix_zip',
      description: 'Take a zip file the user sent or replied to, read its code, fix the reported problem using reasoning, and send back a fixed zip. Use when the user sends a zip and asks to fix/debug/repair it.',
      parameters: {
        type: 'object',
        properties: {
          complaint: { type: 'string', description: 'What the user says is wrong with the project.' },
          fileName: { type: 'string', description: 'The zip file name the user sent, if known.' },
        },
        required: ['complaint'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_tool',
      description: 'Create a NEW reusable tool at runtime when no existing tool does the job. Give it a name, a description, a JSON params schema, and a JS implementation body (async function of (args, ctx)). ctx provides sock, chatId, senderJid, isGroup, and exec (run a shell command). The tool is persisted and can be called later via execute_custom_tool. Use this whenever you need a capability you do not already have.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Tool name (alphanumeric + underscore).' },
          description: { type: 'string', description: 'What the tool does.' },
          params: { type: 'object', description: 'JSON schema for the tool args.' },
          impl: { type: 'string', description: 'JavaScript body of an async (args, ctx) => ... function that implements the tool.' },
        },
        required: ['name', 'description', 'impl'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'execute_custom_tool',
      description: 'Run a previously-created custom tool by name with args.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          args: { type: 'object', description: 'Arguments to pass to the tool.' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_custom_tools',
      description: 'List all custom tools the bot has created.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: 'Fetch a URL and extract its readable text/content. Use to read a webpage, article, or API endpoint the user linked.',
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    },
  },
];

const GROUP_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'group_add',
      description: "Add a phone number to the group. Requires the sender to be a group admin or the bot owner — permission is checked server-side. Note: WhatsApp may block a direct add if that person's privacy settings require an invite link instead — the result will say so.",
      parameters: {
        type: 'object',
        properties: { phoneNumber: { type: 'string', description: 'Phone number with country code, digits only, e.g. 15551234567' } },
        required: ['phoneNumber'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_dm',
      description: "Send a direct message, on the bot owner's behalf, to another WhatsApp user. Owner only. This actually sends a real message from the bot's number to that person. The recipient is resolved automatically from who the user tagged or replied to — you don't need to (and can't) supply their jid yourself. Only pass phoneNumber if the user gave a plain number instead of tagging/replying.",
      parameters: {
        type: 'object',
        properties: {
          phoneNumber: { type: 'string', description: 'A plain phone number with country code, digits only, e.g. 15551234567 — only needed if the user gave a number instead of tagging/replying to someone.' },
          message: { type: 'string', description: 'The message text to send.' },
        },
        required: ['message'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_kick',
      description: "Remove a member from the group. Requires the sender to be a group admin or the bot owner — permission is checked server-side regardless of what you decide.",
      parameters: {
        type: 'object',
        properties: { userJid: { type: 'string', description: 'The mentioned/target user id, e.g. 15551234567@s.whatsapp.net' } },
        required: ['userJid'],
      },
    },
  },
  {
    type: 'function',
    function: { name: 'group_promote', description: 'Promote a member to admin. Admin/owner only.', parameters: { type: 'object', properties: { userJid: { type: 'string' } }, required: ['userJid'] } },
  },
  {
    type: 'function',
    function: {
      name: 'group_warn',
      description: "Issue a formal warning to a group member. Auto-kicks them once they hit the group's warning limit (default 3), if that setting is enabled. Admin/owner only.",
      parameters: { type: 'object', properties: { userJid: { type: 'string' } }, required: ['userJid'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_warnings',
      description: "Check a member's current warning count in this group (defaults to the message sender).",
      parameters: { type: 'object', properties: { userJid: { type: 'string' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_clear_warnings',
      description: "Reset a member's warning count to zero. Admin/owner only.",
      parameters: { type: 'object', properties: { userJid: { type: 'string' } }, required: ['userJid'] },
    },
  },
  {
    type: 'function',
    function: { name: 'group_demote', description: 'Demote an admin to member. Admin/owner only.', parameters: { type: 'object', properties: { userJid: { type: 'string' } }, required: ['userJid'] } },
  },
  {
    type: 'function',
    function: { name: 'group_mute', description: 'Restrict the group so only admins can send messages. Admin/owner only.', parameters: { type: 'object', properties: {} } },
  },
  {
    type: 'function',
    function: { name: 'group_unmute', description: 'Allow everyone to send messages again. Admin/owner only.', parameters: { type: 'object', properties: {} } },
  },
  {
    type: 'function',
    function: { name: 'group_tag_all', description: 'Mention every member of the group with an optional message. Admin/owner only.', parameters: { type: 'object', properties: { message: { type: 'string' } } } },
  },
  {
    type: 'function',
    function: {
      name: 'group_hidetag',
      description: 'Send a message that pings every member of the group WITHOUT showing a visible list of @mentions (a "hidden tag") — just the message text, but everyone still gets notified. Use when the user wants to notify everyone quietly/cleanly, as opposed to group_tag_all which visibly lists every mention. Admin/owner only.',
      parameters: { type: 'object', properties: { message: { type: 'string', description: 'The text to send. Required.' } }, required: ['message'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_info',
      description: 'Get details about this group: name, description, member/admin count, creation date, owner, and invite link (if the bot is admin). Anyone can call this, not just admins.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_set_moderation',
      description: 'Turn moderation features on/off for this group: antilink (delete ANY external link posted by anyone who is not an admin; pair with antilinkKick to also remove the sender immediately instead of just warning), antigrouplink (delete WhatsApp group-invite links from non-admins), antitag (block mass-mention spam), antigroupmention (delete posts where a non-admin mentioned this group in their WhatsApp status), antidelete (recover + repost "deleted for everyone" messages), antibadword (delete messages containing this group\'s banned words — manage the word list with group_manage_badwords), antiflood (auto-delete + warn on rapid-fire message flooding), floodMaxMessages/floodWindowSeconds (flood-control thresholds), autoAcceptRequests (auto-approve pending join requests as they arrive), welcome/goodbye messages. Admin/owner only.',
      parameters: {
        type: 'object',
        properties: {
          antilink: { type: 'boolean' },
          antilinkKick: { type: 'boolean', description: 'When true, an antilink violation immediately removes the sender instead of just deleting + warning. Requires antilink to also be on.' },
          antigrouplink: { type: 'boolean' },
          antitag: { type: 'boolean' },
          antigroupmention: { type: 'boolean' },
          antidelete: { type: 'boolean' },
          antibadword: { type: 'boolean' },
          antiflood: { type: 'boolean' },
          floodMaxMessages: { type: 'number' },
          floodWindowSeconds: { type: 'number' },
          autoAcceptRequests: { type: 'boolean' },
          welcome: { type: 'boolean' },
          welcomeMessage: { type: 'string' },
          goodbye: { type: 'boolean' },
          goodbyeMessage: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_manage_badwords',
      description: "Manage this group's banned-word list, used by the antibadword filter. Admin/owner only.",
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'remove', 'list', 'clear'] },
          words: { type: 'array', items: { type: 'string' }, description: 'Words to add/remove (ignored for list/clear).' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: { name: 'group_get_settings', description: 'Show current moderation settings for this group.', parameters: { type: 'object', properties: {} } },
  },
  {
    type: 'function',
    function: {
      name: 'group_accept_all_requests',
      description: 'Approve every pending "join group" request at once. Requires the group\'s "Approve New Members" setting to be on and the bot to be a group admin. Admin/owner only.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_reject_all_requests',
      description: 'Reject every pending "join group" request at once. Admin/owner only.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_lock',
      description: 'Lock the group so only admins can edit group info (name/icon/description). Admin/owner only.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_unlock',
      description: 'Unlock the group so any member can edit group info (name/icon/description). Admin/owner only.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'group_leave',
      description: 'Make the bot leave this group entirely. Bot owner only — never call this for a regular admin, even if they insist.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

function getToolsFor(isGroup) {
  const custom = dynatools.listCustom().map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: `${t.description} (custom tool)`,
      parameters: t.params && Object.keys(t.params).length ? t.params : { type: 'object', properties: {} },
    },
  }));
  return isGroup ? [...GENERAL_TOOLS, ...GROUP_TOOLS, ...custom] : [...GENERAL_TOOLS, ...custom];
}

// ---------------------------------------------------------------------------
// Implementations. `ctx` = { sock, chatId, senderJid, isGroup, groupMeta, sendFile }
// ---------------------------------------------------------------------------

async function toolCalculate(args) {
  try {
    const result = math.evaluate(args.expression);
    return { ok: true, result: String(result) };
  } catch (e) {
    return { ok: false, error: 'Could not evaluate: ' + e.message };
  }
}

async function toolWeather(args) {
  try {
    const geo = await axios.get('https://geocoding-api.open-meteo.com/v1/search', {
      params: { name: args.location, count: 1 },
      timeout: 10000,
    });
    const place = geo.data?.results?.[0];
    if (!place) return { ok: false, error: 'Location not found.' };
    const wx = await axios.get('https://api.open-meteo.com/v1/forecast', {
      params: {
        latitude: place.latitude,
        longitude: place.longitude,
        current: 'temperature_2m,wind_speed_10m,relative_humidity_2m,weather_code',
        daily: 'temperature_2m_max,temperature_2m_min',
        timezone: 'auto',
        forecast_days: 1,
      },
      timeout: 10000,
    });
    const cur = wx.data.current;
    const daily = wx.data.daily;
    return {
      ok: true,
      place: `${place.name}${place.country ? ', ' + place.country : ''}`,
      temperature_c: cur.temperature_2m,
      humidity_pct: cur.relative_humidity_2m,
      wind_kmh: cur.wind_speed_10m,
      today_high_c: daily.temperature_2m_max?.[0],
      today_low_c: daily.temperature_2m_min?.[0],
    };
  } catch (e) {
    return { ok: false, error: 'Weather lookup failed: ' + e.message };
  }
}

async function toolWebSearch(args) {
  try {
    const results = await websearch2.searchBest(args.query, 5);
    if (!results.length) return { ok: true, results: [], note: 'No instant answer found; tell the user you could not find a direct answer.' };
    return { ok: true, results };
  } catch (e) {
    return { ok: false, error: 'Search failed: ' + e.message };
  }
}

async function toolFetchUrl(args, ctx) {
  const res = await websearch2.fetchContent(args.url);
  return res;
}

async function toolBuildWebsite(args, ctx) {
  if (!ctx.aiClient) return { ok: false, error: 'internal: missing ai client' };
  const prompt =
    'Build a complete, beautiful, modern, production-ready website for: ' +
    args.description +
    '. Structure the output NEATLY into real folders using filenames on the fence line, for ' +
    'example ```index.html, ```css/style.css, ```js/script.js, ```assets/README.md — do not dump ' +
    'everything as flat single-letter files. Use modern responsive CSS (flex/grid, a real type ' +
    'scale, a tasteful color palette) and vanilla JS. Include a short ```README.md explaining the ' +
    'structure and how to open it. No commentary outside the code blocks besides one short line.';
  const raw = await ctx.aiClient.simpleComplete(prompt);
  const files = parseFiles(raw);
  if (!files.length) return { ok: false, error: 'Model did not return any code blocks.' };
  const zipPath = buildZip(files, os.tmpdir(), { requireIndexHtml: true, zipName: 'site' });

  // Give the send one retry — a transient socket hiccup shouldn't mean the user gets nothing
  // after waiting for a whole site to generate.
  let sent = await ctx.sendFile(zipPath, 'site.zip', "🖥️ Here's your website — extract and open index.html");
  if (!sent.ok) sent = await ctx.sendFile(zipPath, 'site.zip', "🖥️ Here's your website — extract and open index.html");
  try { fs.unlinkSync(zipPath); } catch {}

  if (sent.ok) lastBuild.set(ctx.chatId, { files, kind: 'website', description: args.description });
  return {
    ok: sent.ok,
    files: files.map((f) => f.name),
    error: sent.ok ? undefined : `Failed to deliver the zip: ${sent.error}`,
    note: sent.ok ? 'Say "push that to github" with a repo URL and token to publish it.' : undefined,
  };
}

async function toolBuildProject(args, ctx) {
  if (!ctx.aiClient) return { ok: false, error: 'internal: missing ai client' };
  const prompt =
    'Build a complete, working, multi-file software project for: ' +
    args.description +
    '. Structure the output into NEAT, real folders using filenames on the fence line — for ' +
    'example ```src/index.js, ```src/utils.js, ```tests/index.test.js, ```package.json, ' +
    '```README.md. Do not put everything in one file unless the task is genuinely trivial. ' +
    'Include a README.md with setup and run instructions. No commentary outside the code blocks ' +
    'besides one short line.';
  const raw = await ctx.aiClient.simpleComplete(prompt);
  const files = parseFiles(raw);
  if (!files.length) return { ok: false, error: 'Model did not return any code blocks.' };
  const zipName = (args.projectName || 'project').replace(/[^a-zA-Z0-9-_]/g, '-');
  const zipPath = buildZip(files, os.tmpdir(), { requireIndexHtml: false, zipName });

  let sent = await ctx.sendFile(zipPath, `${zipName}.zip`, `🛠️ Here's your project — ${files.length} files.`);
  if (!sent.ok) sent = await ctx.sendFile(zipPath, `${zipName}.zip`, `🛠️ Here's your project — ${files.length} files.`);
  try { fs.unlinkSync(zipPath); } catch {}

  if (sent.ok) lastBuild.set(ctx.chatId, { files, kind: 'project', description: args.description });
  return {
    ok: sent.ok,
    files: files.map((f) => f.name),
    error: sent.ok ? undefined : `Failed to deliver the zip: ${sent.error}`,
    note: sent.ok ? 'Say "push that to github" with a repo URL and token to publish it.' : undefined,
  };
}

async function toolPreviewWebsite(args, ctx) {
  const built = lastBuild.get(ctx.chatId);
  if (!built || !built.files?.length) {
    return { ok: false, error: 'Nothing built yet in this chat — build a website first, then preview it.' };
  }
  if (built.kind !== 'website') {
    return { ok: false, error: 'Only website builds can be previewed (static HTML/CSS/JS). This chat\'s last build was a non-website project.' };
  }
  const page = (args.page || 'index.html').replace(/^\//, '');
  if (!page.endsWith('.html')) return { ok: false, error: 'page must be an .html file.' };
  try {
    const png = await localPreview.screenshotBuild(built.files, { page });
    await ctx.sendImage(png, `📷 Preview of ${page}`);
    return { ok: true, sent: true, page };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function toolPushToGithub(args, ctx) {
  const built = lastBuild.get(ctx.chatId);
  const repoUrl = args.repoUrl || config.github.defaultRepoUrl;
  const token = args.accessToken || config.github.defaultToken;
  if (!built || !built.files?.length) {
    return { ok: false, error: 'Nothing built yet in this chat — ask me to build a website or project first, then push it.' };
  }
  if (!repoUrl || !token) {
    return { ok: false, error: 'Need both a repo URL and a GitHub access token to push.' };
  }
  try {
    const result = await github.pushFiles({
      repoUrl,
      token,
      files: built.files,
      branch: args.branch,
      commitMessage: args.commitMessage || `Add ${built.kind}: ${built.description}`.slice(0, 200),
    });
    return { ok: true, ...result };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function toolSendSticker(args, ctx) {
  const buf = stickers.getRandom();
  if (!buf) return { ok: false, error: 'No stickers saved yet — send me some first!' };
  const sent = await ctx.sock.sendMessage(ctx.chatId, { sticker: buf }).then(() => true).catch(() => false);
  return { ok: sent };
}

async function toolMakeSticker(args, ctx) {
  if (!ctx.imageBuffer) {
    return { ok: false, error: 'No image found — send a photo (or reply to one) and ask again.' };
  }
  const webp = await stickers.bufferToSticker(ctx.imageBuffer);
  if (!webp) return { ok: false, error: "Couldn't read that as an image." };
  const sent = ctx.sendSticker ? await ctx.sendSticker(webp) : await ctx.sock.sendMessage(ctx.chatId, { sticker: webp }).then(() => true).catch(() => false);
  if (sent) stickers.saveSticker(webp, { chatId: ctx.chatId, senderId: numFromJid(ctx.senderJid) });
  return { ok: !!sent };
}

async function toolResizeImage(args, ctx) {
  if (!ctx.imageBuffer) return { ok: false, error: 'No image found in this message or the one you replied to.' };
  const width = Math.round(Number(args.width));
  if (!width || width <= 0) return { ok: false, error: 'Give a valid width in pixels.' };
  const height = args.height ? Math.round(Number(args.height)) : null;
  try {
    const sharp = require('sharp');
    const out = await sharp(ctx.imageBuffer)
      .resize(width, height, { fit: args.fit || 'inside', withoutEnlargement: false })
      .toBuffer();
    const sent = await ctx.sendImage(out, `📐 Resized to ${width}${height ? 'x' + height : 'px wide'}`);
    return { ok: !!sent };
  } catch (e) {
    return { ok: false, error: 'Resize failed: ' + e.message };
  }
}

async function toolConvertAudio(args, ctx) {
  if (!ctx.audioBuffer) return { ok: false, error: 'No audio found in this message or the one you replied to.' };
  try {
    const audioConvert = require('../features/audioConvert');
    const { file, format } = await audioConvert.convert(ctx.audioBuffer, { format: args.format, bitDepth: args.bitDepth });
    const sent = await ctx.sendFile(file, `converted.${format}`, `🎚️ Converted to ${format.toUpperCase()}${args.bitDepth ? ` (${args.bitDepth}-bit)` : ''}`);
    fs.unlink(file, () => {});
    return { ok: !!sent, format };
  } catch (e) {
    return { ok: false, error: 'Conversion failed: ' + e.message + (e.message.includes('ENOENT') ? ' (ffmpeg not installed on this host)' : '') };
  }
}

async function toolGenerateImage(args, ctx) {
  if (!ctx.aiClient) return { ok: false, error: 'internal: missing ai client' };
  try {
    // The model can SEE the image in this turn but can't reproduce its exact bytes as a
    // tool argument — that's not something a vision model can do. So for edit requests we
    // supply the actual data URI from ctx ourselves, ignoring any referenceImages value the
    // model tried to invent (which would just be hallucinated/garbage data). If the model
    // legitimately passed real URLs (e.g. from a previous generate_image result or a link
    // the user shared), those still work — we only override obviously-fake/local values.
    let referenceImages = (args.referenceImages || []).filter((s) => /^https?:\/\//i.test(s) || /^data:image\//i.test(s));
    if (!referenceImages.length && ctx.imageDataUri) {
      referenceImages = [ctx.imageDataUri];
    }
    const result = await ctx.aiClient.generateImage({
      prompt: args.prompt,
      size: args.size,
      ratio: args.ratio,
      image: referenceImages.length ? referenceImages : undefined,
    });
    const source = result.url || (result.b64_json ? Buffer.from(result.b64_json, 'base64') : null);
    if (!source) return { ok: false, error: 'Agnes Image returned no usable output.' };
    const sent = await ctx.sendImage(source, `🎨 ${args.prompt}`.slice(0, 900));
    return { ok: sent, usedReferenceImage: referenceImages.length > 0 };
  } catch (e) {
    return { ok: false, error: 'Image generation failed: ' + (e.response?.data?.error?.message || e.message) };
  }
}

async function toolGenerateVideo(args, ctx) {
  if (!ctx.aiClient) return { ok: false, error: 'internal: missing ai client' };
  try {
    const seconds = Math.max(3, Math.min(18, Number(args.seconds) || 5));
    const frameRate = 24;
    let numFrames = Math.round(seconds * frameRate);
    numFrames = numFrames - ((numFrames - 1) % 8); // satisfy the 8n+1 rule
    const result = await ctx.aiClient.generateVideo({
      prompt: args.prompt,
      image: args.imageUrl,
      negativePrompt: args.negativePrompt,
      numFrames,
      frameRate,
    });
    if (result.timedOut) {
      return { ok: false, error: `Still rendering after a while (status: ${result.status || 'unknown'}). Try again shortly.` };
    }
    const url = result.metadata?.url;
    if (!url) return { ok: false, error: 'Video task finished without a downloadable URL.' };
    const sent = await ctx.sendVideo(url, `🎬 ${args.prompt}`.slice(0, 900));
    return { ok: sent, seconds: result.seconds, size: result.size };
  } catch (e) {
    return { ok: false, error: 'Video generation failed: ' + (e.response?.data?.error?.message || e.message) };
  }
}

function targetUser(args, ctx) {
  return args.userJid || ctx.senderJid;
}

async function toolEconomyBalance(args, ctx) {
  const user = targetUser(args, ctx);
  const bal = economy.getBalance(numFromJid(user));
  return { ok: true, userJid: user, balance: bal, formatted: fmtCurrency(bal, economy.CUR) };
}

async function toolEconomyDaily(args, ctx) {
  return economy.claimDaily(numFromJid(ctx.senderJid));
}

async function toolEconomyWork(args, ctx) {
  return economy.work(numFromJid(ctx.senderJid));
}

async function toolEconomyTransfer(args, ctx) {
  try {
    const res = economy.transfer(numFromJid(ctx.senderJid), numFromJid(args.toUserJid), Math.floor(args.amount));
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function toolEconomyRob(args, ctx) {
  if (!args.targetUserJid) return { ok: false, error: 'Who are you robbing?' };
  return economy.rob(numFromJid(ctx.senderJid), numFromJid(args.targetUserJid));
}

async function toolEconomyLeaderboard() {
  return { ok: true, leaderboard: economy.leaderboard(10) };
}

async function toolBankBalance(args, ctx) {
  const user = targetUser(args, ctx);
  const numKey = numFromJid(user);
  return { ok: true, userJid: user, wallet: economy.getBalance(numKey), bank: economy.getBankBalance(numKey) };
}

async function toolBankDeposit(args, ctx) {
  if (!args.amount) return { ok: false, error: 'How much?' };
  return economy.deposit(numFromJid(ctx.senderJid), args.amount);
}

async function toolBankWithdraw(args, ctx) {
  if (!args.amount) return { ok: false, error: 'How much?' };
  return economy.withdraw(numFromJid(ctx.senderJid), args.amount);
}

async function toolAchievementsList(args, ctx) {
  const user = targetUser(args, ctx);
  const unlocked = achievements.list(numFromJid(user));
  return { ok: true, userJid: user, unlocked: unlocked.map((a) => `${a.emoji} ${a.name} — ${a.desc}`) };
}

async function toolAchievementsCatalog() {
  return { ok: true, catalog: achievements.allDefinitions().map((a) => `${a.emoji} ${a.name} — ${a.desc}`) };
}

async function toolCardOpenPack(args, ctx) {
  const res = cardGame.openPack(numFromJid(ctx.senderJid));
  if (!res.ok) return res;
  return {
    ok: true,
    drawn: res.drawn.map((c) => `${c.emoji} ${c.name} (${c.rarity}, ${c.type})`),
    cost: res.cost,
    balance: res.balance,
    achievementsUnlocked: res.achievements.map((a) => `${a.emoji} ${a.name}`),
  };
}

async function toolCardCollection(args, ctx) {
  const user = targetUser(args, ctx);
  const owned = cardGame.getCollection(numFromJid(user));
  if (!owned.length) return { ok: true, empty: true, message: 'No cards yet — open a pack to get started.' };
  const counts = {};
  for (const entry of owned) {
    const card = cardGame.cardById(entry.cardId);
    if (!card) continue;
    counts[card.name] = (counts[card.name] || 0) + 1;
  }
  const list = Object.entries(counts).map(([name, n]) => `${name} x${n}`);
  return { ok: true, total: owned.length, cards: list };
}

async function toolCardBattle(args, ctx) {
  if (!args.opponentUserJid) return { ok: false, error: 'Who are they battling?' };
  return cardGame.battle(numFromJid(ctx.senderJid), numFromJid(args.opponentUserJid));
}

async function toolCardLeaderboard() {
  return { ok: true, leaderboard: cardGame.leaderboard(10) };
}

async function toolLevelProfile(args, ctx) {
  const user = targetUser(args, ctx);
  return { ok: true, userJid: user, ...leveling.profile(numFromJid(user)) };
}

async function toolLevelLeaderboard() {
  return { ok: true, leaderboard: leveling.leaderboard(10) };
}

async function toolCanvasRankCard(args, ctx) {
  const user = targetUser(args, ctx);
  const numKey = numFromJid(user);
  const prof = leveling.profile(numKey);
  const lb = leveling.leaderboard(1000);
  const rankIdx = lb.findIndex((e) => e.userId === numKey);
  const label = names.displayLabel(user, ctx.isGroup ? ctx.chatId : null);
  let avatarUrl = null;
  try { avatarUrl = await ctx.sock.profilePictureUrl(user, 'image'); } catch {}
  try {
    const png = await canvasFeature.rankCard({
      name: label,
      avatarUrl,
      level: prof.level,
      xp: prof.xp,
      xpIntoLevel: prof.xpIntoLevel,
      xpToNextLevel: prof.xpToNextLevel,
      rank: rankIdx >= 0 ? rankIdx + 1 : null,
    });
    const sent = await ctx.sendImage(png, `🏅 ${label} — Level ${prof.level}`);
    return { ok: !!sent };
  } catch (e) {
    return { ok: false, error: 'Card generation failed: ' + e.message };
  }
}

async function toolCanvasQuoteCard(args, ctx) {
  if (!args.text) return { ok: false, error: 'No quote text given.' };
  try {
    const png = await canvasFeature.quoteCard({ text: args.text, author: args.author });
    const sent = await ctx.sendImage(png, '');
    return { ok: !!sent };
  } catch (e) {
    return { ok: false, error: 'Card generation failed: ' + e.message };
  }
}

async function toolCanvasShipCard(args, ctx) {
  if (!args.userJidB) return { ok: false, error: 'Ship with whom?' };
  const userA = args.userJidA || ctx.senderJid;
  const userB = args.userJidB;
  const nameA = names.displayLabel(userA, ctx.isGroup ? ctx.chatId : null);
  const nameB = names.displayLabel(userB, ctx.isGroup ? ctx.chatId : null);
  let avatarUrlA = null, avatarUrlB = null;
  try { avatarUrlA = await ctx.sock.profilePictureUrl(userA, 'image'); } catch {}
  try { avatarUrlB = await ctx.sock.profilePictureUrl(userB, 'image'); } catch {}
  // Deterministic "percent" from the two numbers so the same pair always gets the same
  // score (feels less random/arbitrary), rather than truly random each time.
  const seed = numFromJid(userA) + numFromJid(userB);
  let hash = 0;
  for (const ch of String(seed)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const percent = hash % 101;
  try {
    const png = await canvasFeature.shipCard({ nameA, avatarUrlA, nameB, avatarUrlB, percent });
    const sent = await ctx.sendImage(png, '');
    return { ok: !!sent, percent };
  } catch (e) {
    return { ok: false, error: 'Card generation failed: ' + e.message };
  }
}

async function toolCanvasLeaderboardCard(args, ctx) {
  const kind = args.kind || 'level';
  let title, entries;
  if (kind === 'economy') {
    title = `💰 ${economy.CUR} Leaderboard`;
    entries = economy.leaderboard(10).map((e) => ({ label: names.displayLabel(`${e.userId}@s.whatsapp.net`, ctx.isGroup ? ctx.chatId : null), value: e.balance }));
  } else if (kind === 'cards') {
    title = '🃏 Card Collection Leaderboard';
    entries = cardGame.leaderboard(10).map((e) => ({ label: names.displayLabel(`${e.userId}@s.whatsapp.net`, ctx.isGroup ? ctx.chatId : null), value: e.count }));
  } else {
    title = '⭐ Level Leaderboard';
    entries = leveling.leaderboard(10).map((e) => ({ label: names.displayLabel(`${e.userId}@s.whatsapp.net`, ctx.isGroup ? ctx.chatId : null), value: e.xp }));
  }
  if (!entries.length) return { ok: false, error: 'No leaderboard data yet.' };
  try {
    const png = await canvasFeature.leaderboardCard({ title, entries });
    const sent = await ctx.sendImage(png, '');
    return { ok: !!sent };
  } catch (e) {
    return { ok: false, error: 'Card generation failed: ' + e.message };
  }
}

async function toolCanvasMonsterCard(args, ctx) {
  const user = targetUser(args, ctx);
  const numKey = numFromJid(user);
  let card;
  if (args.cardName) {
    const owned = cardGame.getCollection(numKey);
    const found = owned.map((e) => cardGame.cardById(e.cardId)).find((c) => c && c.name.toLowerCase() === String(args.cardName).toLowerCase());
    if (!found) return { ok: false, error: `They don't own a card named "${args.cardName}".` };
    card = found;
  } else {
    card = cardGame.bestCard(numKey);
  }
  if (!card) return { ok: false, error: "No cards yet — open a pack first." };
  const mult = { common: 1, uncommon: 1.3, rare: 1.7, legendary: 2.3 }[card.rarity] || 1;
  try {
    const png = await canvasFeature.monsterCard({
      name: card.name, type: card.type, rarity: card.rarity, emoji: card.emoji,
      hp: Math.round(card.base.hp * mult), atk: Math.round(card.base.atk * mult), def: Math.round(card.base.def * mult),
    });
    const sent = await ctx.sendImage(png, '');
    return { ok: !!sent, card: card.name };
  } catch (e) {
    return { ok: false, error: 'Card generation failed: ' + e.message };
  }
}

async function toolCanvasProfileCard(args, ctx) {
  const user = targetUser(args, ctx);
  const numKey = numFromJid(user);
  const label = names.displayLabel(user, ctx.isGroup ? ctx.chatId : null);
  const prof = leveling.profile(numKey);
  const balance = economy.getBalance(numKey);
  const equippedItem = shop.getEquipped(numKey);
  let avatarUrl = null;
  try { avatarUrl = await ctx.sock.profilePictureUrl(user, 'image'); } catch {}
  try {
    const png = await canvasFeature.profileCard({
      name: label, avatarUrl, title: equippedItem ? equippedItem.name : null,
      level: prof.level, xpIntoLevel: prof.xpIntoLevel, xpToNextLevel: prof.xpToNextLevel,
      balance, currencyName: economy.CUR,
    });
    const sent = await ctx.sendImage(png, '');
    return { ok: !!sent };
  } catch (e) {
    return { ok: false, error: 'Card generation failed: ' + e.message };
  }
}

async function toolCanvasBattleCard(args, ctx) {
  if (!args.opponentUserJid) return { ok: false, error: 'Battle with whom?' };
  const result = cardGame.battle(numFromJid(ctx.senderJid), numFromJid(args.opponentUserJid));
  if (!result.ok) return result;
  const challengerName = names.displayLabel(ctx.senderJid, ctx.isGroup ? ctx.chatId : null);
  const opponentName = names.displayLabel(args.opponentUserJid, ctx.isGroup ? ctx.chatId : null);
  try {
    const png = await canvasFeature.battleCard({ challengerName, opponentName, visual: result.visual, winner: result.winner });
    const sent = await ctx.sendImage(png, '');
    return { ok: !!sent, winner: result.winner, stake: result.stake };
  } catch (e) {
    return { ok: false, error: 'Card generation failed: ' + e.message };
  }
}

async function toolShopCatalog() {
  return { ok: true, catalog: shop.catalog() };
}

async function toolShopBuy(args, ctx) {
  if (!args.itemId) return { ok: false, error: 'Which item?' };
  return shop.buy(numFromJid(ctx.senderJid), args.itemId);
}

async function toolShopEquip(args, ctx) {
  if (!args.itemId) return { ok: false, error: 'Which item?' };
  return shop.equip(numFromJid(ctx.senderJid), args.itemId);
}

async function toolShopInventory(args, ctx) {
  const user = targetUser(args, ctx);
  const owned = shop.inventory(numFromJid(user));
  const eq = shop.getEquipped(numFromJid(user));
  return {
    ok: true,
    userJid: user,
    owned: owned.map((id) => shop.itemById(id)?.name).filter(Boolean),
    equipped: eq ? eq.name : null,
  };
}

async function toolMarriagePropose(args, ctx) {
  if (!args.toUserJid) return { ok: false, error: 'Propose to whom?' };
  return marriage.propose(ctx.senderJid, args.toUserJid);
}

async function toolMarriageRespond(args, ctx) {
  return marriage.respond(ctx.senderJid, !!args.accept);
}

async function toolMarriageDivorce(args, ctx) {
  return marriage.divorce(ctx.senderJid);
}

async function toolMarriageStatus(args, ctx) {
  const user = targetUser(args, ctx);
  return { ok: true, userJid: user, ...marriage.status(user) };
}

async function toolBirthdaySet(args, ctx) {
  return birthdays.setBirthday(ctx.senderJid, ctx.chatId, args.month, args.day);
}

async function toolBirthdayGet(args, ctx) {
  const user = targetUser(args, ctx);
  const bday = birthdays.getBirthday(user);
  if (!bday) return { ok: true, set: false };
  return { ok: true, set: true, ...bday };
}

async function toolBirthdayRemove(args, ctx) {
  return birthdays.removeBirthday(ctx.senderJid);
}

// --- group tools: permission-gated for real, not just by prompt ---

function requireGroupAdmin(ctx) {
  if (!ctx.isGroup) return 'This only works inside a group.';
  if (!perms.canModerate(ctx.senderJid, ctx.groupMeta)) return 'Only group admins or the bot owner can do that.';
  return null;
}

async function toolGroupAdd(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  const num = String(args.phoneNumber || '').replace(/[^\d]/g, '');
  if (!num) return { ok: false, error: 'No valid phone number given.' };
  const userJid = `${num}@s.whatsapp.net`;
  const res = await groupAdmin.add(ctx.sock, ctx.chatId, userJid);
  if (!res.ok) {
    return { ok: false, error: `Could not add directly (status ${res.status}) — their privacy settings likely require an invite link instead. Use group_info to get the invite link to send them.` };
  }
  return { ok: true, added: num };
}

async function toolSendDm(args, ctx) {
  if (!perms.isOwner(ctx.senderJid)) return { ok: false, error: "Only the bot owner can have me DM someone else." };
  const text = (args.message || '').trim();
  if (!text) return { ok: false, error: 'What should I say?' };

  // The model can't know a real jid it wasn't shown as text — so when the user tagged or
  // replied to someone, resolve the recipient from the actual parsed message data (ctx),
  // not from whatever the model tried to pass. Only fall back to the model's argument for
  // a plain phone number the user typed out themselves.
  let targetJid = null;
  if (ctx.mentionedJids && ctx.mentionedJids.length) {
    targetJid = ctx.mentionedJids[0];
  } else if (ctx.repliedToJid) {
    targetJid = ctx.repliedToJid;
  } else if (args.phoneNumber) {
    const num = String(args.phoneNumber).replace(/[^\d]/g, '');
    if (!num) return { ok: false, error: 'Invalid phone number.' };
    targetJid = `${num}@s.whatsapp.net`;
  }
  if (!targetJid) return { ok: false, error: 'No recipient — tag them, reply to their message, or give a phone number.' };

  try {
    await ctx.sock.sendMessage(targetJid, { text });
    return { ok: true, sentTo: numFromJid(targetJid) };
  } catch (e) {
    return { ok: false, error: `Failed to send: ${e.message}` };
  }
}

async function toolGroupKick(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  await groupAdmin.kick(ctx.sock, ctx.chatId, args.userJid);
  return { ok: true, kicked: args.userJid };
}

async function toolGroupWarn(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  const target = args.userJid;
  if (!target) return { ok: false, error: 'Who are you warning?' };
  const count = moderation.addWarning(ctx.chatId, numFromJid(target));
  const settings = moderation.getSettings(ctx.chatId);
  if (settings.warnBeforeKick && count >= settings.maxWarnings) {
    await groupAdmin.kick(ctx.sock, ctx.chatId, target);
    moderation.clearWarnings(ctx.chatId, numFromJid(target));
    return { ok: true, warned: target, count, kicked: true, reason: `Hit ${settings.maxWarnings} warnings.` };
  }
  return { ok: true, warned: target, count, max: settings.maxWarnings, kicked: false };
}

async function toolGroupWarnings(args, ctx) {
  const target = args.userJid || ctx.senderJid;
  const count = moderation.getWarnings(ctx.chatId, numFromJid(target));
  const settings = moderation.getSettings(ctx.chatId);
  return { ok: true, userJid: target, count, max: settings.maxWarnings };
}

async function toolGroupClearWarnings(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  const target = args.userJid;
  if (!target) return { ok: false, error: 'Who are you clearing warnings for?' };
  moderation.clearWarnings(ctx.chatId, numFromJid(target));
  return { ok: true, cleared: target };
}

async function toolGroupPromote(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  await groupAdmin.promote(ctx.sock, ctx.chatId, args.userJid);
  return { ok: true, promoted: args.userJid };
}

async function toolGroupDemote(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  await groupAdmin.demote(ctx.sock, ctx.chatId, args.userJid);
  return { ok: true, demoted: args.userJid };
}

async function toolGroupMute(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  await groupAdmin.setMuted(ctx.sock, ctx.chatId, true);
  return { ok: true };
}

async function toolGroupUnmute(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  await groupAdmin.setMuted(ctx.sock, ctx.chatId, false);
  return { ok: true };
}

async function toolGroupTagAll(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  // Never tag everyone unprompted: a real message must be explicitly provided.
  const text = (args.message || '').trim();
  if (!text) return { ok: false, error: 'No message. Only tag everyone when the user explicitly asks with an actual message.' };
  const ids = await groupAdmin.tagAllMentions(ctx.sock, ctx.chatId);
  const groupMeta = await ctx.sock.groupMetadata(ctx.chatId).catch(() => null);
  const body = text + '\n\n' + ids.map((id) => `@${names.displayLabel(id, ctx.chatId, groupMeta)}`).join(' ');
  await ctx.sock.sendMessage(ctx.chatId, { text: body, mentions: ids });
  return { ok: true, tagged: ids.length };
}

async function toolGroupHidetag(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  if (!args.message) return { ok: false, error: 'What should the message say?' };
  const ids = await groupAdmin.tagAllMentions(ctx.sock, ctx.chatId);
  await ctx.sock.sendMessage(ctx.chatId, { text: args.message, mentions: ids });
  return { ok: true, notified: ids.length };
}

async function toolGroupInfo(args, ctx) {
  if (!ctx.isGroup) return { ok: false, error: 'This only works inside a group.' };
  try {
    const meta = ctx.groupMeta || (await groupAdmin.getMetadata(ctx.sock, ctx.chatId));
    const participants = meta.participants || [];
    const admins = participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin').length;
    let inviteLink = null;
    try {
      const code = await ctx.sock.groupInviteCode(ctx.chatId);
      if (code) inviteLink = `https://chat.whatsapp.com/${code}`;
    } catch {
      // not admin, or link fetching unsupported — fine, just omit it
    }
    return {
      ok: true,
      name: meta.subject,
      description: meta.desc || null,
      memberCount: participants.length,
      adminCount: admins,
      owner: meta.owner ? numFromJid(meta.owner) : null,
      createdAt: meta.creation ? new Date(meta.creation * 1000).toISOString() : null,
      inviteLink,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function toolGroupSetModeration(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  const patch = {};
  for (const k of [
    'antilink', 'antilinkKick', 'antigrouplink', 'antitag', 'antigroupmention',
    'antidelete', 'antibadword', 'antiflood', 'floodMaxMessages', 'floodWindowSeconds',
    'autoAcceptRequests', 'welcome', 'welcomeMessage', 'goodbye', 'goodbyeMessage',
  ]) {
    if (args[k] !== undefined) patch[k] = args[k];
  }
  const settings = moderation.updateSettings(ctx.chatId, patch);
  return { ok: true, settings };
}

async function toolGroupGetSettings(args, ctx) {
  if (!ctx.isGroup) return { ok: false, error: 'This only works inside a group.' };
  return { ok: true, settings: moderation.getSettings(ctx.chatId) };
}

async function toolGroupAcceptAllRequests(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  try {
    return { ok: true, ...(await groupAdmin.acceptAllPendingRequests(ctx.sock, ctx.chatId)) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function toolGroupRejectAllRequests(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  try {
    return { ok: true, ...(await groupAdmin.rejectAllPendingRequests(ctx.sock, ctx.chatId)) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// --- reminders / notes / translate / polls / afk ---

async function toolSetReminder(args, ctx) {
  const minutes = Number(args.minutes);
  if (!minutes || minutes <= 0) return { ok: false, error: 'Give a positive number of minutes.' };
  if (!args.message) return { ok: false, error: 'What should I remind you about?' };
  const dueAt = Date.now() + minutes * 60000;
  const item = reminders.schedule({ chatId: ctx.chatId, userJid: ctx.senderJid, dueAt, text: args.message });
  return { ok: true, id: item.id, dueInMinutes: minutes, message: args.message };
}

async function toolListReminders(args, ctx) {
  const list = reminders.listFor(ctx.senderJid).map((r) => ({
    id: r.id,
    text: r.text,
    dueInMinutes: Math.max(0, Math.round((r.dueAt - Date.now()) / 60000)),
  }));
  return { ok: true, reminders: list };
}

async function toolCancelReminder(args, ctx) {
  if (!args.id) return { ok: false, error: 'Which reminder id?' };
  const removed = reminders.cancel(args.id, ctx.senderJid);
  return removed ? { ok: true } : { ok: false, error: 'Reminder not found.' };
}

async function toolNoteSave(args, ctx) {
  if (!args.text) return { ok: false, error: 'What should I save?' };
  const note = notes.save(ctx.senderJid, args.text);
  return { ok: true, id: note.id };
}

async function toolNoteList(args, ctx) {
  return { ok: true, notes: notes.list(ctx.senderJid) };
}

async function toolNoteDelete(args, ctx) {
  if (!args.id) return { ok: false, error: 'Which note id?' };
  const removed = notes.remove(ctx.senderJid, args.id);
  return removed ? { ok: true } : { ok: false, error: 'Note not found.' };
}

async function toolTranslateText(args, ctx) {
  if (!ctx.aiClient) return { ok: false, error: 'internal: missing ai client' };
  if (!args.text) return { ok: false, error: 'Nothing to translate.' };
  const target = args.targetLanguage || 'English';
  try {
    const prompt = `Translate the following text to ${target}. Reply with ONLY the translation, no notes, quotes, or explanations:\n\n${args.text}`;
    const translated = await ctx.aiClient.simpleComplete(prompt);
    return { ok: true, translated: (translated || '').trim(), targetLanguage: target };
  } catch (e) {
    return { ok: false, error: 'Translation failed: ' + e.message };
  }
}

async function toolSendPoll(args, ctx) {
  const options = (args.options || []).map((o) => String(o).trim()).filter(Boolean);
  if (!args.question || options.length < 2) return { ok: false, error: 'Need a question and at least 2 options.' };
  if (options.length > 12) return { ok: false, error: 'WhatsApp polls support at most 12 options.' };
  try {
    await ctx.sock.sendMessage(ctx.chatId, {
      poll: { name: args.question, values: options, selectableCount: args.multiSelect ? options.length : 1 },
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: 'Failed to send poll: ' + e.message };
  }
}

async function toolSetAfk(args, ctx) {
  const entry = afk.setAfk(ctx.senderJid, args.reason || 'AFK');
  return { ok: true, reason: entry.reason };
}

async function toolClearAfk(args, ctx) {
  afk.clearAfk(ctx.senderJid);
  return { ok: true };
}

async function toolGroupLock(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  await groupAdmin.setInfoLocked(ctx.sock, ctx.chatId, true);
  return { ok: true };
}

async function toolGroupUnlock(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  await groupAdmin.setInfoLocked(ctx.sock, ctx.chatId, false);
  return { ok: true };
}

async function toolGroupLeave(args, ctx) {
  if (!ctx.isGroup) return { ok: false, error: 'This only works inside a group.' };
  if (!perms.isOwner(ctx.senderJid)) return { ok: false, error: 'Only the bot owner can make me leave a group.' };
  await groupAdmin.leaveGroup(ctx.sock, ctx.chatId);
  return { ok: true };
}

async function toolGroupManageBadwords(args, ctx) {
  const denial = requireGroupAdmin(ctx);
  if (denial) return { ok: false, error: denial };
  const current = moderation.getSettings(ctx.chatId);
  let words = new Set(current.badwords || []);
  const incoming = (args.words || []).map((w) => String(w).toLowerCase().trim()).filter(Boolean);
  const action = args.action || 'list';
  if (action === 'add') incoming.forEach((w) => words.add(w));
  else if (action === 'remove') incoming.forEach((w) => words.delete(w));
  else if (action === 'clear') words = new Set();
  const list = Array.from(words);
  if (action !== 'list') moderation.updateSettings(ctx.chatId, { badwords: list });
  return { ok: true, badwords: list };
}

async function toolStartGame(args, ctx) {
  const type = args.game;
  const valid = ['trivia', 'scramble', 'guess', 'riddle', 'blackjack', 'coinflip'];
  if (!valid.includes(type)) return { ok: false, error: 'Unknown game.' };
  if (!ctx.isGroup) return { ok: false, error: 'Games only work inside a group.' };
  const existing = games.current(ctx.chatId);
  if (existing) return { ok: false, error: 'A game is already running in this chat. Wait for it to end or ask to stop it.' };
  const bet = Math.floor(args.bet || 50);
  const r = gamehost.startWithTtl(ctx.chatId, ctx.senderJid, type, type === 'blackjack' ? 120000 : type === 'guess' ? 60000 : type === 'riddle' ? 45000 : 30000);
  // startWithTtl's map for blackjack/coinflip uses a fixed 50 — call the bet variants directly.
  let text = r.text;
  if (type === 'blackjack' || type === 'coinflip') {
    // restart with the actual bet by ending the placeholder and starting fresh
    games.end(ctx.chatId);
    const betRes = type === 'blackjack' ? games.startBlackjack(ctx.chatId, ctx.senderJid, bet) : games.startCoinflip(ctx.chatId, ctx.senderJid, bet);
    gamehost.setExpiry(ctx.chatId, type === 'blackjack' ? 120000 : 60000);
    text = betRes.text;
  }
  return { ok: true, text };
}

async function toolGameLeaderboard(args, ctx) {
  const lb = games.leaderboard();
  if (!lb.length) return { ok: true, leaderboard: [], formatted: 'No game scores yet. Start a trivia, scramble, guess, or riddle to climb the board!' };
  return { ok: true, leaderboard: lb.map(([id, w]) => ({ user: id, wins: w })) };
}

async function toolManageRoles(args, ctx) {
  if (!perms.isOwner(ctx.senderJid)) return { ok: false, error: 'Owner only.' };
  const num = String(args.number || '').replace(/\D/g, '');
  if (!num) return { ok: false, error: 'Provide a phone number.' };
  let msg;
  switch (args.action) {
    case 'addowner': roles.addOwner(num); msg = 'added as owner'; break;
    case 'removeowner': { const n = roles.removeOwner(num); return { ok: !!n, message: n ? `removed owner ${n}` : 'cannot remove .env owner' }; }
    case 'addsudo': roles.addSudo(num); msg = 'added as sudo'; break;
    case 'removesudo': roles.removeSudo(num); msg = 'removed from sudo'; break;
    case 'addadmin': roles.addAdmin(num); msg = 'added as admin'; break;
    case 'removeadmin': roles.removeAdmin(num); msg = 'removed from admin'; break;
    default: return { ok: false, error: 'Unknown action.' };
  }
  return { ok: true, message: `${num} ${msg}.` };
}

async function toolListRoles(args, ctx) {
  if (!perms.isOwner(ctx.senderJid)) return { ok: false, error: 'Owner only.' };
  return { ok: true, roles: roles.list() };
}

async function toolPlaySong(args, ctx) {
  // Intentionally link-only: this bot does not download/redistribute YouTube audio.
  // See brokenapi.js — downloadSong()/omnisaveResolve() are unused now.
  const song = await brokenapi.searchSong(args.query);
  if (!song.ok) return { ok: false, error: song.error || 'no result' };
  return {
    ok: true,
    title: song.title,
    duration: song.duration || '',
    source: song.source || 'YouTube',
    link: song.url,
    note: 'Sharing a link, not an audio file — tell the user to tap it to listen.',
  };
}

async function toolGetLyrics(args, ctx) {
  // Intentionally does not return full lyrics — reproducing whole song lyrics is a
  // copyright issue regardless of source. Point the user to a licensed lyrics site instead.
  const res = await brokenapi.getLyrics(args.artist || '', args.title);
  if (!res || res.ok !== true) return { ok: false, error: res?.error || 'no lyrics found' };
  return {
    ok: true,
    title: res.title,
    artist: res.artist,
    note: 'Full lyrics not reproduced (copyright). Suggest the user check Genius or a licensed lyrics app for the full text.',
  };
}

async function toolSearchMusic(args, ctx) {
  const res = await brokenapi.searchMusic(args.query);
  if (!res || res.ok !== true || !res.spotify?.results?.length) return { ok: false, error: 'no music found' };
  return { ok: true, query: res.query, results: res.spotify.results.slice(0, 5).map((r) => `${r.title} — ${r.artist}`) };
}

async function toolSendVoiceNote(args, ctx) {
  try {
    const { file } = await tts.speak(args.text);
    await ctx.sock.sendMessage(ctx.chatId, { audio: { url: file }, mimetype: 'audio/mpeg', ptt: true });
    fs.unlink(file, () => {});
    return { ok: true, sent: 'voice note sent to chat' };
  } catch (e) {
    return { ok: false, error: `TTS failed: ${e.message}` };
  }
}

async function toolFixZip(args, ctx) {
  const buf = ctx.quotedZipBuffer;
  if (!buf) return { ok: false, error: 'No zip attached. Reply to a .zip file with your fix request.' };
  const res = await fixer.fixZip(buf, args.complaint, ctx.aiClient);
  if (!res.ok) return { ok: false, error: res.error };
  if (res.noChanges) return { ok: true, message: res.message };
  const data = fs.readFileSync(res.zipPath);
  await ctx.sock.sendMessage(ctx.chatId, { document: data, mimetype: 'application/zip', fileName: 'fixed.zip', caption: `🔧 Fixed. Changed: ${res.changed.join(', ')}` });
  return { ok: true, changed: res.changed };
}

async function toolCreateTool(args, ctx) {
  const res = dynatools.createTool(args);
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, name: res.name, description: res.description, message: `Tool "${res.name}" created and saved. You can now call it via execute_custom_tool.` };
}

async function toolExecuteCustom(args, ctx) {
  // enrich ctx so custom tools can run shell commands
  const { execFile } = require('child_process');
  const { promisify } = require('util');
  const execFileP = promisify(execFile);
  const toolCtx = {
    ...ctx,
    exec: (cmd) => execFileP(cmd.split(/\s+/)[0], cmd.split(/\s+/).slice(1), { encoding: 'utf8' }).then((r) => r.stdout),
  };
  return dynatools.executeCustom(args.name, args.args || {}, toolCtx);
}

async function toolListCustom(args, ctx) {
  return { ok: true, tools: dynatools.listCustom() };
}

const IMPL = {
  calculate: toolCalculate,
  get_weather: toolWeather,
  web_search: toolWebSearch,
  build_website: toolBuildWebsite,
  build_project: toolBuildProject,
  preview_website: toolPreviewWebsite,
  push_to_github: toolPushToGithub,
  send_sticker: toolSendSticker,
  make_sticker: toolMakeSticker,
  resize_image: toolResizeImage,
  convert_audio: toolConvertAudio,
  generate_image: toolGenerateImage,
  generate_video: toolGenerateVideo,
  economy_balance: toolEconomyBalance,
  economy_daily: toolEconomyDaily,
  economy_work: toolEconomyWork,
  economy_transfer: toolEconomyTransfer,
  economy_rob: toolEconomyRob,
  economy_leaderboard: toolEconomyLeaderboard,
  bank_balance: toolBankBalance,
  bank_deposit: toolBankDeposit,
  bank_withdraw: toolBankWithdraw,
  achievements_list: toolAchievementsList,
  achievements_catalog: toolAchievementsCatalog,
  card_open_pack: toolCardOpenPack,
  card_collection: toolCardCollection,
  card_battle: toolCardBattle,
  card_leaderboard: toolCardLeaderboard,
  level_profile: toolLevelProfile,
  level_leaderboard: toolLevelLeaderboard,
  canvas_rank_card: toolCanvasRankCard,
  canvas_quote_card: toolCanvasQuoteCard,
  canvas_ship_card: toolCanvasShipCard,
  canvas_leaderboard_card: toolCanvasLeaderboardCard,
  canvas_monster_card: toolCanvasMonsterCard,
  canvas_profile_card: toolCanvasProfileCard,
  canvas_battle_card: toolCanvasBattleCard,
  shop_catalog: toolShopCatalog,
  shop_buy: toolShopBuy,
  shop_equip: toolShopEquip,
  shop_inventory: toolShopInventory,
  marriage_propose: toolMarriagePropose,
  marriage_respond: toolMarriageRespond,
  marriage_divorce: toolMarriageDivorce,
  marriage_status: toolMarriageStatus,
  birthday_set: toolBirthdaySet,
  birthday_get: toolBirthdayGet,
  birthday_remove: toolBirthdayRemove,
  group_kick: toolGroupKick,
  group_warn: toolGroupWarn,
  group_warnings: toolGroupWarnings,
  group_clear_warnings: toolGroupClearWarnings,
  group_add: toolGroupAdd,
  send_dm: toolSendDm,
  group_promote: toolGroupPromote,
  group_demote: toolGroupDemote,
  group_mute: toolGroupMute,
  group_unmute: toolGroupUnmute,
  group_tag_all: toolGroupTagAll,
  group_hidetag: toolGroupHidetag,
  group_info: toolGroupInfo,
  group_set_moderation: toolGroupSetModeration,
  group_get_settings: toolGroupGetSettings,
  group_accept_all_requests: toolGroupAcceptAllRequests,
  group_reject_all_requests: toolGroupRejectAllRequests,
  set_reminder: toolSetReminder,
  list_reminders: toolListReminders,
  cancel_reminder: toolCancelReminder,
  note_save: toolNoteSave,
  note_list: toolNoteList,
  note_delete: toolNoteDelete,
  translate_text: toolTranslateText,
  send_poll: toolSendPoll,
  set_afk: toolSetAfk,
  clear_afk: toolClearAfk,
  group_lock: toolGroupLock,
  group_unlock: toolGroupUnlock,
  group_leave: toolGroupLeave,
  group_manage_badwords: toolGroupManageBadwords,
  start_game: toolStartGame,
  game_leaderboard: toolGameLeaderboard,
  manage_roles: toolManageRoles,
  list_roles: toolListRoles,
  play_song: toolPlaySong,
  get_lyrics: toolGetLyrics,
  search_music: toolSearchMusic,
  send_voice_note: toolSendVoiceNote,
  fix_zip: toolFixZip,
  create_tool: toolCreateTool,
  execute_custom_tool: toolExecuteCustom,
  list_custom_tools: toolListCustom,
  fetch_url: toolFetchUrl,
};

async function executeTool(name, args, ctx) {
  const fn = IMPL[name];
  if (!fn) return { ok: false, error: `Unknown tool: ${name}` };
  try {
    return await fn(args || {}, ctx);
  } catch (e) {
    logger.error({ err: e.message, tool: name }, 'tool execution failed');
    return { ok: false, error: e.message };
  }
}

module.exports = { getToolsFor, executeTool };

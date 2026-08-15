// config.js — loads and validates everything from .env into one object.
require('dotenv').config();

function list(v) {
  return String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const config = {
  whatsapp: {
    pairingNumber: process.env.WHATSAPP_PAIRING_NUMBER || '',
    usePairingCode: (process.env.USE_PAIRING_CODE || 'true') === 'true',
  },
  ownerIds: list(process.env.OWNER_IDS).map((n) => n.replace(/\D/g, '')),
  ai: {
    // Agnes AI is the default brain now (OpenAI-compatible). AGNES_API_KEY is the primary
    // var; AI_API_KEY is kept as a fallback so older .env files still work.
    apiKeys: [
      process.env.AGNES_API_KEY,
      process.env.AGNES_API_KEY_2,
      process.env.AGNES_API_KEY_3,
      process.env.AGNES_API_KEY_4,
    ].filter(Boolean),
    apiKey: process.env.AGNES_API_KEY || process.env.AI_API_KEY || '',
    baseUrl: (process.env.AI_BASE_URL || 'https://apihub.agnes-ai.com/v1').replace(/\/$/, ''),
    // Chat/vision model. 2.5 Flash is a gray-release upgrade of 2.0 Flash — if the API key
    // isn't enrolled yet, requests automatically fall back to `fallbackModel` below.
    model: process.env.AI_MODEL || 'agnes-2.5-flash',
    fallbackModel: process.env.AI_FALLBACK_MODEL || 'agnes-2.0-flash',
    imageModel: process.env.AI_IMAGE_MODEL || 'agnes-image-2.1-flash',
    videoModel: process.env.AI_VIDEO_MODEL || 'agnes-video-v2.0',
    maxToolSteps: Number(process.env.AI_MAX_TOOL_STEPS || 6),
    videoPollTimeoutMs: Number(process.env.AI_VIDEO_POLL_TIMEOUT_MS || 180000),
    videoPollIntervalMs: Number(process.env.AI_VIDEO_POLL_INTERVAL_MS || 5000),
    // Named providers the owner can switch between at runtime with "model <name>".
    // Only official, direct vendor endpoints — no third-party proxies impersonating a
    // vendor's own client to dodge a WAF. Anthropic/OpenAI use standard, undisguised
    // SDK-style requests with the user's own key.
    defaultProvider: process.env.AI_DEFAULT_PROVIDER || 'broken',
    providers: {
      broken: {
        label: 'BROKEN AI (keyless router)',
        baseUrl: (process.env.BROKEN_BASE_URL || 'https://broken-api-production-31d5.up.railway.app').replace(/\/$/, '') + '/v1',
        apiKeys: [], // keyless — the BROKEN proxy needs no user key
        model: process.env.AI_MODEL || 'deepseek',
        fallbackModel: process.env.AI_FALLBACK_MODEL || 'gpt',
        style: 'openai',
      },
      nvidia: {
        label: 'NVIDIA NIM (100+ models)',
        baseUrl: (process.env.BROKEN_BASE_URL || 'https://broken-api-production-31d5.up.railway.app').replace(/\/$/, '') + '/v1',
        apiKeys: [], // keyless — routed through the BROKEN nvidia proxy
        model: process.env.NVIDIA_MODEL || 'nemotron-nano',
        fallbackModel: process.env.NVIDIA_FALLBACK_MODEL || 'glm',
        style: 'openai',
      },
      agnes: {
        label: 'Agnes AI (default)',
        baseUrl: (process.env.AI_BASE_URL || 'https://apihub.agnes-ai.com/v1').replace(/\/$/, ''),
        apiKeys: [process.env.AGNES_API_KEY, process.env.AGNES_API_KEY_2, process.env.AGNES_API_KEY_3, process.env.AGNES_API_KEY_4].filter(Boolean),
        model: process.env.AI_MODEL || 'agnes-2.5-flash',
        fallbackModel: process.env.AI_FALLBACK_MODEL || 'agnes-2.0-flash',
        style: 'openai', // request/response shape
      },
      openai: {
        label: 'OpenAI (direct)',
        baseUrl: 'https://api.openai.com/v1',
        apiKeys: [process.env.OPENAI_API_KEY].filter(Boolean),
        model: process.env.OPENAI_MODEL || 'gpt-4o',
        fallbackModel: process.env.OPENAI_FALLBACK_MODEL || 'gpt-4o-mini',
        style: 'openai',
      },
      anthropic: {
        label: 'Anthropic (direct)',
        baseUrl: 'https://api.anthropic.com/v1',
        apiKeys: [process.env.ANTHROPIC_API_KEY].filter(Boolean),
        model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6',
        fallbackModel: process.env.ANTHROPIC_FALLBACK_MODEL || 'claude-haiku-4-5',
        style: 'anthropic', // different request/response shape — see client.js
      },
    },
  },
  behavior: {
    respondInGroupsAlways: (process.env.RESPOND_IN_GROUPS_ALWAYS || 'false') === 'true',
    botNames: list(process.env.BOT_NAMES || 'broken,agent,bot').map((n) => n.toLowerCase()),
  },
  economy: {
    currencyName: process.env.ECONOMY_CURRENCY_NAME || 'coins',
    dailyAmount: Number(process.env.ECONOMY_DAILY_AMOUNT || 200),
    workMin: Number(process.env.ECONOMY_WORK_MIN || 50),
    workMax: Number(process.env.ECONOMY_WORK_MAX || 300),
    workCooldownMin: Number(process.env.ECONOMY_WORK_COOLDOWN_MIN || 60),
    dailyCooldownHours: Number(process.env.ECONOMY_DAILY_COOLDOWN_HOURS || 24),
    robCooldownMin: Number(process.env.ECONOMY_ROB_COOLDOWN_MIN || 30),
    robSuccessChance: Number(process.env.ECONOMY_ROB_SUCCESS_CHANCE || 0.45),
    robMaxPercent: Number(process.env.ECONOMY_ROB_MAX_PERCENT || 0.25),
    robMinVictimBalance: Number(process.env.ECONOMY_ROB_MIN_VICTIM_BALANCE || 50),
    robFailFinePercent: Number(process.env.ECONOMY_ROB_FAIL_FINE_PERCENT || 0.15),
  },
  leveling: {
    xpPerMessage: Number(process.env.LEVELING_XP_PER_MESSAGE || 15),
    cooldownSeconds: Number(process.env.LEVELING_COOLDOWN_SECONDS || 45),
  },
  cardGame: {
    packCost: Number(process.env.CARDGAME_PACK_COST || 150),
    battleCooldownMin: Number(process.env.CARDGAME_BATTLE_COOLDOWN_MIN || 10),
    battleStake: Number(process.env.CARDGAME_BATTLE_STAKE || 50),
  },
  stickers: {
    replyToStickerChance: Number(process.env.STICKER_REPLY_CHANCE ?? 0.9), // chance to sticker-back when sent a sticker
    randomDropChance: Number(process.env.STICKER_RANDOM_DROP_CHANCE ?? 0.03), // chance per message to randomly drop a sticker
    minSavedForRandomDrop: Number(process.env.STICKER_MIN_FOR_RANDOM_DROP ?? 3),
  },
  github: {
    // Optional fallback token/repo if the user doesn't provide one in-chat. Leave blank
    // to always require the user to supply their own repoUrl + access token per request.
    defaultToken: process.env.GITHUB_DEFAULT_TOKEN || '',
    defaultRepoUrl: process.env.GITHUB_DEFAULT_REPO_URL || '',
  },
  logLevel: process.env.LOG_LEVEL || 'info',
};

if (config.ai.defaultProvider !== 'broken' && !config.ai.apiKey) {
  console.warn('⚠️  No API key set for the default provider — the agent brain may not work. Set AI_DEFAULT_PROVIDER=broken (keyless BROKEN AI router) or add a key.');
}
if (!config.whatsapp.pairingNumber) {
  console.warn('⚠️  WHATSAPP_PAIRING_NUMBER is not set — you will need to scan a QR code instead.');
}

module.exports = config;

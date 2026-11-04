// ai/client.js — talks to the active model provider (owner-switchable at runtime via
// "model <name>") and runs the tool-calling loop: send messages -> model may request tool
// calls -> we execute them for real -> feed results back -> repeat until the model gives a
// plain answer.
//
// Also exposes generateImage() and generateVideo() for the Agnes Image / Agnes Video
// endpoints, which are separate REST APIs (not chat completions, and always use the Agnes
// provider regardless of which chat provider is active). See: https://agnes-ai.com/en/docs/
const axios = require('axios');
const config = require('../config');
const logger = require('../logger');
const { getToolsFor, executeTool } = require('./tools');
const { Collection } = require('../db');

// Agnes Video's result-polling endpoint lives at the API root (…/agnesapi), not under
// /v1 like everything else — so we need the base URL both with and without /v1.
const AGNES_ROOT = config.ai.baseUrl.replace(/\/v1$/, '');

// Persisted owner choice of active chat provider — survives restarts. Falls back to
// config.ai.defaultProvider if never set or if the stored name no longer exists.
const providerOverride = new Collection('ai_provider', {});

function getActiveProviderName() {
  const stored = providerOverride.get('active', null);
  if (stored && config.ai.providers[stored]) return stored;
  return config.ai.providers[config.ai.defaultProvider] ? config.ai.defaultProvider : Object.keys(config.ai.providers)[0];
}

function setActiveProvider(name) {
  if (!config.ai.providers[name]) return { ok: false, error: `Unknown provider "${name}". Options: ${Object.keys(config.ai.providers).join(', ')}` };
  providerOverride.set('active', name);
  return { ok: true, provider: name };
}

function getActiveProvider() {
  return { name: getActiveProviderName(), ...config.ai.providers[getActiveProviderName()] };
}

function listProviders() {
  return Object.entries(config.ai.providers).map(([name, p]) => ({
    name, label: p.label, model: p.model, hasKey: !!(p.apiKeys && p.apiKeys.length),
  }));
}

class AIClient {
  constructor() {
    this.keyIdx = 0;
  }

  // Round-robin across the active provider's available keys.
  nextKey(provider) {
    const keys = provider.apiKeys || [];
    if (!keys.length) return '';
    const k = keys[this.keyIdx % keys.length];
    this.keyIdx++;
    return k;
  }

  _http(provider, key) {
    if (provider.style === 'anthropic') {
      return axios.create({
        baseURL: provider.baseUrl,
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        timeout: 60000,
      });
    }
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = `Bearer ${key}`; // keyless providers (e.g. BROKEN) send no auth
    return axios.create({
      baseURL: provider.baseUrl,
      headers,
      timeout: 60000,
    });
  }

  /** Converts OpenAI-shaped {role, content, tool_calls} messages to Anthropic's Messages
   *  API shape and back. Anthropic uses a top-level `system` field (not a system message
   *  in the array) and `tools`/`tool_use`/`tool_result` blocks instead of `tool_calls`. */
  async _anthropicCompletion(provider, model, messages, tools, key) {
    const http = this._http(provider, key);
    const system = messages.find((m) => m.role === 'system')?.content;
    const rest = messages.filter((m) => m.role !== 'system').map((m) => {
      if (m.role === 'tool') {
        return { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content }] };
      }
      if (m.tool_calls) {
        const blocks = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const c of m.tool_calls) {
          blocks.push({ type: 'tool_use', id: c.id, name: c.function.name, input: JSON.parse(c.function.arguments || '{}') });
        }
        return { role: 'assistant', content: blocks };
      }
      return { role: m.role, content: m.content };
    });
    const anthTools = (tools || []).map((t) => ({
      name: t.function.name, description: t.function.description, input_schema: t.function.parameters,
    }));
    const { data } = await http.post('/messages', {
      model, max_tokens: 4096, system, messages: rest,
      tools: anthTools.length ? anthTools : undefined,
    });
    const textBlock = (data.content || []).find((b) => b.type === 'text');
    const toolBlocks = (data.content || []).filter((b) => b.type === 'tool_use');
    return {
      role: 'assistant',
      content: textBlock?.text || '',
      tool_calls: toolBlocks.length
        ? toolBlocks.map((b) => ({ id: b.id, function: { name: b.name, arguments: JSON.stringify(b.input) } }))
        : undefined,
    };
  }

  async _completionWithModel(provider, model, messages, tools, key) {
    if (provider.style === 'anthropic') {
      return this._anthropicCompletion(provider, model, messages, tools, key);
    }
    const http = this._http(provider, key || this.nextKey(provider));
    const { data } = await http.post('/chat/completions', {
      model,
      messages,
      tools: tools && tools.length ? tools : undefined,

      tool_choice: tools && tools.length ? 'auto' : undefined,
    });
    return data.choices[0].message;
  }

  /** Tries the configured model first; if it 400/404/422s (e.g. gray-release model not
   *  enabled on this key yet), silently retries once with the stable fallback model.
   *  Resolves the active provider (owner-switchable via "model <name>") fresh on every
   *  call so a runtime switch takes effect immediately, no restart needed. */
  async _completion(messages, tools) {
    const provider = getActiveProvider();
    const keyCount = Math.max((provider.apiKeys || []).length, 1);
    const attempts = keyCount * 2; // try each key + model fallback
    let lastErr;
    for (let i = 0; i < attempts; i++) {
      const key = this.nextKey(provider);
      try {
        return await this._completionWithModel(provider, provider.model, messages, tools, key);
      } catch (e) {
        lastErr = e;
        const status = e.response?.status;
        // rate-limit / quota / 429 / insufficient tokens -> rotate to next key
        const rotatable = [429, 401, 403].includes(status) || /rate.?limit|insufficient|quota|balance/i.test(e.message || '');
        const canFallback = provider.fallbackModel && provider.fallbackModel !== provider.model;
        if (canFallback && [400, 404, 422].includes(status)) {
          logger.warn({ model: provider.model, fallback: provider.fallbackModel, provider: provider.name, key: i }, 'AI model unavailable, retrying with fallback');
          try { return await this._completionWithModel(provider, provider.fallbackModel, messages, tools, key); } catch (e2) { lastErr = e2; }
        }
        if (!rotatable && !canFallback) break;
      }
    }
    throw lastErr;
  }

  /** One-shot completion, no tools, no history — used internally (e.g. website generation). */
  async simpleComplete(prompt, system) {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });
    const msg = await this._completion(messages, []);
    return msg.content || '';
  }

  /**
   * Runs the full agent loop for a user turn.
   * @param {object} params
   * @param {string} params.system - system prompt
   * @param {Array}  params.history - prior {role, content} turns (short window)
   * @param {string|Array} params.userText - the new user message. Plain string for text-only
   *   turns, or an OpenAI-style content-block array (e.g. [{type:'text',...},
   *   {type:'image_url',...}]) for vision turns (image sent by the user).
   * @param {object} params.toolCtx - context passed to tool implementations (sock, chatId, senderJid, isGroup, groupMeta, sendFile, sendImage, sendVideo)
   * @returns {Promise<string>} final assistant text
   */
  async runAgent({ system, history, userText, toolCtx }) {
    const tools = getToolsFor(toolCtx.isGroup);
    // give tools access to this client for things like build_website / generate_image
    toolCtx.aiClient = this;

    const messages = [
      { role: 'system', content: system },
      ...(history || []),
      { role: 'user', content: userText },
    ];

    let steps = 0;
    while (steps < config.ai.maxToolSteps) {
      steps++;
      const msg = await this._completion(messages, tools);
      messages.push(msg);

      const calls = msg.tool_calls || [];
      if (!calls.length) {
        return msg.content || '(no response)';
      }

      for (const call of calls) {
        let args = {};
        try {
          args = JSON.parse(call.function.arguments || '{}');
        } catch {
          args = {};
        }
        logger.info({ tool: call.function.name, args }, 'agent: executing tool');
        const result = await executeTool(call.function.name, args, toolCtx);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
    }

    return "I'm going in circles trying to finish that — try rephrasing or breaking it into a smaller ask.";
  }

  /**
   * Agnes Image (text-to-image / image-to-image / multi-image composition).
   * https://agnes-ai.com/en/docs — POST /v1/images/generations
   * @param {object} p
   * @param {string} p.prompt
   * @param {string} [p.size] - '1K' | '2K' | '3K' | '4K' (default '1K')
   * @param {string} [p.ratio] - '1:1' | '3:4' | '4:3' | '16:9' | '9:16' | '2:3' | '3:2' | '21:9'
   * @param {string[]} [p.image] - input image URL(s) or data URIs, for image-to-image / composition
   * @returns {Promise<{url?:string, b64_json?:string}>}
   */
  async generateImage({ prompt, size = '1K', ratio, image }) {
    const body = { model: config.ai.imageModel, prompt, size };
    if (ratio) body.ratio = ratio;
    const extra_body = { response_format: 'url' };
    if (image && image.length) extra_body.image = image;
    body.extra_body = extra_body;

    const { data } = await this._http(config.ai.providers.agnes, this.nextKey(config.ai.providers.agnes)).post('/images/generations', body);
    const item = data?.data?.[0];
    if (!item) throw new Error('Agnes Image returned no result.');
    return item;
  }

  /**
   * Agnes Video (text-to-video / image-to-video / keyframe animation). Async task API:
   * creates the task, then polls until it completes or the configured timeout is hit.
   * https://agnes-ai.com/en/docs — POST /v1/videos, GET /agnesapi?video_id=...
   * @param {object} p
   * @param {string} p.prompt
   * @param {string} [p.image] - image URL for image-to-video
   * @param {string} [p.negativePrompt]
   * @param {number} [p.numFrames] - must be <=441 and follow 8n+1 (default 121 ≈ 5s @ 24fps)
   * @param {number} [p.frameRate] - default 24
   * @param {number} [p.width] - default 1152
   * @param {number} [p.height] - default 768
   * @param {string[]} [p.keyframes] - if provided, generates a keyframe-transition video
   */
  async generateVideo({ prompt, image, negativePrompt, numFrames = 121, frameRate = 24, width = 1152, height = 768, keyframes }) {
    const body = {
      model: config.ai.videoModel,
      prompt,
      width,
      height,
      num_frames: numFrames,
      frame_rate: frameRate,
    };
    if (negativePrompt) body.negative_prompt = negativePrompt;
    if (image) body.image = image;
    if (keyframes && keyframes.length) {
      body.extra_body = { image: keyframes, mode: 'keyframes' };
    }

    const videoKey = this.nextKey(config.ai.providers.agnes);
    const { data: created } = await this._http(config.ai.providers.agnes, videoKey).post('/videos', body);
    const videoId = created.video_id || created.task_id || created.id;
    if (!videoId) throw new Error('Agnes Video did not return a task id.');

    const deadline = Date.now() + config.ai.videoPollTimeoutMs;
    let last = created;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, config.ai.videoPollIntervalMs));
      const { data: poll } = await axios.get(`${AGNES_ROOT}/agnesapi`, {
        params: { video_id: videoId, model_name: config.ai.videoModel },
        headers: { Authorization: `Bearer ${videoKey}` },
        timeout: 30000,
      });
      last = poll;
      if (poll.status === 'completed') return poll;
      if (poll.status === 'failed') throw new Error(poll.error?.message || 'Video generation failed.');
    }
    return { ...last, videoId, timedOut: true };
  }
}

module.exports = { AIClient, getActiveProvider, setActiveProvider, listProviders };

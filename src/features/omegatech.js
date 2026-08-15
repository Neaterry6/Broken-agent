// features/omegatech.js — Omegatech plugins adapted to CommonJS + this bot's sender API.
// Sources: Nano-Banana AI (image gen/edit/blend), Blackbox AI (multi-model chat),
// ReactChannel (WhatsApp channel reactions). Attribution preserved.
const axios = require('axios');

const API = 'https://omegatech-api.dixonomega.tech';
const bananaSession = {};

async function reactTo(sock, jid, msg, emoji) {
  try { await sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }); } catch (e) { /* ignore */ }
}

async function uploadToTmp(buffer) {
  try {
    const FormData = require('form-data');
    const form = new FormData();
    form.append('file', buffer, { filename: 'image.jpg' });
    form.append('type', 'permanent');
    const res = await axios.post('https://tmp.malvryx.dev/upload', form, { headers: form.getHeaders(), timeout: 30000 });
    return res.data?.cdnUrl || res.data?.directUrl || null;
  } catch (e) { return null; }
}

async function getImageBuffer(sock, msg) {
  try {
    const { downloadMediaMessage } = require('@whiskeysockets/baileys');
    const cq = msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage || msg?.message?.imageMessage ? msg : null;
    const src = cq || msg;
    // If the current message has an imageMessage use it; else try to build one from the quoted msg.
    if (src?.message?.imageMessage) return await downloadMediaMessage(src, 'buffer', {}, { logger: require('../logger'), reuploadRequest: sock.updateMediaMessage });
    if (src?.imageMessage) return await downloadMediaMessage({ key: msg.key, message: { imageMessage: src.imageMessage } }, 'buffer', {}, { logger: require('../logger') });
    // Try quoted message object
    const quotedMsg = msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    if (quotedMsg?.imageMessage) {
      return await downloadMediaMessage({ key: msg.key, message: { imageMessage: quotedMsg.imageMessage } }, 'buffer', {}, { logger: require('../logger') });
    }
    return null;
  } catch (e) { return null; }
}

async function hasQuotedImage(msg) {
  const q = msg?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
  return !!(q?.imageMessage);
}

/** .nano <prompt> (text->image) or reply to an image with .nano <prompt> (edit) */
async function nano(sock, { jid, text, msg, sendText, sendImage }) {
  const prompt = (text || '').trim();
  await reactTo(sock, jid, msg, '⏳');
  try {
    let imageUrl = null;
    if (hasQuotedImage(msg)) {
      const buf = await getImageBuffer(sock, msg);
      if (buf) imageUrl = await uploadToTmp(buf);
    }
    if (imageUrl) {
      if (!prompt) { await reactTo(sock, jid, msg, '❌'); return sendText(jid, '⚠️ *Instruction Required*\n\nExample: reply to an image with .nano make it a zombie'); }
      const { data: init } = await axios.get(`${API}/api/ai/nano-banana2?prompt=${encodeURIComponent(prompt)}&image=${encodeURIComponent(imageUrl)}`, { timeout: 30000 });
      let resultUrl = null;
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        const { data: check } = await axios.get(`${API}/api/ai/nano-banana2-result?task_id=${init.task_id}`, { timeout: 30000 });
        if (check.status === 'completed') { resultUrl = check.image_url; break; }
        if (check.status === 'failed') throw new Error('Server reported failure.');
      }
      if (resultUrl) { await sendImage(jid, resultUrl, `✨ *NANO EDIT SUCCESS*\n\n📝 *Prompt:* ${prompt}`); await reactTo(sock, jid, msg, '✅'); return; }
      await reactTo(sock, jid, msg, '❌'); return sendText(jid, '❌ Image edit timed out.');
    } else {
      if (!prompt) { await reactTo(sock, jid, msg, '❌'); return sendText(jid, '⚠️ *Input Required*\n\nUsage: .nano <prompt>'); }
      const { data } = await axios.get(`${API}/api/ai/nano-banana-pro?prompt=${encodeURIComponent(prompt)}`, { timeout: 30000 });
      if (data?.image) { await sendImage(jid, data.image, `🍌 *NANO PRO GENERATION*\n\n📝 *Prompt:* ${prompt}`); await reactTo(sock, jid, msg, '✅'); return; }
      await reactTo(sock, jid, msg, '❌'); return sendText(jid, '❌ No image generated.');
    }
  } catch (e) { await reactTo(sock, jid, msg, '❌'); return sendText(jid, `❌ Generation failed: ${e.message}`); }
}

/** .nanopro — collector mode, .nanopro done <prompt> blends images */
async function nanopro(sock, { jid, text, msg, sender, sendText, sendImage }) {
  const userId = sender || jid;
  const prompt = (text || '').trim();
  if (!bananaSession[userId]) bananaSession[userId] = { images: [] };
  if (/^done/i.test(prompt)) {
    const session = bananaSession[userId];
    const finalPrompt = prompt.replace(/^done/i, '').trim();
    if (session.images.length < 2) return sendText(jid, '⚠️ *Nano-Banana Pro*\n\nPlease add at least 2 images before finishing.');
    if (!finalPrompt) return sendText(jid, '⚠️ *Prompt Required*\n\nUsage: .nanopro done <your prompt>');
    await reactTo(sock, jid, msg, '🕒');
    try {
      let apiUrl = `${API}/api/ai/nanobana-pro-v3?prompt=${encodeURIComponent(finalPrompt)}`;
      session.images.forEach((url, i) => { apiUrl += `&image${i + 1}=${encodeURIComponent(url)}`; });
      const { data: initRes } = await axios.get(apiUrl, { timeout: 30000 });
      if (!initRes.success) throw new Error('API failed to initiate blend.');
      const taskId = initRes.task_id;
      let resultUrl = null, attempts = 0;
      while (!resultUrl && attempts < 25) {
        await new Promise((r) => setTimeout(r, 5000));
        const { data: check } = await axios.get(`${API}/api/ai/nano-banana2-result?task_id=${taskId}`, { timeout: 30000 });
        if (check.status === 'completed' && check.image_url) { resultUrl = check.image_url; break; }
        if (check.status === 'failed') throw new Error('Server reported generation failure.');
        attempts++;
      }
      if (!resultUrl) throw new Error('Generation timed out.');
      await sendImage(jid, resultUrl, `🍌 *NANO-BANANA PRO SUCCESS*\n\n🖼️ *Images Blended:* ${session.images.length}\n📝 *Prompt:* ${finalPrompt}\n🚀 *Source:* Omegatech API`);
      await reactTo(sock, jid, msg, '✅');
      delete bananaSession[userId];
    } catch (e) { await reactTo(sock, jid, msg, '❌'); sendText(jid, `❌ *Error:* ${e.message}`); delete bananaSession[userId]; }
    return;
  }
  const buf = await getImageBuffer(sock, msg);
  const link = buf ? await uploadToTmp(buf) : null;
  if (!link) return sendText(jid, `📸 *Collector Mode*\n\nQuote or send an image with *.nanopro* to add it to the list.\n\nType *.nanopro done <prompt>* when finished.`);
  if (bananaSession[userId].images.length >= 4) return sendText(jid, '❌ *Limit Reached*\n\nMaximum of 4 images allowed.');
  bananaSession[userId].images.push(link);
  await reactTo(sock, jid, msg, '📥');
  return sendText(jid, `✅ *Image ${bananaSession[userId].images.length}/4 Added*\n\nSend another image or type:\n*.nanopro done <prompt>*`);
}

/** .blackbox <prompt> — Blackbox AI multi-model chat */
async function blackbox(sock, { jid, text, msg, sendText }) {
  const prompt = (text || '').trim();
  if (!prompt) return sendText(jid, '🤖 *Blackbox AI*\n\nUsage: .blackbox <prompt>');
  await reactTo(sock, jid, msg, '🤖');
  try {
    // Primary: Omegatech Blackbox (multi-model agent). Falls back to BROKEN AI router if it errors.
    try {
      const { data } = await axios.get(`${API}/api/ai/Blackbox`, { params: { action: 'chat', prompt, model: 'blackboxai/openai/gpt-5.3-codex' }, timeout: 45000 });
      const ans = data?.response || data?.reply || data?.message || data?.answer || data?.result || data?.text;
      if (ans) { await reactTo(sock, jid, msg, '✅'); return sendText(jid, `🤖 *Blackbox AI*\n\n${ans}`); }
    } catch (e) { /* fall through to BROKEN */ }
    // Fallback: BROKEN AI router (real deepseek/gpt/claude/qwen, keyless).
    const { data } = await axios.get('https://broken-api-production-31d5.up.railway.app/api/ai/chat', { params: { q: prompt, provider: 'deepseek' }, timeout: 60000 });
    const ans = data?.answer || data?.response || data?.text;
    await reactTo(sock, jid, msg, '✅');
    return sendText(jid, `🤖 *Blackbox AI*\n\n${ans || 'No response'}`);
  } catch (e) {
    await reactTo(sock, jid, msg, '❌');
    return sendText(jid, `❌ Blackbox failed: ${(e.response && e.response.data && (e.response.data.error || e.response.data.message)) || e.message}`);
  }
}

/** .rch <channel link> <emoji1,emoji2> — React to a WhatsApp channel post */
async function reactChannel(sock, { jid, text, msg, sendText }) {
  const parts = (text || '').trim().split(/\s+/);
  const postLink = parts[0] || '';
  const reactsRaw = parts.slice(1).join(' ');
  if (!postLink || !reactsRaw) return sendText(jid, `⚡ *Usage:*\n.rch <link> <emoji1,emoji2>\n\nExample:\n.rch https://whatsapp.com/channel/xxx 😭,🔥`);
  if (!postLink.includes('whatsapp.com/channel/')) return sendText(jid, '❌ Invalid WhatsApp channel link.');
  const emojis = reactsRaw.split(',').map((e) => e.trim()).filter(Boolean);
  if (!emojis.length) return sendText(jid, '❌ No emojis provided.');
  if (emojis.length > 4) return sendText(jid, '❌ Max 4 emojis allowed.');
  await reactTo(sock, jid, msg, '🕒');
  const userJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjY5OGE2ZGI5MjVjMzUyOTcxZTIyYTdkNSIsImlhdCI6MTc3NTg1NzUyMCwiZXhwIjoxNzc2NDYyMzIwfQ.q7D6potY6cl3n-ZY8nQbetNFqPSl79aF5IIZ_QbtABc';
  const backendUrl = 'https://back.asitha.top/api';
  const siteKey = '6LemKk8sAAAAAH5PB3f1EspbMlXjtwv5C8tiMHSm';
  try {
    const { data: rc } = await axios.get(`${API}/api/tools/recaptcha-v3`, { params: { sitekey: siteKey, url: backendUrl, use_enterprise: 'false' }, timeout: 30000 });
    if (!rc?.success || !rc?.token) throw new Error('Recaptcha bypass failed');
    const http = axios.create({ headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` }, timeout: 30000 });
    const { data: ttk } = await http.post(`${backendUrl}/user/get-temp-token`, { recaptcha_token: rc.token });
    if (!ttk?.token) throw new Error('Temp API key failed');
    await http.post(`${backendUrl}/channel/react-to-post?apiKey=${ttk.token}`, { post_link: postLink, reacts: emojis.join(',') });
    await reactTo(sock, jid, msg, '✅');
    return sendText(jid, '🔥 Reactions sent successfully.');
  } catch (e) {
    await reactTo(sock, jid, msg, '❌');
    return sendText(jid, `❌ Failed: ${(e.response && e.response.data && e.response.data.message) || e.message}`);
  }
}

module.exports = { nano, nanopro, blackbox, reactChannel };

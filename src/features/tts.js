// features/tts.js — text-to-speech for voice notes. Uses msedge-tts (pure Node, talks
// directly to Microsoft's Edge neural-voice service over websocket) — no Python required,
// which was the previous failure point ("TTS isn't running... missing Python").
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'broken-tts-'));

/**
 * Generate a voice-note mp3 from text.
 * @param {string} text
 * @param {object} opts { voice } - Edge voice name (default en-GB-SoniaNeural, UK female)
 * @returns {Promise<{file:string}>} path to the mp3
 */
async function speak(text, opts = {}) {
  const voice = opts.voice || 'en-GB-SoniaNeural';
  const clean = String(text || 'Hello from Broken.').slice(0, 3500);
  const out = path.join(TMP, `vn_${Date.now()}.mp3`);

  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    await tts.toFile(out, clean);
  } catch (e) {
    throw new Error(`TTS failed (${e.message}). Voice "${voice}" may be invalid — try en-GB-SoniaNeural.`);
  }
  if (!fs.existsSync(out)) throw new Error('TTS produced no output');
  return { file: out };
}

module.exports = { speak };

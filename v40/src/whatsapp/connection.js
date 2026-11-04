// whatsapp/connection.js — connects to WhatsApp via Baileys, handles pairing and reconnects.
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const path = require('path');
const config = require('../config');
const logger = require('../logger');

// persistent reconnect counter (reset on successful open) for exponential backoff
let reconnectAttempts = 0;

async function connect(onSocket) {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, '..', '..', 'sessions'));
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    browser: Browsers.appropriate('Chrome'),
    logger: logger.child({ mod: 'baileys' }),
    printQRInTerminal: false,
  });

  if (config.whatsapp.usePairingCode && config.whatsapp.pairingNumber && !sock.authState.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(config.whatsapp.pairingNumber.replace(/\D/g, ''));
        console.log(`\n=== Pairing code: ${code} ===`);
        console.log('Open WhatsApp → Linked Devices → Link a Device → Link with phone number, and enter this code.\n');
      } catch (e) {
        logger.error({ err: e.message }, 'failed to request pairing code');
      }
    }, 3000);
  }

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr && !config.whatsapp.usePairingCode) {
      console.log('\n=== Scan this QR with WhatsApp ===\n');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      logger.info('✅ Connected to WhatsApp');
      reconnectAttempts = 0; // reset backoff on a successful connection
    } else if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = code !== DisconnectReason.loggedOut;
      logger.warn({ code, shouldReconnect }, 'connection closed');
      if (shouldReconnect) {
        // exponential backoff (3s → 6s → 12s → 24s → capped 60s) so we survive
        // transient timeouts (like the 408 'init queries' stall) without hammering.
        reconnectAttempts = Math.min(reconnectAttempts + 1, 5);
        const delay = Math.min(3000 * Math.pow(2, reconnectAttempts - 1), 60000);
        logger.info(`reconnecting in ${delay / 1000}s (attempt ${reconnectAttempts})...`);
        setTimeout(() => connect(onSocket), delay);
      } else {
        logger.error('Logged out — delete the sessions/ folder and restart to re-link.');
      }
    } else if (connection === 'connecting' && reconnectAttempts > 0) {
      // still working through backoff
    }
  });

  onSocket(sock);
  return sock;
}

module.exports = { connect };

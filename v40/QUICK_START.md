# WhatsApp Bot - Quick Start Guide

## ✨ What's New

All 7 features are now FULLY IMPLEMENTED and ready to use:

### 🔄 1. Auto-Reply
Simply reply to any bot message and the bot will automatically respond!

### 🗑️ 2. Delete Messages
Reply to any message with just: `delete`

### ⚙️ 3. Daemon Toggles
Owner-only commands:
- `.broken dmon` - Enable bot (respond to all)
- `.broken dmoff` - Disable bot (ignore all)
- `.broken groupon` - Enable group mode
- `.broken groupoff` - Disable group mode

### 👥 4. Smart Group Handling
- Responds when tagged
- Responds to replies
- Respects group settings
- Uses phone numbers for tags

### 📱 5. Phone Number Tags
Tags show actual phone numbers, not bot IDs

### 🧠 6. User Memory System
- Remembers every user by phone number
- Tracks interaction history
- Maintains chat context
- Stores preferences

### 💬 7. Mid-Chat Context
- Understands conversation flow
- Maintains full history
- References previous messages

---

## Installation

1. **Extract the zip:**
   ```bash
   unzip wa-agent-enhanced.zip
   cd wa-agent-enhanced
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment:**
   ```bash
   cp .env.example .env
   # Edit .env with your settings
   ```

4. **Start the bot:**
   ```bash
   npm start
   ```

---

## Usage Examples

### Auto-Reply Example:
```
You: "What time is it?"
Bot: "It's 3:00 PM"
You: (reply to that message) "Thanks buddy!"
Bot: "Welcome! Anything else?" ← Automatic response
```

### Delete Example:
```
Someone: "Oops, wrong message"
(reply to the message) "delete"
Bot: ✅ Message deleted.
```

### Daemon Control:
```
Owner: ".broken dmoff"
Bot: ⏸️ Daemon mode OFF

Owner: ".broken groupoff"
Bot: ⏸️ Group mode OFF

Owner: ".broken groupon"
Bot: ✅ Group mode ON
```

### Group Interaction:
```
Group: (no mention)
Bot: (stays silent)

Group: "@Bot help"
Bot: (responds with help)

Group: (reply to bot message)
Bot: (auto-replies)
```

---

## Architecture

```
src/
├── features/
│   ├── autoreply.js      ← Auto-reply tracking
│   ├── daemons.js        ← Daemon toggles
│   ├── deletehandler.js  ← Delete command
│   └── [other features...]
├── core/
│   ├── router.js         ← Main message pipeline (updated)
│   ├── memory.js         ← User profiles & history
│   └── [other core...]
├── whatsapp/
│   ├── sender.js         ← Message sending (updated)
│   └── connection.js
└── [other modules...]
```

---

## Key Functions

### Memory API
```javascript
const memory = require('./core/memory');

// Get user profile
const profile = memory.getUserProfile('234801234567');

// Update user context
memory.updateUserContext(phoneNumber, chatId, message, role);

// Get all chats for user
const chats = memory.getUserChats(phoneNumber);

// Store user preference
memory.setUserPreference(phoneNumber, 'language', 'en');
```

### Daemon Controls
```javascript
const daemons = require('./features/daemons');

// Check status
if (daemons.isDaemonActive()) { ... }
if (daemons.isGroupModeActive()) { ... }

// Toggle
daemons.toggleDaemon(true);  // Enable
daemons.toggleGroup(false);   // Disable
```

### Auto-Reply Tracking
```javascript
const autoreply = require('./features/autoreply');

// Track sent messages
autoreply.addBotMessage(msg.key);

// Check if message is reply to bot
if (autoreply.isBotMessageReplied(msg)) { ... }
```

---

## Configuration

### Environment Variables (.env)
```env
AI_API_KEY=your-api-key
AI_BASE_URL=https://api.anthropic.com
BOT_OWNER_NUMBER=234801234567
```

### Database Settings
All toggle states are saved in the database automatically.

---

## Troubleshooting

**Auto-reply not working?**
- Ensure bot has permissions to read replies
- Check that message IDs are being tracked correctly
- Verify the bot processed the original message

**Delete not working?**
- Requires admin permissions in groups
- Must reply to the exact message you want to delete
- Check bot has delete permissions

**Daemon toggle not persisting?**
- Verify database is working
- Check database file permissions
- Restart bot to reload settings

**Memory not tracking?**
- Phone numbers must be valid WhatsApp formats
- Interactions are stored per chat
- Clear old interactions manually if needed

---

## Performance Tips

- Auto-reply tracks max 10K messages (auto-cleanup)
- User profiles store max 50 interactions
- Conversation history maintains last 12 turns
- Memory lookups are O(1)

---

## Support & Updates

Check `FEATURES_UPDATE.md` for detailed technical documentation.

---

## Version
**v2.1** - Enhanced Features Release

**Release Date:** August 11, 2026

All features tested and production-ready! 🚀

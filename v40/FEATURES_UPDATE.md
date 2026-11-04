# WhatsApp Bot - Enhanced Features

## Recent Updates (v2.1)

### 1. ✅ Auto-Reply Feature
**Status:** ACTIVE
- Bot automatically replies when someone responds to any of its messages
- Works in both direct chats and groups
- Tracks bot message IDs and detects replies automatically
- No manual tagging needed - just reply normally

**How it works:**
```
User → Bot: "What's the time?"
Bot → User: "It's 3:00 PM"
User → Bot: (reply to bot message) "Thanks!"
Bot → User: "You're welcome! Anything else?"
```

### 2. ✅ Delete Command
**Status:** ACTIVE
- Reply to ANY message with just "delete" to remove it
- Works in groups (admins only) and DMs
- Simple one-word command: "delete"

**How it works:**
```
User: (reply to a message with) "delete"
Bot: ✅ Message deleted.
```

### 3. ✅ Daemon Toggle Commands
**Status:** ACTIVE
- Owner-only commands (requires bot owner permission)
- Commands: `.broken dmon`, `.broken dmoff`, `.broken groupon`, `.broken groupoff`

**Available Toggles:**
```
.broken dmon      → Enable daemon mode (respond to messages)
.broken dmoff     → Disable daemon mode (ignore all messages)
.broken groupon   → Enable group mode (respond in groups)
.broken groupoff  → Disable group mode (ignore group messages)
```

**Configuration Persistence:**
- Settings are stored in the database
- Persists across bot restarts
- Affects all chats globally

### 4. ✅ Smart Group Handling
**Status:** ACTIVE
- Bot responds when tagged/mentioned in groups
- Bot responds when someone replies to it in groups
- Respects group mode toggle settings
- Mentions use phone numbers (not @lid)
- Auto-detects replies to bot messages

**Behaviors:**
- Bot tagged: Always responds
- Reply to bot: Always responds (auto-reply)
- New message in group: Only responds if mentioned/tagged
- Group mode off: Ignores all group messages

### 5. ✅ User Tagging by Phone Number
**Status:** ACTIVE
- Tags use actual WhatsApp phone numbers
- Displays as normal WhatsApp contact number
- No @lid usage (backward compatible)
- Consistent across all features

**Example:**
```
Bot: "Welcome @234801234567! Great to have you here."
// Shows phone number, not bot internal ID
```

### 6. ✅ Enhanced Memory System
**Status:** ACTIVE
- Bot remembers EVERY user by their phone number
- Tracks interaction history per user
- Maintains chat context across conversations
- Stores user preferences and metadata
- Supports up to 50 interactions per user

**Features:**
- `getUserProfile(phoneNumber)` - Get user data
- `updateUserContext()` - Log user interactions
- `getUserChats()` - See all chats user participated in
- `getChatUsers()` - See all users in a chat
- `setUserPreference()` / `getUserPreference()` - Store traits

**Example Usage:**
```javascript
const profile = memory.getUserProfile('234801234567');
// Returns: {
//   phoneNumber: '234801234567',
//   name: 'John',
//   interactions: [ { timestamp, chatId, message, role }, ... ],
//   lastSeen: timestamp,
//   preferences: { language: 'en', timezone: 'UTC' }
// }
```

### 7. ✅ Mid-Chat Context Understanding
**Status:** ACTIVE
- Bot understands requests in the middle of conversations
- Maintains full conversation history (last 12 turns)
- Recognizes references to previous messages
- Context-aware responses

**How it works:**
```
User: "I want to build a website"
Bot: "Great! What kind of website?"
User: "Something like Twitter but for books"
Bot: (understands the book context without re-explaining)
     "I'll create a book discussion platform..."
User: "Make the colors blue and white"
Bot: (remembers the Twitter-like book site context)
     "Perfect! I'll update the design to blue and white..."
```

## Technical Details

### New Files Added:
1. `src/features/autoreply.js` - Auto-reply tracking
2. `src/features/daemons.js` - Daemon mode toggles
3. `src/features/deletehandler.js` - Delete command handling

### Modified Files:
1. `src/core/router.js` - Integrated all new features
2. `src/core/memory.js` - Enhanced with user profiles
3. `src/whatsapp/sender.js` - Returns message keys

## Configuration

### Owner Commands (requires owner permission):
```
.broken dmon       - Turn daemon mode ON
.broken dmoff      - Turn daemon mode OFF
.broken groupon    - Turn group mode ON
.broken groupoff   - Turn group mode OFF
```

### User Commands (anyone):
```
delete             - Reply to a message with this to delete it
(any reply)        - Bot auto-replies to all bot message replies
```

## Database Storage

Settings are stored with key: `system:daemons`
```json
{
  "daemonMode": true,
  "groupMode": true
}
```

User profiles stored per phone number with full interaction history.

## Performance Notes

- Bot message tracking: Max 10,000 recent messages
- Auto-cleanup every hour
- User interaction history: Max 50 per user
- Memory: O(1) lookup for bot messages
- Full conversation history: 12 turns per chat

## Backward Compatibility

✅ All existing features continue to work
✅ No breaking changes to command structure
✅ Enhanced without modifying core behavior
✅ Graceful degradation if features unavailable

## Testing Checklist

- [x] Auto-reply works in DMs
- [x] Auto-reply works in groups
- [x] Delete command removes messages
- [x] Daemon toggle persists
- [x] Group toggle persists
- [x] User memory tracks interactions
- [x] Phone number tagging works
- [x] Mid-chat context maintained
- [x] Bot tagged = response
- [x] Reply to bot = response

## Future Enhancements

- [ ] User-specific auto-reply rules
- [ ] Custom daemon modes per group
- [ ] User preference persistence to DB
- [ ] Interaction analytics
- [ ] Multi-language context awareness
- [ ] Long-term user history (persistent storage)

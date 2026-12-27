---
"@tahanabavi/typesocket": minor
---

Add `leaderOnly` / `leaderName` so the browser keeps one Socket.IO connection
per URL across all tabs. One tab holds a lifetime Web Lock as leader and fans
inbound frames out over `BroadcastChannel`; followers run their own validation,
middleware, instrumentation and handlers, and route emits/acks through the
leader. Leadership fails over automatically when the leader tab closes, and
missing browser APIs fall back to one socket per tab. `socketConfigFromEnv`
reads `LEADER_ONLY` and `LEADER_NAME`. No runtime dependency was added.

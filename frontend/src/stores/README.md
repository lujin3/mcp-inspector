# Frontend state boundary

`useConnectionSession.ts` is intentionally a Vue composable, not a Pinia store. It owns the in-memory active MCP connection context, catalog, call state and connection-history metadata. `App.vue` only binds the composable's refs/actions to existing view components. The typed API receives the URL and headers explicitly per request and does not retain mutable cross-request connection state. Persistent history stores only URL, header names/count and timestamp, never header values.

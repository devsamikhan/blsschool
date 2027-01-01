# BLS ERP — Performance Audit

**Date:** 2026-12-31

## 1. Realtime & React Re-Render Improvements

| Issue Found | Impact | Fix Applied |
| --- | --- | --- |
| `useEventListener` depended on `[eventName, callback]` | Inline arrow callbacks caused `addEventListener` / `removeEventListener` churn on every render in `AdminDashboard`, `PrincipalDashboard`, `PrincipalReports`, `TeacherDashboard`. | Switched to `callbackRef` pattern — `[eventName]` only (verified by unit test). |
| Duplicate `BroadcastChannel` / `reactiveStore.subscribe` in homework detail pages | Double fetches on every submission/homework mutation. | Removed duplicate `reactiveStore.subscribe` in `StudentHomeworkDetail.tsx` and `TeacherHomeworkDetail.tsx`. |
| Unscoped `reactiveStore.subscribe` listeners | Any unrelated collection write woke subscribers. | Added `reactiveStore.subscribeResource(rawResource, cb)` with O(1) resource bucket lookup (verified by unit test). |
| Multiple duplicate Supabase Realtime channels | Redundant WS subscriptions across ERP and SuperAdmin views. | `channelRegistry` shares 1 channel per key (`erp:<tenant>`, `saas:global`) with per-subscriber debounce (`200ms`/`250ms`). |
| Full loading skeleton flashes during ERP updates | Poor UX when a single fee/expense changes. | Exposed `silentRefresh` in `useAccountingErp` and wired `AccountantErpHub` + `AccountantDashboard` to refresh silently. |
| Unbounded P2P polling timer & BroadcastChannel | Background timer/channel leaks when stopping P2P engine. | Added `tauriP2PEngine.stop()` teardown method. |
| Double `EVENTS.AGENT_EVENT` dispatch in `supabaseSync.ts` | Duplicate event fanout on every status transition. | Removed redundant dispatch. |
| Unjittered reconnect loops | Simultaneous reconnect spikes across campus devices. | Added `0–500ms` random jitter on `2s/5s/15s/30s` exponential backoff. |

## 2. Remaining Performance Opportunities

1. **Bundle Chunking:** Check Vite production build warnings for large chunks (`recharts`, `xlsx`, PDF generators) and evaluate route-level code splitting in a future release.
2. **Legacy `storage` Listeners:** Narrow remaining broad `window.addEventListener('storage', ...)` listeners in `StudentCardsPage`, `TeacherCardsPage`, and `TeacherAttendancePage`.
3. **Per-Table `postgres_changes` Payload Sizing:** High-volume future campuses (5,000+ students) should consider lightweight Broadcast notifications for dashboards instead of broadcasting full `REPLICA IDENTITY FULL` row payloads.

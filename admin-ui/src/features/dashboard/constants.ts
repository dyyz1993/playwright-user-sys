export const RECENT_SESSION_LIMIT = 10;
export const USER_OPTIONS_LIMIT = 20;
export const USAGE_CRITICAL_THRESHOLD = 90;
export const RECHARGE_PRESETS = [100, 500, 1000] as const;
export const RECHARGE_MIN = 1;
export const RECHARGE_MAX = 1_000_000;
export const POLL_INTERVAL_MS = 15_000;
export const IDLE_POLL_INTERVAL_MS = 60_000;

export const RECONNECTABLE_SESSION_STATUSES = new Set(['created', 'connected', 'disconnected']);

export const T1 = 500;
export const T2 = 4000;
// Not exported, since only `TIMER_K` below is derived from it.
const T4 = 5000;

export const TIMER_B = 64 * T1;
export const TIMER_D = 0 * T1;
export const TIMER_F = 64 * T1;
export const TIMER_H = 64 * T1;
export const TIMER_I = 0 * T1;
export const TIMER_J = 0 * T1;
export const TIMER_K = 0 * T4;
export const TIMER_L = 64 * T1;
export const TIMER_M = 64 * T1;

// See RFC 3261 Section 13.3.1.1.
export const PROVISIONAL_RESPONSE_INTERVAL_MS = 60000;

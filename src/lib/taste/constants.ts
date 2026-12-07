/** Every tunable weight of the time-aware taste model lives here. */

/** Listening evidence halves in weight every 30 days. */
export const HALF_LIFE_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** score = global x 0.5 + current slot x 0.4 + exploration x 0.1 */
export const BLEND = { global: 0.5, slot: 0.4, explore: 0.1 } as const;

/** Neighbouring slots count this much while the current slot is thin. */
export const NEIGHBOUR_WEIGHT = 0.3;
/** A slot with fewer plays than this borrows from its neighbours. */
export const MIN_SLOT_PLAYS = 10;

/** Per-play evidence: completion (0..1) plus bonuses, minus a skip penalty. */
export const EVENT_WEIGHTS = { like: 1.0, replay: 0.75, skip: 1.5 } as const;

/** Part-of-day starts (hour, local). Night wraps midnight: 22:00 -> 05:00. */
export const PART_STARTS = { morning: 5, afternoon: 11, evening: 17, night: 22 } as const;

/** Diversity: at most this many tracks per artist in the top-N of a ranking. */
export const MAX_PER_ARTIST = 2;
export const DIVERSITY_WINDOW = 10;

export const GLOBAL_UNLOCK_AT_ISO = "2026-12-31T18:30:00.000Z" as const;
export const GLOBAL_UNLOCK_AT = new Date(GLOBAL_UNLOCK_AT_ISO);

export const R_PLAY = 15.0;
export const MAX_RADIUS_BOUND = 15.5;
export const MAX_RADIUS_SQUARED = 240.25;

export const ROTATION_Y_MIN = -3.141593;
export const ROTATION_Y_MAX = 3.141593;

export const GIFT_COLORS = [
  "crimson",
  "pine",
  "midnight",
  "ivory",
  "plum",
  "slate",
] as const;

export type GiftColor = (typeof GIFT_COLORS)[number];

export const TITLE_MAX_GRAPHEMES = 80;
export const TITLE_MAX_CHARS = 240;

export const SENDER_NAME_MAX_GRAPHEMES = 60;
export const SENDER_NAME_MAX_CHARS = 240;

export const WISH_TEXT_MAX_GRAPHEMES = 2000;
export const WISH_TEXT_MAX_CHARS = 8000;

export const MIN_IDEMPOTENCY_KEY_LEN = 16;
export const MAX_IDEMPOTENCY_KEY_LEN = 128;

export const MAX_GIFTS_LIMIT = 500;
export const DEFAULT_MAX_GIFTS = 250;

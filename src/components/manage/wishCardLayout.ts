export const CARD_LOGICAL_WIDTH = 1080;
export const CARD_MIN_LOGICAL_HEIGHT = 1350;
export const CARD_X = 88;
export const CARD_Y = 230;
export const CARD_BOTTOM_MARGIN = 230;
export const CARD_W = CARD_LOGICAL_WIDTH - CARD_X * 2; // 904
export const CARD_INNER_PAD_X = 76;
export const CARD_INNER_X = CARD_X + CARD_INNER_PAD_X; // 164
export const CARD_INNER_W = CARD_W - CARD_INNER_PAD_X * 2; // 752
export const WISH_BOX_PAD_X = 18;
export const WISH_BOX_X = CARD_INNER_X - WISH_BOX_PAD_X; // 146
export const WISH_BOX_W = CARD_INNER_W + WISH_BOX_PAD_X * 2; // 788
export const WISH_TEXT_INSET_X = 12;
export const WISH_TEXT_X = CARD_INNER_X + WISH_TEXT_INSET_X; // 176
export const WISH_TEXT_MAX_WIDTH = CARD_INNER_W - 24; // 728

export const WORDMARK_BASELINE_Y = 140;
export const EYEBROW_BASELINE_OFFSET = 96;
export const SENDER_BASELINE_OFFSET = 178;
export const SENDER_BASE_LINE_HEIGHT = 74;
export const SENDER_FONT = '400 66px "Bodoni Moda", Georgia, serif';
export const EYEBROW_FONT = '500 20px "DM Sans", system-ui, sans-serif';
export const WORDMARK_FONT = '400 30px "Bodoni Moda", Georgia, serif';
export const WISH_FONT = '400 34px "DM Sans", system-ui, sans-serif';
export const FOOTER_FONT = '400 24px "DM Sans", system-ui, sans-serif';

export const WISH_BASE_LINE_HEIGHT = 52;
export const WISH_BLANK_LINE_RATIO = 0.65;
export const MSG_MIN_TOP_OFFSET = 236;
export const MSG_AFTER_SENDER_GAP = 12;
export const MSG_BASE_TOP_PAD = 68;
export const MSG_TOP_EXTRA_PAD = 42;
export const MSG_BASE_BOTTOM_PAD = 46;
export const MSG_BOTTOM_EXTRA_PAD = 38;
export const FOOTER_AREA_HEIGHT = 122;
export const FOOTER_BASELINE_FROM_CARD_BOTTOM = 54;

export const BASE_SNOW_COUNT = 120;
export const MAX_SNOW_COUNT = 480;

export const BASE_RENDER_SCALE = 2;
export const MIN_FALLBACK_RENDER_SCALE = 0.5;
export const DESKTOP_MAX_CANVAS_DIM = 16000;
export const DESKTOP_MAX_CANVAS_AREA = 36_000_000;
export const IOS_MAX_CANVAS_DIM = 12000;
export const IOS_MAX_CANVAS_AREA = 16_000_000;

export const LONG_CARD_WARNING_HEIGHT_PX = 5400;
export const LONG_CARD_WARNING_LOGICAL_HEIGHT = 2700;
export const LONG_CARD_WARNING_BYTES = 3.5 * 1024 * 1024; // 3.5 MiB

export const LONG_WISH_WARNING_TITLE = "A little heads-up";
export const LONG_WISH_WARNING_BODY =
  "This is a very long wish. The complete message is included in a tall card — social apps may compress large images. For the best image quality on WhatsApp, turn on HD or send it as a document to preserve original quality.";

export interface TextMetricsLike {
  width: number;
  actualBoundingBoxAscent?: number;
  actualBoundingBoxDescent?: number;
}

export interface TextMeasureContext {
  font: string;
  measureText(text: string): TextMetricsLike;
}

export interface WrappedLine {
  text: string;
  isBlank: boolean;
}

export interface WishCardLayout {
  logicalWidth: number;
  logicalHeight: number;
  cardX: number;
  cardY: number;
  cardW: number;
  cardH: number;
  innerX: number;
  innerW: number;
  senderLines: string[];
  senderStartY: number;
  senderLineHeight: number;
  msgBoxX: number;
  msgBoxY: number;
  msgBoxW: number;
  msgBoxH: number;
  wishLines: Array<{
    text: string;
    baselineY: number;
    isBlank: boolean;
  }>;
  wishLineHeight: number;
  footerBaselineY: number;
  snowCount: number;
}

export interface RenderScaleOptions {
  isIosWebKit?: boolean;
  preferredScale?: number;
}

export interface LongWishCheckInput {
  heightPx: number;
  logicalHeight: number;
  byteSize: number;
}

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export function splitGraphemes(text: string): string[] {
  if (!text) {
    return [];
  }
  if (!graphemeSegmenter) {
    return Array.from(text);
  }
  const units: string[] = [];
  for (const part of graphemeSegmenter.segment(text)) {
    units.push(part.segment);
  }
  return units;
}

/**
 * Wraps text strictly by measured width without imposing any line cap,
 * ellipsis, or truncation. Unbroken long tokens are split only on grapheme
 * cluster boundaries so emojis and Indic scripts (e.g. Telugu) remain intact.
 */
export function wrapTextByGraphemes(
  ctx: TextMeasureContext,
  text: string,
  maxWidth: number,
): WrappedLine[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const paragraphs = normalized.split("\n");
  const lines: WrappedLine[] = [];

  for (const para of paragraphs) {
    const trimmedCheck = para.trim();
    if (trimmedCheck.length === 0) {
      lines.push({ text: "", isBlank: true });
      continue;
    }

    const words = para.split(/[ \t\f\v]+/).filter(Boolean);
    let current = "";

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push({ text: current, isBlank: false });
        current = "";
      }

      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
        continue;
      }

      // Break oversized unbroken word safely across grapheme clusters.
      const graphemes = splitGraphemes(word);
      let chunk = "";
      for (const grapheme of graphemes) {
        const nextChunk = chunk + grapheme;
        if (chunk.length > 0 && ctx.measureText(nextChunk).width > maxWidth) {
          lines.push({ text: chunk, isBlank: false });
          chunk = grapheme;
        } else {
          chunk = nextChunk;
        }
      }
      current = chunk;
    }

    if (current) {
      lines.push({ text: current, isBlank: false });
    }
  }

  return lines;
}

function measureMaxGlyphMetrics(
  ctx: TextMeasureContext,
  sampleTexts: string[],
  fallbackAscent: number,
  fallbackDescent: number,
): { ascent: number; descent: number } {
  let maxAscent = fallbackAscent;
  let maxDescent = fallbackDescent;

  for (const sample of sampleTexts) {
    if (!sample) continue;
    const metrics = ctx.measureText(sample);
    if (
      typeof metrics.actualBoundingBoxAscent === "number" &&
      Number.isFinite(metrics.actualBoundingBoxAscent) &&
      metrics.actualBoundingBoxAscent > maxAscent
    ) {
      maxAscent = metrics.actualBoundingBoxAscent;
    }
    if (
      typeof metrics.actualBoundingBoxDescent === "number" &&
      Number.isFinite(metrics.actualBoundingBoxDescent) &&
      metrics.actualBoundingBoxDescent > maxDescent
    ) {
      maxDescent = metrics.actualBoundingBoxDescent;
    }
  }

  return { ascent: maxAscent, descent: maxDescent };
}

export function computeWishCardLayout(
  ctx: TextMeasureContext,
  senderName: string,
  wishText: string,
): WishCardLayout {
  const senderHeading = `From ${senderName}`;
  ctx.font = SENDER_FONT;
  const senderWrapped = wrapTextByGraphemes(ctx, senderHeading, CARD_INNER_W);
  const senderLines = senderWrapped
    .filter((line) => !line.isBlank)
    .map((line) => line.text);
  const effectiveSenderLines =
    senderLines.length > 0 ? senderLines : [senderHeading];

  const senderMetrics = measureMaxGlyphMetrics(
    ctx,
    ["Mg", ...effectiveSenderLines],
    52,
    16,
  );
  const senderLineHeight = Math.max(
    SENDER_BASE_LINE_HEIGHT,
    Math.ceil((senderMetrics.ascent + senderMetrics.descent) * 1.15),
  );
  const senderStartY = CARD_Y + SENDER_BASELINE_OFFSET;
  const senderCursorAfter =
    senderStartY + effectiveSenderLines.length * senderLineHeight;
  const msgBoxY = Math.max(
    CARD_Y + MSG_MIN_TOP_OFFSET,
    senderCursorAfter + MSG_AFTER_SENDER_GAP,
  );

  ctx.font = WISH_FONT;
  const rawWishLines = wrapTextByGraphemes(
    ctx,
    wishText,
    WISH_TEXT_MAX_WIDTH,
  );
  const firstNonBlank = rawWishLines.find((l) => !l.isBlank)?.text ?? "Mg";
  const lastNonBlank =
    [...rawWishLines].reverse().find((l) => !l.isBlank)?.text ?? "Mg";
  const sampleTexts = [
    "Mg",
    firstNonBlank,
    lastNonBlank,
    ...rawWishLines.filter((l) => !l.isBlank).map((l) => l.text),
  ];
  const wishMetrics = measureMaxGlyphMetrics(ctx, sampleTexts, 26, 9);
  const wishLineHeight = Math.max(
    WISH_BASE_LINE_HEIGHT,
    Math.ceil((wishMetrics.ascent + wishMetrics.descent) * 1.24),
  );
  const blankAdvance = Math.round(wishLineHeight * WISH_BLANK_LINE_RATIO);

  const firstMetrics = measureMaxGlyphMetrics(ctx, [firstNonBlank], 26, 9);
  const lastMetrics = measureMaxGlyphMetrics(ctx, [lastNonBlank], 26, 9);

  const msgTopPad = Math.max(
    MSG_BASE_TOP_PAD,
    Math.ceil(firstMetrics.ascent + MSG_TOP_EXTRA_PAD),
  );
  const msgBottomPad = Math.max(
    MSG_BASE_BOTTOM_PAD,
    Math.ceil(lastMetrics.descent + MSG_BOTTOM_EXTRA_PAD),
  );

  const positionedWishLines: WishCardLayout["wishLines"] = [];
  let cursorY = msgBoxY + msgTopPad;
  let lastTextBaselineY = cursorY;

  for (let i = 0; i < rawWishLines.length; i += 1) {
    const line = rawWishLines[i]!;
    if (line.isBlank) {
      positionedWishLines.push({
        text: "",
        baselineY: cursorY,
        isBlank: true,
      });
      if (i < rawWishLines.length - 1) {
        cursorY += blankAdvance;
      }
      continue;
    }

    positionedWishLines.push({
      text: line.text,
      baselineY: cursorY,
      isBlank: false,
    });
    lastTextBaselineY = cursorY;
    if (i < rawWishLines.length - 1) {
      cursorY += wishLineHeight;
    }
  }

  const requiredMsgH =
    rawWishLines.length > 0
      ? Math.max(lastTextBaselineY, cursorY) - msgBoxY + msgBottomPad
      : msgTopPad + msgBottomPad;

  const baseCardH = CARD_MIN_LOGICAL_HEIGHT - CARD_Y - CARD_BOTTOM_MARGIN; // 890
  const minMsgH = Math.max(
    180,
    baseCardH - (msgBoxY - CARD_Y) - FOOTER_AREA_HEIGHT,
  );
  const msgBoxH = Math.max(minMsgH, requiredMsgH);
  const cardH = msgBoxY - CARD_Y + msgBoxH + FOOTER_AREA_HEIGHT;
  const logicalHeight = CARD_Y + cardH + CARD_BOTTOM_MARGIN;
  const footerBaselineY = CARD_Y + cardH - FOOTER_BASELINE_FROM_CARD_BOTTOM;
  const snowCount = Math.min(
    MAX_SNOW_COUNT,
    Math.max(
      BASE_SNOW_COUNT,
      Math.round(BASE_SNOW_COUNT * (logicalHeight / CARD_MIN_LOGICAL_HEIGHT)),
    ),
  );

  return {
    logicalWidth: CARD_LOGICAL_WIDTH,
    logicalHeight,
    cardX: CARD_X,
    cardY: CARD_Y,
    cardW: CARD_W,
    cardH,
    innerX: CARD_INNER_X,
    innerW: CARD_INNER_W,
    senderLines: effectiveSenderLines,
    senderStartY,
    senderLineHeight,
    msgBoxX: WISH_BOX_X,
    msgBoxY,
    msgBoxW: WISH_BOX_W,
    msgBoxH,
    wishLines: positionedWishLines,
    wishLineHeight,
    footerBaselineY,
    snowCount,
  };
}

export function isLikelyIosWebKit(userAgent = "", maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return true;
  }
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
}

export function chooseRenderScale(
  logicalWidth: number,
  logicalHeight: number,
  options?: RenderScaleOptions,
): number {
  const preferred = options?.preferredScale ?? BASE_RENDER_SCALE;
  const isIos = options?.isIosWebKit ?? false;
  const maxDim = isIos ? IOS_MAX_CANVAS_DIM : DESKTOP_MAX_CANVAS_DIM;
  const maxArea = isIos ? IOS_MAX_CANVAS_AREA : DESKTOP_MAX_CANVAS_AREA;

  if (logicalWidth <= 0 || logicalHeight <= 0) {
    return preferred;
  }

  const dimScale = Math.min(maxDim / logicalWidth, maxDim / logicalHeight);
  const areaScale = Math.sqrt(maxArea / (logicalWidth * logicalHeight));
  const bounded = Math.min(preferred, dimScale, areaScale);

  // Round down to 2 decimal places so pixel bounds stay strictly within caps.
  const rounded = Math.floor(bounded * 100) / 100;
  return Math.max(MIN_FALLBACK_RENDER_SCALE, rounded);
}

export function shouldShowLongWishWarning(input: LongWishCheckInput): boolean {
  return (
    input.heightPx >= LONG_CARD_WARNING_HEIGHT_PX ||
    input.logicalHeight >= LONG_CARD_WARNING_LOGICAL_HEIGHT ||
    input.byteSize >= LONG_CARD_WARNING_BYTES
  );
}

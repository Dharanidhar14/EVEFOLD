import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BASE_RENDER_SCALE,
  CARD_BOTTOM_MARGIN,
  CARD_LOGICAL_WIDTH,
  CARD_MIN_LOGICAL_HEIGHT,
  DESKTOP_MAX_CANVAS_AREA,
  DESKTOP_MAX_CANVAS_DIM,
  FOOTER_BASELINE_FROM_CARD_BOTTOM,
  IOS_MAX_CANVAS_AREA,
  LONG_CARD_WARNING_BYTES,
  LONG_CARD_WARNING_HEIGHT_PX,
  LONG_CARD_WARNING_LOGICAL_HEIGHT,
  LONG_WISH_WARNING_BODY,
  LONG_WISH_WARNING_TITLE,
  WISH_TEXT_MAX_WIDTH,
  chooseRenderScale,
  computeWishCardLayout,
  isLikelyIosWebKit,
  shouldShowLongWishWarning,
  splitGraphemes,
  wrapTextByGraphemes,
  type TextMeasureContext,
} from "@/components/manage/wishCardLayout";

function createFakeMeasureContext(): TextMeasureContext {
  let activeFont = '400 34px "DM Sans", system-ui, sans-serif';
  return {
    get font() {
      return activeFont;
    },
    set font(value: string) {
      activeFont = value;
    },
    measureText(text: string) {
      const isSender = activeFont.includes("66px");
      const baseGlyphWidth = isSender ? 33 : 17.5;
      const units = splitGraphemes(text);
      let width = 0;
      let hasIndicOrEmoji = false;
      for (const unit of units) {
        const cp = unit.codePointAt(0) ?? 0;
        if (cp >= 0x0c00 && cp <= 0x0c7f) {
          width += baseGlyphWidth * 1.18;
          hasIndicOrEmoji = true;
        } else if (cp > 0xffff) {
          width += baseGlyphWidth * 1.45;
          hasIndicOrEmoji = true;
        } else if (unit === " ") {
          width += baseGlyphWidth * 0.45;
        } else {
          width += baseGlyphWidth;
        }
      }
      const ascent = isSender ? 52 : hasIndicOrEmoji ? 34 : 26;
      const descent = isSender ? 16 : hasIndicOrEmoji ? 14 : 9;
      return {
        width,
        actualBoundingBoxAscent: ascent,
        actualBoundingBoxDescent: descent,
      };
    },
  };
}

describe("Wish card dynamic layout and wrapping", () => {
  it("preserves the classic 1080x1350 logical card for short wishes", () => {
    const ctx = createFakeMeasureContext();
    const layout = computeWishCardLayout(
      ctx,
      "Aarav",
      "Happy New Year 2027! Wishing you peace and joy.",
    );

    expect(layout.logicalWidth).toBe(CARD_LOGICAL_WIDTH);
    expect(layout.logicalHeight).toBe(CARD_MIN_LOGICAL_HEIGHT);
    expect(layout.cardY + layout.cardH + CARD_BOTTOM_MARGIN).toBe(
      layout.logicalHeight,
    );
    expect(layout.footerBaselineY).toBeGreaterThan(
      layout.msgBoxY + layout.msgBoxH,
    );
    expect(layout.footerBaselineY).toBe(
      layout.cardY + layout.cardH - FOOTER_BASELINE_FROM_CARD_BOTTOM,
    );
    expect(layout.snowCount).toBe(120);
  });

  it("grows vertically with zero truncation for long and exceptionally long wishes", () => {
    const ctx = createFakeMeasureContext();
    const mediumWish = Array.from(
      { length: 8 },
      (_, i) => `Warm wish line ${i + 1} full of gratitude and bright hopes for 2027.`,
    ).join(" ");
    const longWish = Array.from(
      { length: 30 },
      (_, i) =>
        `Paragraph ${i + 1}: May 2027 bring calm mornings, brave choices, steady friendships, and laughter that lingers long after midnight.`,
    ).join("\n\n");

    const mediumLayout = computeWishCardLayout(ctx, "Meera", mediumWish);
    const longLayout = computeWishCardLayout(ctx, "Meera", longWish);

    expect(mediumLayout.logicalHeight).toBeGreaterThan(CARD_MIN_LOGICAL_HEIGHT);
    expect(longLayout.logicalHeight).toBeGreaterThan(mediumLayout.logicalHeight);
    expect(longLayout.snowCount).toBeGreaterThan(mediumLayout.snowCount);

    // Every single paragraph marker must survive with zero ellipsis truncation.
    const joined = longLayout.wishLines.map((l) => l.text).join(" ");
    expect(joined).toContain("Paragraph 1:");
    expect(joined).toContain("Paragraph 30:");
    expect(joined).not.toContain("…");

    // Timestamp always sits below the entire wish message box and inside card bounds.
    const lastLine = longLayout.wishLines[longLayout.wishLines.length - 1]!;
    expect(lastLine.baselineY).toBeLessThan(
      longLayout.msgBoxY + longLayout.msgBoxH - 30,
    );
    expect(longLayout.footerBaselineY).toBeGreaterThan(
      longLayout.msgBoxY + longLayout.msgBoxH,
    );
    expect(longLayout.footerBaselineY).toBeLessThan(
      longLayout.cardY + longLayout.cardH,
    );
  });

  it("handles multi-paragraph blank lines and strictly increases baselines", () => {
    const ctx = createFakeMeasureContext();
    const wish = "First paragraph.\n\nSecond paragraph.\n\n\nThird paragraph.";
    const layout = computeWishCardLayout(ctx, "Kiran", wish);

    const blankLines = layout.wishLines.filter((l) => l.isBlank);
    expect(blankLines.length).toBe(3);

    const textLines = layout.wishLines.filter((l) => !l.isBlank);
    expect(textLines.map((l) => l.text)).toEqual([
      "First paragraph.",
      "Second paragraph.",
      "Third paragraph.",
    ]);
    for (let i = 1; i < textLines.length; i += 1) {
      expect(textLines[i]!.baselineY).toBeGreaterThan(
        textLines[i - 1]!.baselineY,
      );
    }
  });

  it("wraps long unbroken words, emojis, and Telugu-English mixed text on grapheme boundaries", () => {
    const ctx = createFakeMeasureContext();
    const familyEmoji = "👨\u200d👩\u200d👧\u200d👦";
    const unbroken = `${familyEmoji.repeat(20)}శుభాకాంక్షలు${"A".repeat(80)}`;
    const wrapped = wrapTextByGraphemes(ctx, unbroken, WISH_TEXT_MAX_WIDTH);

    expect(wrapped.length).toBeGreaterThan(1);
    const recombined = wrapped.map((l) => l.text).join("");
    expect(recombined).toBe(unbroken);

    // Ensure no split UTF-16 lone surrogates exist on any wrapped line.
    for (const line of wrapped) {
      expect(line.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(line.text).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }

    const mixedLayout = computeWishCardLayout(
      ctx,
      "ధరణి 🎉",
      `నమస్కారం! Wishing you an unforgettable 2027 🎉✨ ప్రేమతో, మీ స్నేహితుడు ${familyEmoji}`,
    );
    expect(mixedLayout.wishLineHeight).toBeGreaterThanOrEqual(52);
    expect(mixedLayout.wishLines.map((l) => l.text).join(" ")).toContain(
      "నమస్కారం!",
    );
    expect(mixedLayout.wishLines.map((l) => l.text).join(" ")).toContain(
      "ప్రేమతో,",
    );
  });

  it("wraps very long sender names cleanly without truncating or overlapping the wish box", () => {
    const ctx = createFakeMeasureContext();
    const longSender =
      "Ananya Krishnan Venkata Subramanian Celebrating Together";
    const layout = computeWishCardLayout(
      ctx,
      longSender,
      "Happy New Year!",
    );

    expect(layout.senderLines.length).toBeGreaterThan(1);
    expect(layout.senderLines.join(" ")).toBe(`From ${longSender}`);
    const lastSenderBaseline =
      layout.senderStartY +
      (layout.senderLines.length - 1) * layout.senderLineHeight;
    expect(layout.msgBoxY).toBeGreaterThan(lastSenderBaseline);
  });
});

describe("High-resolution render scale and quality warning thresholds", () => {
  it("uses 2x high-DPI scale for ordinary and moderately long cards", () => {
    expect(chooseRenderScale(1080, 1350)).toBe(BASE_RENDER_SCALE);
    expect(chooseRenderScale(1080, 2600)).toBe(BASE_RENDER_SCALE);
    expect(chooseRenderScale(1080, 5000, { isIosWebKit: false })).toBe(2);
  });

  it("bounds render scale safely to avoid blank canvases on extreme heights and iOS Safari", () => {
    const extremeDesktopScale = chooseRenderScale(1080, 12000, {
      isIosWebKit: false,
    });
    expect(extremeDesktopScale).toBeLessThan(BASE_RENDER_SCALE);
    expect(Math.round(1080 * extremeDesktopScale)).toBeLessThanOrEqual(
      DESKTOP_MAX_CANVAS_DIM,
    );
    expect(Math.round(12000 * extremeDesktopScale)).toBeLessThanOrEqual(
      DESKTOP_MAX_CANVAS_DIM,
    );
    expect(
      Math.round(1080 * extremeDesktopScale) *
        Math.round(12000 * extremeDesktopScale),
    ).toBeLessThanOrEqual(DESKTOP_MAX_CANVAS_AREA);

    const tallIosScale = chooseRenderScale(1080, 5500, {
      isIosWebKit: true,
    });
    expect(tallIosScale).toBeLessThan(BASE_RENDER_SCALE);
    expect(
      Math.round(1080 * tallIosScale) * Math.round(5500 * tallIosScale),
    ).toBeLessThanOrEqual(IOS_MAX_CANVAS_AREA);

    expect(
      isLikelyIosWebKit(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        5,
      ),
    ).toBe(true);
    expect(
      isLikelyIosWebKit(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        5,
      ),
    ).toBe(true);
    expect(
      isLikelyIosWebKit("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 0),
    ).toBe(false);
  });

  it("shows the calm heads-up warning only for unusually large rendered images", () => {
    expect(
      shouldShowLongWishWarning({
        heightPx: 2700,
        logicalHeight: 1350,
        byteSize: 800_000,
      }),
    ).toBe(false);
    expect(
      shouldShowLongWishWarning({
        heightPx: 4800,
        logicalHeight: 2400,
        byteSize: 2_000_000,
      }),
    ).toBe(false);
    expect(
      shouldShowLongWishWarning({
        heightPx: LONG_CARD_WARNING_HEIGHT_PX,
        logicalHeight: 2700,
        byteSize: 1_500_000,
      }),
    ).toBe(true);
    expect(
      shouldShowLongWishWarning({
        heightPx: 4200,
        logicalHeight: LONG_CARD_WARNING_LOGICAL_HEIGHT,
        byteSize: 1_500_000,
      }),
    ).toBe(true);
    expect(
      shouldShowLongWishWarning({
        heightPx: 3000,
        logicalHeight: 1500,
        byteSize: LONG_CARD_WARNING_BYTES,
      }),
    ).toBe(true);

    expect(LONG_WISH_WARNING_TITLE).toBe("A little heads-up");
    expect(LONG_WISH_WARNING_BODY).toMatch(/HD/);
    expect(LONG_WISH_WARNING_BODY).toMatch(/document/i);
    expect(LONG_WISH_WARNING_BODY).not.toMatch(/guarantee/i);
  });

  it("renders the informational warning as role=note (not alert) with Download original PNG", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/components/manage/WishRevealModal.tsx"),
      "utf8",
    );
    expect(src).toContain('className="manage-card-warning" role="note"');
    expect(src).toContain("Download original PNG");
    expect(src).toContain("LONG_WISH_WARNING_TITLE");
    expect(src).toContain("LONG_WISH_WARNING_BODY");
    expect(src).not.toContain('manage-card-warning" role="alert"');
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  SHARE_ATTRIBUTION_TEXT,
  WISH_CARD_FILENAME,
  WISH_CARD_MIME_TYPE,
  createWishCardFile,
  executeWishImageShare,
  getImageShareSupport,
} from "@/components/manage/wishShare";

function makeSamplePng() {
  const blob = new Blob([new Uint8Array([137, 80, 78, 71])], {
    type: WISH_CARD_MIME_TYPE,
  });
  const file = createWishCardFile(blob);
  return { blob, file };
}

describe("Wish image sharing helper", () => {
  it("creates PNG file with the expected filename and MIME type", () => {
    const { file } = makeSamplePng();
    expect(file.name).toBe("EVEFOLD-New-Year-Wish.png");
    expect(file.type).toBe("image/png");
  });

  it("uses short attribution text without any wish content", () => {
    expect(SHARE_ATTRIBUTION_TEXT).toBe("From EVEFOLD");
  });

  it("detects Web Share file+text, file-only, and unsupported environments", () => {
    const { file } = makeSamplePng();

    expect(getImageShareSupport(null, file)).toBe("unsupported");
    expect(getImageShareSupport({}, file)).toBe("unsupported");
    expect(getImageShareSupport({ share: vi.fn() }, file)).toBe("unsupported");
    expect(
      getImageShareSupport(
        { share: vi.fn(), canShare: () => false },
        file,
      ),
    ).toBe("unsupported");
    expect(
      getImageShareSupport(
        {
          share: vi.fn(),
          canShare: (data) => Boolean(data?.files && !data.text),
        },
        file,
      ),
    ).toBe("file_only");
    expect(
      getImageShareSupport(
        {
          share: vi.fn(),
          canShare: (data) => Boolean(data?.files && data?.text),
        },
        file,
      ),
    ).toBe("with_text");
    expect(
      getImageShareSupport(
        {
          share: vi.fn(),
          canShare: () => {
            throw new Error("Unsupported payload");
          },
        },
        file,
      ),
    ).toBe("unsupported");
  });

  it.each(["whatsapp", "instagram", "more"] as const)(
    "shares actual PNG file with From EVEFOLD attribution for %s when supported",
    async (target) => {
      const { blob, file } = makeSamplePng();
      const share = vi.fn().mockResolvedValue(undefined);
      const canShare = vi.fn().mockReturnValue(true);
      const downloadBlob = vi.fn();

      const outcome = await executeWishImageShare(target, file, blob, {
        navigator: { share, canShare },
        downloadBlob,
      });

      expect(share).toHaveBeenCalledTimes(1);
      expect(share).toHaveBeenCalledWith({
        files: [file],
        text: "From EVEFOLD",
      });
      const payload = share.mock.calls[0]?.[0] as ShareData;
      expect(payload.url).toBeUndefined();
      expect(payload.title).toBeUndefined();
      expect(downloadBlob).not.toHaveBeenCalled();
      expect(outcome.status).toBe("shared");
      if (outcome.status === "shared") {
        expect(outcome.message).toMatch(/share sheet opened/i);
      }
    },
  );

  it("shares image file alone when browser supports files without text", async () => {
    const { blob, file } = makeSamplePng();
    const share = vi.fn().mockResolvedValue(undefined);
    const canShare = vi.fn((data?: ShareData) =>
      Boolean(data?.files && data.files.length === 1 && data.text === undefined),
    );
    const downloadBlob = vi.fn();

    const outcome = await executeWishImageShare("more", file, blob, {
      navigator: { share, canShare },
      downloadBlob,
    });

    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith({ files: [file] });
    expect(downloadBlob).not.toHaveBeenCalled();
    expect(outcome.status).toBe("shared");
  });

  it("treats AbortError cancellation cleanly without downloading or faking success", async () => {
    const { blob, file } = makeSamplePng();
    const abortErr = Object.assign(new Error("User cancelled"), {
      name: "AbortError",
    });
    const share = vi.fn().mockRejectedValue(abortErr);
    const downloadBlob = vi.fn();

    const outcome = await executeWishImageShare("whatsapp", file, blob, {
      navigator: { share, canShare: () => true },
      downloadBlob,
    });

    expect(outcome).toEqual({ status: "cancelled" });
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it("falls back to PNG download with honest manual-share message when native share throws", async () => {
    const { blob, file } = makeSamplePng();
    const share = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error("Not allowed"), { name: "NotAllowedError" }),
      );
    const downloadBlob = vi.fn();

    const outcome = await executeWishImageShare("instagram", file, blob, {
      navigator: { share, canShare: () => true },
      downloadBlob,
    });

    expect(downloadBlob).toHaveBeenCalledTimes(1);
    expect(downloadBlob).toHaveBeenCalledWith(blob, WISH_CARD_FILENAME);
    expect(outcome.status).toBe("fallback_downloaded");
    if (outcome.status === "fallback_downloaded") {
      expect(outcome.message).toContain(WISH_CARD_FILENAME);
      expect(outcome.message).toContain("Instagram");
      expect(outcome.message).not.toMatch(/sent|shared successfully|attached/i);
    }
  });

  it("falls back to PNG download honestly when Web Share file sharing is unsupported", async () => {
    const { blob, file } = makeSamplePng();
    const downloadBlob = vi.fn();

    const wa = await executeWishImageShare("whatsapp", file, blob, {
      navigator: { share: vi.fn(), canShare: () => false },
      downloadBlob,
    });
    const ig = await executeWishImageShare("instagram", file, blob, {
      navigator: undefined,
      downloadBlob,
    });
    const more = await executeWishImageShare("more", file, blob, {
      navigator: { share: vi.fn() },
      downloadBlob,
    });

    expect(downloadBlob).toHaveBeenCalledTimes(3);
    expect(wa.status).toBe("fallback_downloaded");
    expect(ig.status).toBe("fallback_downloaded");
    expect(more.status).toBe("fallback_downloaded");
    if (wa.status === "fallback_downloaded") {
      expect(wa.message).toContain("cannot attach images to WhatsApp");
    }
    if (ig.status === "fallback_downloaded") {
      expect(ig.message).toContain("cannot attach images to Instagram");
    }
    if (more.status === "fallback_downloaded") {
      expect(more.message).toContain("does not support sharing image files");
    }
  });

  it("returns an error outcome without crashing if fallback download throws", async () => {
    const { blob, file } = makeSamplePng();
    const outcome = await executeWishImageShare("more", file, blob, {
      navigator: null,
      downloadBlob: () => {
        throw new Error("Blocked download");
      },
    });

    expect(outcome.status).toBe("error");
    if (outcome.status === "error") {
      expect(outcome.message).toMatch(/Download screenshot/i);
    }
  });
});

describe("WishRevealModal dropdown contract & safety invariants", () => {
  const modalPath = path.join(
    process.cwd(),
    "src/components/manage/WishRevealModal.tsx",
  );
  const src = fs.readFileSync(modalPath, "utf8");

  it("renders exactly four menu items in the required order", () => {
    const menuMatch = src.match(
      /className="manage-share-popover"[\s\S]*?<\/div>\s*\) : null\}/,
    );
    expect(menuMatch).not.toBeNull();
    const menuBlock = menuMatch?.[0] ?? "";

    const roleMenuItems = menuBlock.match(/role="menuitem"/g) ?? [];
    expect(roleMenuItems).toHaveLength(4);

    const idxWa = menuBlock.indexOf('"WhatsApp"');
    const idxIg = menuBlock.indexOf('"Instagram"');
    const idxDl = menuBlock.indexOf('"Download screenshot"');
    const idxMore = menuBlock.indexOf('"More apps"');

    expect(idxWa).toBeGreaterThan(-1);
    expect(idxIg).toBeGreaterThan(idxWa);
    expect(idxDl).toBeGreaterThan(idxIg);
    expect(idxMore).toBeGreaterThan(idxDl);
  });

  it("removes legacy text-share, X, Telegram, Copy wish text, and URL-based social handlers", () => {
    expect(src).not.toContain("Share screenshot card");
    expect(src).not.toContain("Copy wish text");
    expect(src).not.toContain("More apps…");
    expect(src).not.toContain("wa.me");
    expect(src).not.toContain("twitter.com");
    expect(src).not.toContain("t.me/share");
    expect(src).not.toContain("clipboard.writeText");
    expect(src).not.toContain("window.open");
    expect(src).not.toContain("openSocial");
    expect(src).not.toContain("handleCopyWish");
    expect(src).not.toContain("handleNativeShare");
  });

  it("preserves the existing screenshot card renderer with dynamic height and omits sensitive data", () => {
    expect(src).toContain("async function renderWishCardPng(");
    expect(src).toContain("computeWishCardLayout(");
    expect(src).toContain("chooseRenderScale(");
    expect(src).toContain("shouldShowLongWishWarning(");
    expect(src).toContain("waitForCardFonts(");
    expect(src).toContain("canvas.width = 0;");
    expect(src).toContain("canvas.height = 0;");
    expect(src).not.toContain("maxLines");
    expect(src).not.toContain("const height = 1350;");
    expect(src).toContain("gift.wishText");
    expect(src).not.toContain("ownerToken");
    expect(src).not.toContain("fetch(");
  });
});

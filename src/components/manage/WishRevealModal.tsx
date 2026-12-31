"use client";

import { useEffect, useRef, useState } from "react";
import type { GiftColor } from "@/lib/constants";
import {
  WISH_CARD_FILENAME,
  createWishCardFile,
  executeWishImageShare,
  type ImageShareTarget,
} from "./wishShare";

export interface RevealedGiftData {
  id: string;
  colorKey: GiftColor;
  senderName: string;
  wishText: string;
  openedAt: string;
  createdAt: string;
}

export interface WishRevealModalProps {
  gift: RevealedGiftData | null;
  onClose: () => void;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const selector = [
    "button:not([disabled])",
    "a[href]",
    "input:not([disabled])",
    "textarea:not([disabled])",
    "select:not([disabled])",
    '[tabindex]:not([tabindex="-1"])',
  ].join(",");
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

function formatSentTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  try {
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      if (lines.length < maxLines) lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          if (lines.length >= maxLines) break;
        }
        // Hard-break very long unbroken words
        let chunk = word;
        while (ctx.measureText(chunk).width > maxWidth && chunk.length > 1) {
          let split = chunk.length - 1;
          while (
            split > 1 &&
            ctx.measureText(chunk.slice(0, split)).width > maxWidth
          ) {
            split -= 1;
          }
          lines.push(chunk.slice(0, split));
          if (lines.length >= maxLines) break;
          chunk = chunk.slice(split);
        }
        current = chunk;
        if (lines.length >= maxLines) break;
      }
    }
    if (current && lines.length < maxLines) {
      lines.push(current);
    }
    if (lines.length >= maxLines) break;
  }

  if (lines.length === maxLines) {
    const last = lines[maxLines - 1] ?? "";
    const trimmed = last.length > 3 ? `${last.slice(0, -1).trimEnd()}…` : last;
    const rawCount = text.replace(/\r\n/g, "\n").trim().length;
    if (lines.join(" ").length < rawCount - 2) {
      lines[maxLines - 1] = trimmed;
    }
  }

  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

async function renderWishCardPng(
  gift: RevealedGiftData,
  sentLabel: string,
): Promise<Blob | null> {
  if (typeof document === "undefined") {
    return null;
  }
  if ("fonts" in document) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed with fallback fonts
    }
  }

  const width = 1080;
  const height = 1350;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  // Deep midnight-violet twilight background
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0, "#140928");
  bgGrad.addColorStop(0.5, "#0d061b");
  bgGrad.addColorStop(1, "#05020b");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Soft overhead purple spotlight bloom
  const glow = ctx.createRadialGradient(width / 2, -60, 40, width / 2, 160, 760);
  glow.addColorStop(0, "rgba(192, 132, 252, 0.48)");
  glow.addColorStop(0.42, "rgba(106, 0, 205, 0.24)");
  glow.addColorStop(1, "rgba(106, 0, 205, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Subtle deterministic falling snow specks
  let seed = 4217;
  const nextRand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 120; i += 1) {
    const sx = nextRand() * width;
    const sy = nextRand() * height;
    const sr = 1 + nextRand() * 2.6;
    const alpha = 0.14 + nextRand() * 0.42;
    ctx.fillStyle = `rgba(235, 224, 255, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Center frosted keepsake card
  const cardX = 88;
  const cardY = 230;
  const cardW = width - cardX * 2;
  const cardH = 890;

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  const cardGrad = ctx.createLinearGradient(0, cardY, 0, cardY + cardH);
  cardGrad.addColorStop(0, "rgba(24, 14, 44, 0.88)");
  cardGrad.addColorStop(1, "rgba(11, 7, 22, 0.94)");
  ctx.fillStyle = cardGrad;
  ctx.fill();
  ctx.strokeStyle = "rgba(216, 180, 254, 0.32)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Top-edge specular sheen
  const sheen = ctx.createLinearGradient(cardX + 40, cardY, cardX + cardW - 40, cardY);
  sheen.addColorStop(0, "rgba(233, 213, 255, 0)");
  sheen.addColorStop(0.5, "rgba(233, 213, 255, 0.55)");
  sheen.addColorStop(1, "rgba(233, 213, 255, 0)");
  ctx.strokeStyle = sheen;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cardX + 40, cardY + 1);
  ctx.lineTo(cardX + cardW - 40, cardY + 1);
  ctx.stroke();

  const innerX = cardX + 76;
  const innerW = cardW - 152;

  // EVEFOLD top wordmark
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(244, 241, 251, 0.92)";
  ctx.font = '400 30px "Bodoni Moda", Georgia, serif';
  const wordmark = "EVEFOLD";
  const tracked = wordmark.split("").join("  ");
  ctx.fillText(tracked, width / 2, 140);

  // Eyebrow (flush left, no gift color)
  ctx.textAlign = "left";
  ctx.fillStyle = "#C084FC";
  ctx.font = '500 20px "DM Sans", system-ui, sans-serif';
  ctx.fillText("N E W   Y E A R   W I S H", innerX, cardY + 96);

  // Sender title
  ctx.fillStyle = "#FFFFFF";
  ctx.font = '400 66px "Bodoni Moda", Georgia, serif';
  const senderLines = wrapCanvasText(ctx, `From ${gift.senderName}`, innerW, 2);
  let yCursor = cardY + 178;
  for (const line of senderLines) {
    ctx.fillText(line, innerX, yCursor);
    yCursor += 74;
  }

  // Message container
  const msgTop = Math.max(cardY + 236, yCursor + 12);
  const msgH = cardY + cardH - msgTop - 122;
  drawRoundedRect(ctx, innerX - 18, msgTop, innerW + 36, msgH, 20);
  ctx.fillStyle = "rgba(7, 4, 15, 0.62)";
  ctx.fill();
  ctx.strokeStyle = "rgba(216, 180, 254, 0.18)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Wish text
  ctx.fillStyle = "rgba(244, 241, 251, 0.95)";
  ctx.font = '400 34px "DM Sans", system-ui, sans-serif';
  const wishLines = wrapCanvasText(ctx, gift.wishText, innerW - 24, 10);
  let textY = msgTop + 68;
  for (const line of wishLines) {
    ctx.fillText(line, innerX + 12, textY);
    textY += 50;
  }

  // Footer: sender creation date/time
  if (sentLabel) {
    ctx.fillStyle = "rgba(214, 202, 236, 0.68)";
    ctx.font = '400 24px "DM Sans", system-ui, sans-serif';
    ctx.fillText(sentLabel, innerX, cardY + cardH - 54);
  }

  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

interface CachedWishImage {
  key: string;
  blob: Blob;
  file: File;
}

export function WishRevealModal({ gift, onClose }: WishRevealModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const shareMenuRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const activeActionRef = useRef<ImageShareTarget | "download" | null>(null);
  const cachedImageRef = useRef<CachedWishImage | null>(null);
  const cachedImagePromiseRef = useRef<{
    key: string;
    promise: Promise<CachedWishImage | null>;
  } | null>(null);

  const [shareOpen, setShareOpen] = useState(false);
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<
    ImageShareTarget | "download" | null
  >(null);

  const clearStatusTimer = () => {
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
  };

  useEffect(() => {
    setShareOpen(false);
    setShareStatus(null);
    setActiveAction(null);
    activeActionRef.current = null;
    clearStatusTimer();
    cachedImageRef.current = null;
    cachedImagePromiseRef.current = null;
  }, [gift?.id, gift?.senderName, gift?.wishText, gift?.createdAt]);

  useEffect(() => {
    return () => {
      clearStatusTimer();
    };
  }, []);

  const giftKey = gift
    ? `${gift.id}\u0000${gift.senderName}\u0000${gift.wishText}\u0000${gift.createdAt}`
    : null;
  const sentLabel = gift ? formatSentTimestamp(gift.createdAt) : "";

  useEffect(() => {
    if (!gift || !giftKey) {
      return;
    }
    if (
      cachedImageRef.current?.key === giftKey ||
      cachedImagePromiseRef.current?.key === giftKey
    ) {
      return;
    }
    let cancelled = false;

    const promise = renderWishCardPng(gift, sentLabel)
      .then((blob) => {
        if (!blob) {
          return null;
        }
        const entry: CachedWishImage = {
          key: giftKey,
          blob,
          file: createWishCardFile(blob),
        };
        if (!cancelled) {
          cachedImageRef.current = entry;
        }
        return entry;
      })
      .catch(() => null)
      .finally(() => {
        if (cachedImagePromiseRef.current?.key === giftKey) {
          cachedImagePromiseRef.current = null;
        }
      });

    cachedImagePromiseRef.current = { key: giftKey, promise };

    return () => {
      cancelled = true;
    };
  }, [gift, giftKey, sentLabel]);

  useEffect(() => {
    if (!gift) {
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const rafId = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (shareOpen) {
          setShareOpen(false);
        } else {
          onClose();
        }
        return;
      }

      if (event.key === "Tab" && dialogRef.current) {
        const focusables = getFocusableElements(dialogRef.current);
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) {
          return;
        }
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    const handleOutsideClick = (event: MouseEvent) => {
      if (
        shareOpen &&
        shareMenuRef.current &&
        event.target instanceof Node &&
        !shareMenuRef.current.contains(event.target)
      ) {
        setShareOpen(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("mousedown", handleOutsideClick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("mousedown", handleOutsideClick);
      const restoreTarget = previousFocusRef.current;
      previousFocusRef.current = null;
      if (restoreTarget && restoreTarget.isConnected) {
        restoreTarget.focus();
      }
    };
  }, [gift, onClose, shareOpen]);

  if (!gift || !giftKey) {
    return null;
  }

  const showTempStatus = (msg: string, durationMs = 3600) => {
    clearStatusTimer();
    setShareStatus(msg);
    statusTimerRef.current = window.setTimeout(() => {
      setShareStatus((prev) => (prev === msg ? null : prev));
      statusTimerRef.current = null;
    }, durationMs);
  };

  const getOrCreateWishImage = async (): Promise<CachedWishImage | null> => {
    if (cachedImageRef.current?.key === giftKey) {
      return cachedImageRef.current;
    }
    if (cachedImagePromiseRef.current?.key === giftKey) {
      return cachedImagePromiseRef.current.promise;
    }
    const promise = renderWishCardPng(gift, sentLabel)
      .then((blob) => {
        if (!blob) {
          return null;
        }
        const entry: CachedWishImage = {
          key: giftKey,
          blob,
          file: createWishCardFile(blob),
        };
        cachedImageRef.current = entry;
        return entry;
      })
      .catch(() => null)
      .finally(() => {
        if (cachedImagePromiseRef.current?.key === giftKey) {
          cachedImagePromiseRef.current = null;
        }
      });

    cachedImagePromiseRef.current = { key: giftKey, promise };
    return promise;
  };

  const runImageShareWithEntry = async (
    target: ImageShareTarget,
    entry: CachedWishImage,
  ) => {
    const outcome = await executeWishImageShare(
      target,
      entry.file,
      entry.blob,
      {
        navigator: typeof navigator !== "undefined" ? navigator : null,
        downloadBlob: triggerBlobDownload,
      },
    );

    if (outcome.status === "shared") {
      setShareOpen(false);
      showTempStatus(outcome.message, 3600);
    } else if (outcome.status === "fallback_downloaded") {
      setShareOpen(false);
      showTempStatus(outcome.message, 6000);
    } else if (outcome.status === "error") {
      showTempStatus(outcome.message, 6000);
    }
  };

  const handleShareTarget = async (target: ImageShareTarget) => {
    if (activeActionRef.current !== null) {
      return;
    }
    activeActionRef.current = target;
    setActiveAction(target);
    try {
      const cached =
        cachedImageRef.current?.key === giftKey
          ? cachedImageRef.current
          : null;
      if (cached) {
        // Call Web Share directly in the click turn to preserve user activation.
        await runImageShareWithEntry(target, cached);
        return;
      }

      const generated = await getOrCreateWishImage();
      if (!generated) {
        showTempStatus(
          "Could not generate the wish card image. Please try again.",
          5000,
        );
        return;
      }
      await runImageShareWithEntry(target, generated);
    } finally {
      activeActionRef.current = null;
      setActiveAction(null);
    }
  };

  const handleDownloadScreenshot = async () => {
    if (activeActionRef.current !== null) {
      return;
    }
    activeActionRef.current = "download";
    setActiveAction("download");
    try {
      const entry =
        cachedImageRef.current?.key === giftKey
          ? cachedImageRef.current
          : await getOrCreateWishImage();
      if (!entry) {
        showTempStatus(
          "Could not generate the wish card image. Please try again.",
          5000,
        );
        return;
      }
      triggerBlobDownload(entry.blob, WISH_CARD_FILENAME);
      setShareOpen(false);
      showTempStatus(`Saved ${WISH_CARD_FILENAME}.`, 3600);
    } catch {
      showTempStatus("Could not save the wish card image.", 5000);
    } finally {
      activeActionRef.current = null;
      setActiveAction(null);
    }
  };

  const isBusy = activeAction !== null;

  return (
    <div
      className="manage-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="manage-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wish-reveal-title"
        aria-describedby="wish-reveal-body"
      >
        <div className="manage-modal__content">
          <div className="manage-modal__header">
            <div className="manage-modal__heading-group">
              <span className="manage-modal__eyebrow">New Year Wish</span>
              <h2 id="wish-reveal-title" className="manage-modal__sender">
                From {gift.senderName}
              </h2>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              className="manage-icon-close"
              aria-label="Close wish"
              onClick={onClose}
            >
              ×
            </button>
          </div>

          <div id="wish-reveal-body" className="manage-modal__body">
            {gift.wishText}
          </div>

          <div className="manage-modal__footer">
            <span className="manage-modal__meta">{sentLabel}</span>

            <div className="manage-modal__actions">
              <div ref={shareMenuRef} className="manage-share-wrap">
                <button
                  type="button"
                  className="ui-button manage-share-trigger"
                  aria-haspopup="menu"
                  aria-expanded={shareOpen}
                  onClick={() => setShareOpen((prev) => !prev)}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="18" cy="5" r="3" />
                    <circle cx="6" cy="12" r="3" />
                    <circle cx="18" cy="19" r="3" />
                    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
                    <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
                  </svg>
                  <span>Share</span>
                </button>

                {shareOpen ? (
                  <div
                    className="manage-share-popover"
                    role="menu"
                    aria-label="Share wish"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="manage-share-item"
                      disabled={isBusy}
                      onClick={() => void handleShareTarget("whatsapp")}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                      </svg>
                      <span>
                        {activeAction === "whatsapp"
                          ? "Preparing card…"
                          : "WhatsApp"}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="manage-share-item"
                      disabled={isBusy}
                      onClick={() => void handleShareTarget("instagram")}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <rect x="2" y="2" width="20" height="20" rx="5" />
                        <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
                        <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
                      </svg>
                      <span>
                        {activeAction === "instagram"
                          ? "Preparing card…"
                          : "Instagram"}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="manage-share-item"
                      disabled={isBusy}
                      onClick={() => void handleDownloadScreenshot()}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" y1="15" x2="12" y2="3" />
                      </svg>
                      <span>
                        {activeAction === "download"
                          ? "Saving…"
                          : "Download screenshot"}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      className="manage-share-item"
                      disabled={isBusy}
                      onClick={() => void handleShareTarget("more")}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                        <polyline points="16 6 12 2 8 6" />
                        <line x1="12" y1="2" x2="12" y2="15" />
                      </svg>
                      <span>
                        {activeAction === "more"
                          ? "Preparing card…"
                          : "More apps"}
                      </span>
                    </button>
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                className="ui-button"
                onClick={onClose}
              >
                Close
              </button>
            </div>
          </div>

          {shareStatus ? (
            <p className="manage-share-status" role="status">
              {shareStatus}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

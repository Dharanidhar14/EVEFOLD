"use client";

import { useEffect, useRef, useState } from "react";
import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import type { GiftColor } from "@/lib/constants";
import { GIFT_PALETTE_META } from "@/lib/palette";

export interface RevealedGiftData {
  id: string;
  colorKey: GiftColor;
  senderName: string;
  wishText: string;
  openedAt: string;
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

function formatOpenedTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Opened";
  }
  try {
    return `Opened ${new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date)}`;
  } catch {
    return `Opened ${date.toLocaleString()}`;
  }
}

export function WishRevealModal({ gift, onClose }: WishRevealModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");

  useEffect(() => {
    setCopyState("idle");
  }, [gift?.id]);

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
        onClose();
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

    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleKeyDown, true);
      const restoreTarget = previousFocusRef.current;
      previousFocusRef.current = null;
      if (restoreTarget && restoreTarget.isConnected) {
        restoreTarget.focus();
      }
    };
  }, [gift, onClose]);

  if (!gift) {
    return null;
  }

  const meta = GIFT_PALETTE_META[gift.colorKey];

  const handleCopyWish = async () => {
    try {
      await navigator.clipboard.writeText(gift.wishText);
      setCopyState("copied");
      window.setTimeout(() => {
        setCopyState("idle");
      }, 2200);
    } catch {
      setCopyState("error");
    }
  };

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
        style={
          {
            "--gift-box-color": meta.box,
            "--gift-ribbon-color": meta.ribbon,
          } as React.CSSProperties
        }
      >
        <div className="manage-modal__ribbon" aria-hidden="true" />
        <div className="manage-modal__content">
          <div className="manage-modal__header">
            <div className="manage-modal__heading-group">
              <EditorialEyebrow
                items={[`${meta.label} Gift`, "New Year Wish"]}
              />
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
            <span className="manage-modal__meta">
              {formatOpenedTimestamp(gift.openedAt)}
            </span>
            <div className="manage-modal__actions">
              <button
                type="button"
                className="ui-button ui-button--secondary"
                onClick={handleCopyWish}
              >
                {copyState === "copied"
                  ? "Copied"
                  : copyState === "error"
                    ? "Copy unavailable"
                    : "Copy wish"}
              </button>
              <button
                type="button"
                className="ui-button ui-button--primary"
                onClick={onClose}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

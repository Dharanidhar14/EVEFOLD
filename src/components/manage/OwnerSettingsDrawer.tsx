"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ApiErrorPayload,
  OwnerCollectionSummaryDto,
  RotateTokenResponseDto,
  UpdateCollectionResponseDto,
} from "@/lib/api-types";
import { TITLE_MAX_CHARS, TITLE_MAX_GRAPHEMES } from "@/lib/constants";

export interface OwnerSettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  collection: OwnerCollectionSummaryDto;
  onCollectionUpdated: (updated: OwnerCollectionSummaryDto) => void;
  onSignedOut: (message?: string) => void;
  onDeleted: () => void;
  onServerNow: (serverNow: string) => void;
  onNotify: (message: string, tone?: "info" | "error") => void;
}

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "grapheme" })
    : null;

function countGraphemesLocal(value: string): number {
  if (!graphemeSegmenter) {
    return Array.from(value).length;
  }
  let count = 0;
  for (const _ of graphemeSegmenter.segment(value)) {
    count++;
  }
  return count;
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

function buildOwnerUrl(fragmentValue: string): string {
  const origin =
    typeof window !== "undefined" ? window.location.origin : "";
  if (fragmentValue.startsWith("http://") || fragmentValue.startsWith("https://")) {
    return fragmentValue;
  }
  if (fragmentValue.startsWith("/")) {
    return `${origin}${fragmentValue}`;
  }
  if (fragmentValue.startsWith("#")) {
    return `${origin}/manage${fragmentValue}`;
  }
  return `${origin}/manage#${fragmentValue}`;
}

async function readErrorPayload(response: Response): Promise<ApiErrorPayload | null> {
  try {
    return (await response.json()) as ApiErrorPayload;
  } catch {
    return null;
  }
}

export function OwnerSettingsDrawer({
  isOpen,
  onClose,
  collection,
  onCollectionUpdated,
  onSignedOut,
  onDeleted,
  onServerNow,
  onNotify,
}: OwnerSettingsDrawerProps) {
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [titleDraft, setTitleDraft] = useState(collection.title);
  const [savingTitle, setSavingTitle] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);

  const [togglingPause, setTogglingPause] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);

  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [rotatedOwnerUrl, setRotatedOwnerUrl] = useState<string | null>(null);
  const [copiedRotated, setCopiedRotated] = useState(false);

  const [copiedShare, setCopiedShare] = useState(false);

  const [signingOut, setSigningOut] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    setTitleDraft(collection.title);
  }, [collection.title, isOpen]);

  // Clear ephemeral one-time token and confirmations whenever drawer closes.
  useEffect(() => {
    if (!isOpen) {
      setRotatedOwnerUrl(null);
      setCopiedRotated(false);
      setConfirmRotate(false);
      setRotateError(null);
      setConfirmDelete(false);
      setDeleteError(null);
      setTitleError(null);
      setPauseError(null);
      setCopiedShare(false);
    }
  }, [isOpen]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const rafId = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true });
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key === "Tab" && drawerRef.current) {
        const focusables = getFocusableElements(drawerRef.current);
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
          if (active === first || !drawerRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !drawerRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleKeyDown, true);
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target && target.isConnected) {
        target.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  const trimmedTitle = titleDraft.trim();
  const graphemeCount = useMemo(
    () => countGraphemesLocal(trimmedTitle),
    [trimmedTitle],
  );
  const titleUnchanged = trimmedTitle === collection.title;
  const titleInvalid =
    trimmedTitle.length === 0 || graphemeCount > TITLE_MAX_GRAPHEMES;

  const publicShareUrl = origin
    ? `${origin}/c/${collection.publicSlug}`
    : `/c/${collection.publicSlug}`;

  if (!isOpen) {
    return null;
  }

  const handleCopyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(publicShareUrl);
      setCopiedShare(true);
      onNotify("Public gift link copied.");
      window.setTimeout(() => setCopiedShare(false), 2200);
    } catch {
      onNotify("Could not copy automatically. Select and copy the link.", "error");
    }
  };

  const handleRenameSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingTitle || titleInvalid || titleUnchanged) {
      return;
    }

    setSavingTitle(true);
    setTitleError(null);
    try {
      const response = await fetch("/api/owner/collection", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmedTitle }),
      });

      if (response.status === 401) {
        onSignedOut("Your session expired. Open your private owner link again.");
        return;
      }

      if (!response.ok) {
        const err = await readErrorPayload(response);
        if (err?.error.serverNow) {
          onServerNow(err.error.serverNow);
        }
        setTitleError(err?.error.message ?? "Could not update collection title.");
        return;
      }

      const data = (await response.json()) as UpdateCollectionResponseDto;
      onServerNow(data.collection.serverNow);
      onCollectionUpdated(data.collection);
      onNotify("Collection title updated.");
    } catch {
      setTitleError("Network error while updating the title.");
    } finally {
      setSavingTitle(false);
    }
  };

  const handleToggleAcceptingGifts = async () => {
    if (togglingPause) {
      return;
    }
    setTogglingPause(true);
    setPauseError(null);
    try {
      const response = await fetch("/api/owner/collection", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acceptingGifts: !collection.acceptingGifts }),
      });

      if (response.status === 401) {
        onSignedOut("Your session expired. Open your private owner link again.");
        return;
      }

      if (!response.ok) {
        const err = await readErrorPayload(response);
        if (err?.error.serverNow) {
          onServerNow(err.error.serverNow);
        }
        setPauseError(
          err?.error.message ?? "Could not update submission status.",
        );
        return;
      }

      const data = (await response.json()) as UpdateCollectionResponseDto;
      onServerNow(data.collection.serverNow);
      onCollectionUpdated(data.collection);
      onNotify(
        data.collection.acceptingGifts
          ? "Gift submissions resumed."
          : "Gift submissions paused.",
      );
    } catch {
      setPauseError("Network error while updating submission status.");
    } finally {
      setTogglingPause(false);
    }
  };

  const handleConfirmRotate = async () => {
    if (rotating) {
      return;
    }
    setRotating(true);
    setRotateError(null);
    try {
      const response = await fetch("/api/owner/rotate-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      if (response.status === 401) {
        onSignedOut("Your session expired. Open your private owner link again.");
        return;
      }

      if (!response.ok) {
        const err = await readErrorPayload(response);
        if (err?.error.serverNow) {
          onServerNow(err.error.serverNow);
        }
        setRotateError(err?.error.message ?? "Could not rotate private link.");
        return;
      }

      const data = (await response.json()) as RotateTokenResponseDto;
      onServerNow(data.serverNow);
      setRotatedOwnerUrl(buildOwnerUrl(data.ownerUrlFragment));
      setConfirmRotate(false);
      setCopiedRotated(false);
      onNotify("Private owner link rotated. Save the new link now.");
    } catch {
      setRotateError("Network error while rotating your private link.");
    } finally {
      setRotating(false);
    }
  };

  const handleCopyRotated = async () => {
    if (!rotatedOwnerUrl) {
      return;
    }
    try {
      await navigator.clipboard.writeText(rotatedOwnerUrl);
      setCopiedRotated(true);
      window.setTimeout(() => setCopiedRotated(false), 2500);
    } catch {
      setRotateError("Could not copy automatically. Select and copy the URL.");
    }
  };

  const handleDownloadRotated = () => {
    if (!rotatedOwnerUrl) {
      return;
    }
    const content = [
      "New Year Gift Experience — Private Owner Link Backup",
      `Collection: ${collection.title}`,
      "",
      "Keep this link private. Anyone with this link can manage your collection",
      "and read wishes after January 1, 2027 at 12:00 AM IST.",
      "",
      rotatedOwnerUrl,
      "",
    ].join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = "new-year-owner-link.txt";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  };

  const handleSignOut = async () => {
    if (signingOut) {
      return;
    }
    setSigningOut(true);
    try {
      await fetch("/api/owner/session", { method: "DELETE" });
    } catch {
      // Proceed to clear local client view even if network request fails.
    } finally {
      setSigningOut(false);
      setRotatedOwnerUrl(null);
      onSignedOut("You have signed out of your owner session.");
    }
  };

  const handleConfirmDelete = async () => {
    if (deleting) {
      return;
    }
    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await fetch("/api/owner/collection", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });

      if (response.status === 401) {
        onSignedOut("Your session expired. Open your private owner link again.");
        return;
      }

      if (!response.ok) {
        const err = await readErrorPayload(response);
        setDeleteError(
          err?.error.message ?? "Could not delete this collection.",
        );
        return;
      }

      setRotatedOwnerUrl(null);
      setConfirmDelete(false);
      onDeleted();
    } catch {
      setDeleteError("Network error while deleting this collection.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="manage-drawer-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={drawerRef}
        className="manage-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="owner-settings-title"
      >
        <div className="manage-drawer__header">
          <div>
            <h2 id="owner-settings-title" className="manage-drawer__title">
              Collection settings
            </h2>
            <span className="field-hint">
              {collection.giftCount} of {collection.maxGifts} gifts placed
            </span>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="manage-icon-close"
            aria-label="Close settings"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {/* Share Public Link */}
        <section className="manage-drawer__section" aria-labelledby="settings-share-heading">
          <h3 id="settings-share-heading" className="manage-drawer__section-title">
            Share public link
          </h3>
          <p className="field-hint" style={{ margin: 0 }}>
            Send this link to friends and family. It loads a lightweight wish
            form and never exposes other guests&apos; wishes or your diorama.
          </p>
          <div className="manage-drawer__row">
            <input
              type="text"
              readOnly
              value={publicShareUrl}
              aria-label="Public gift link"
              className="field-input manage-drawer__copy-field"
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              className="manage-chip-btn manage-chip-btn--primary"
              onClick={handleCopyShareLink}
            >
              {copiedShare ? "Copied" : "Copy"}
            </button>
          </div>
        </section>

        {/* Rename Collection */}
        <section className="manage-drawer__section" aria-labelledby="settings-rename-heading">
          <h3 id="settings-rename-heading" className="manage-drawer__section-title">
            Rename collection
          </h3>
          <form className="field-stack" onSubmit={handleRenameSubmit}>
            <div className="field-group">
              <label htmlFor="settings-title-input" className="field-label">
                Collection title
              </label>
              <input
                id="settings-title-input"
                type="text"
                className="field-input"
                value={titleDraft}
                maxLength={TITLE_MAX_CHARS}
                onChange={(event) => {
                  setTitleDraft(event.target.value);
                  setTitleError(null);
                }}
              />
              <span className="field-hint">
                {graphemeCount}/{TITLE_MAX_GRAPHEMES} graphemes
              </span>
            </div>
            {titleError ? (
              <p className="manage-drawer__error" role="alert">
                {titleError}
              </p>
            ) : null}
            <div className="manage-drawer__row">
              <button
                type="submit"
                className="manage-chip-btn manage-chip-btn--primary"
                disabled={savingTitle || titleInvalid || titleUnchanged}
              >
                {savingTitle ? "Saving…" : "Save title"}
              </button>
            </div>
          </form>
        </section>

        {/* Pause / Resume Submissions */}
        <section className="manage-drawer__section" aria-labelledby="settings-accept-heading">
          <h3 id="settings-accept-heading" className="manage-drawer__section-title">
            Guest submissions
          </h3>
          <div className="manage-drawer__status-line">
            <div className="manage-drawer__status-text">
              <span className="manage-drawer__status-label">
                {collection.acceptingGifts
                  ? "Open for new wishes"
                  : "Submissions paused"}
              </span>
              <span className="manage-drawer__status-sub">
                {collection.acceptingGifts
                  ? "Anyone with the public link can add a sealed gift."
                  : "New submissions are temporarily blocked on the public link."}
              </span>
            </div>
            <button
              type="button"
              className={
                collection.acceptingGifts
                  ? "manage-chip-btn manage-chip-btn--active"
                  : "manage-chip-btn manage-chip-btn--primary"
              }
              disabled={togglingPause}
              onClick={handleToggleAcceptingGifts}
            >
              {togglingPause
                ? "Updating…"
                : collection.acceptingGifts
                  ? "Pause"
                  : "Resume"}
            </button>
          </div>
          {pauseError ? (
            <p className="manage-drawer__error" role="alert">
              {pauseError}
            </p>
          ) : null}
        </section>

        {/* Rotate Private Owner Link */}
        <section className="manage-drawer__section" aria-labelledby="settings-rotate-heading">
          <h3 id="settings-rotate-heading" className="manage-drawer__section-title">
            Rotate private owner link
          </h3>
          <p className="field-hint" style={{ margin: 0 }}>
            Generate a fresh secret owner link and immediately invalidate the
            previous link. The new link is shown only once and is never stored
            in browser storage.
          </p>

          {rotatedOwnerUrl ? (
            <div className="manage-drawer__rotated-box">
              <strong>Save your new private link now.</strong>
              <span>
                Your previous link is now invalid. Closing this drawer clears
                this link from view.
              </span>
              <input
                type="text"
                readOnly
                value={rotatedOwnerUrl}
                aria-label="New private owner link"
                className="field-input manage-drawer__copy-field"
                onFocus={(event) => event.currentTarget.select()}
              />
              <div className="manage-drawer__row">
                <button
                  type="button"
                  className="manage-chip-btn manage-chip-btn--primary"
                  onClick={handleCopyRotated}
                >
                  {copiedRotated ? "Copied" : "Copy new link"}
                </button>
                <button
                  type="button"
                  className="manage-chip-btn manage-chip-btn--active"
                  onClick={handleDownloadRotated}
                >
                  Download .txt
                </button>
              </div>
            </div>
          ) : confirmRotate ? (
            <div className="manage-drawer__confirm-box">
              <span>
                Are you sure? Your old bookmarked owner link will stop working
                immediately.
              </span>
              <div className="manage-drawer__row">
                <button
                  type="button"
                  className="manage-chip-btn manage-chip-btn--primary"
                  disabled={rotating}
                  onClick={handleConfirmRotate}
                >
                  {rotating ? "Rotating…" : "Confirm rotation"}
                </button>
                <button
                  type="button"
                  className="manage-chip-btn"
                  disabled={rotating}
                  onClick={() => {
                    setConfirmRotate(false);
                    setRotateError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="manage-drawer__row">
              <button
                type="button"
                className="manage-chip-btn manage-chip-btn--active"
                onClick={() => {
                  setConfirmRotate(true);
                  setRotateError(null);
                }}
              >
                Rotate private link
              </button>
            </div>
          )}

          {rotateError ? (
            <p className="manage-drawer__error" role="alert">
              {rotateError}
            </p>
          ) : null}
        </section>

        {/* Sign Out */}
        <section className="manage-drawer__section" aria-labelledby="settings-session-heading">
          <h3 id="settings-session-heading" className="manage-drawer__section-title">
            Session
          </h3>
          <div className="manage-drawer__row">
            <button
              type="button"
              className="manage-chip-btn manage-chip-btn--active"
              disabled={signingOut}
              onClick={handleSignOut}
            >
              {signingOut ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </section>

        {/* Delete Collection */}
        <section className="manage-drawer__section" aria-labelledby="settings-delete-heading">
          <h3 id="settings-delete-heading" className="manage-drawer__section-title">
            Delete collection
          </h3>
          {confirmDelete ? (
            <div className="manage-drawer__confirm-box">
              <span>
                This will permanently archive and remove this collection and
                disable its public and owner links. This action cannot be
                undone.
              </span>
              <div className="manage-drawer__row">
                <button
                  type="button"
                  className="manage-chip-btn manage-chip-btn--danger"
                  disabled={deleting}
                  onClick={handleConfirmDelete}
                >
                  {deleting ? "Deleting…" : "Confirm delete"}
                </button>
                <button
                  type="button"
                  className="manage-chip-btn"
                  disabled={deleting}
                  onClick={() => {
                    setConfirmDelete(false);
                    setDeleteError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="manage-drawer__row">
              <button
                type="button"
                className="manage-chip-btn manage-chip-btn--danger"
                onClick={() => {
                  setConfirmDelete(true);
                  setDeleteError(null);
                }}
              >
                Delete collection
              </button>
            </div>
          )}
          {deleteError ? (
            <p className="manage-drawer__error" role="alert">
              {deleteError}
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}

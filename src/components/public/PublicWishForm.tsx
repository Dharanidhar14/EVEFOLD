"use client";

import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import { NoticeNote } from "@/components/ui/NoticeNote";
import { GiftSwatchGrid } from "@/components/public/GiftSwatchGrid";
import type {
  ApiErrorPayload,
  PublicCollectionResponseDto,
  SubmitGiftRequestDto,
  SubmitGiftResponseDto,
} from "@/lib/api-types";
import {
  type GiftColor,
  SENDER_NAME_MAX_CHARS,
  SENDER_NAME_MAX_GRAPHEMES,
  WISH_TEXT_MAX_CHARS,
  WISH_TEXT_MAX_GRAPHEMES,
} from "@/lib/constants";
import { GIFT_PALETTE_META } from "@/lib/palette";
import "./public.css";

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "grapheme" })
    : null;

function countCharacters(value: string): number {
  if (!graphemeSegmenter) {
    return Array.from(value).length;
  }
  let count = 0;
  for (const _ of graphemeSegmenter.segment(value)) {
    count++;
  }
  return count;
}

function generateUuidV4(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) {
    return "Midnight reached — refresh shortly to confirm unlock";
  }

  const totalSeconds = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (days > 0) {
    return `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s remaining`;
  }
  if (hours > 0) {
    return `${hours}h ${pad(minutes)}m ${pad(seconds)}s remaining`;
  }
  if (minutes > 0) {
    return `${minutes}m ${pad(seconds)}s remaining`;
  }
  return `${seconds}s remaining`;
}

export interface PublicWishFormProps {
  publicSlug: string;
  initialCollection: PublicCollectionResponseDto;
}

interface SuccessState {
  colorKey: GiftColor;
  replayed: boolean;
}

export function PublicWishForm({
  publicSlug,
  initialCollection,
}: PublicWishFormProps) {
  const [collection, setCollection] =
    useState<PublicCollectionResponseDto>(initialCollection);
  const [colorKey, setColorKey] = useState<GiftColor>("crimson");
  const [senderName, setSenderName] = useState("");
  const [wishText, setWishText] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [senderError, setSenderError] = useState<string | null>(null);
  const [wishError, setWishError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState<SuccessState | null>(null);
  const [unavailableSubmitNote, setUnavailableSubmitNote] = useState<
    string | null
  >(null);
  const [countdownText, setCountdownText] = useState<string | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);

  function getOrCreateDraftKey(): string {
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateUuidV4();
    }
    return idempotencyKeyRef.current;
  }

  useEffect(() => {
    if (collection.isUnlocked) {
      setCountdownText(null);
      return;
    }

    const unlockMs = Date.parse(collection.unlockAt);
    const serverNowMs = Date.parse(initialCollection.serverNow);
    if (!Number.isFinite(unlockMs) || !Number.isFinite(serverNowMs)) {
      return;
    }

    const offsetMs = serverNowMs - Date.now();
    const updateTick = () => {
      const estimatedServerNow = Date.now() + offsetMs;
      setCountdownText(formatCountdown(unlockMs - estimatedServerNow));
    };

    updateTick();
    const intervalId = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(intervalId);
  }, [collection.isUnlocked, collection.unlockAt, initialCollection.serverNow]);

  const senderCount = countCharacters(senderName);
  const wishCount = countCharacters(wishText);

  const senderOverLimit =
    senderCount > SENDER_NAME_MAX_GRAPHEMES ||
    senderName.length > SENDER_NAME_MAX_CHARS;
  const senderNearLimit =
    !senderOverLimit && senderCount >= SENDER_NAME_MAX_GRAPHEMES - 10;

  const wishOverLimit =
    wishCount > WISH_TEXT_MAX_GRAPHEMES || wishText.length > WISH_TEXT_MAX_CHARS;
  const wishNearLimit =
    !wishOverLimit && wishCount >= WISH_TEXT_MAX_GRAPHEMES - 150;

  const giftCountLabel =
    collection.maxGifts === 1
      ? `${collection.giftCount} of ${collection.maxGifts} gift placed`
      : `${collection.giftCount} of ${collection.maxGifts} gifts placed`;
  const progressPercent =
    collection.maxGifts > 0
      ? Math.min(100, Math.max(0, (collection.giftCount / collection.maxGifts) * 100))
      : 0;

  const isPaused = !collection.acceptingGifts;
  const isFull = collection.giftCount >= collection.maxGifts;

  function handleSendAnotherWish() {
    idempotencyKeyRef.current = generateUuidV4();
    setColorKey("crimson");
    setSenderName("");
    setWishText("");
    setHoneypot("");
    setSenderError(null);
    setWishError(null);
    setFormError(null);
    setUnavailableSubmitNote(null);
    setSuccess(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }

    setSenderError(null);
    setWishError(null);
    setFormError(null);

    const trimmedSender = senderName.trim();
    const trimmedWish = wishText.trim();
    let hasValidationError = false;

    if (trimmedSender.length === 0) {
      setSenderError("Please enter your name for the gift tag.");
      hasValidationError = true;
    } else if (countCharacters(trimmedSender) > SENDER_NAME_MAX_GRAPHEMES) {
      setSenderError(
        `Please keep your name within ${SENDER_NAME_MAX_GRAPHEMES} characters.`,
      );
      hasValidationError = true;
    } else if (trimmedSender.length > SENDER_NAME_MAX_CHARS) {
      setSenderError("Your name is a little too long. Please shorten it slightly.");
      hasValidationError = true;
    }

    if (trimmedWish.length === 0) {
      setWishError("Please write a wish before sealing your gift.");
      hasValidationError = true;
    } else if (countCharacters(trimmedWish) > WISH_TEXT_MAX_GRAPHEMES) {
      setWishError(
        `Please keep your wish within ${WISH_TEXT_MAX_GRAPHEMES.toLocaleString("en-US")} characters.`,
      );
      hasValidationError = true;
    } else if (trimmedWish.length > WISH_TEXT_MAX_CHARS) {
      setWishError("Your wish is a little too long. Please shorten it slightly.");
      hasValidationError = true;
    }

    if (hasValidationError) {
      return;
    }

    const idempotencyKey = getOrCreateDraftKey();
    const requestBody: SubmitGiftRequestDto = {
      colorKey,
      senderName: trimmedSender,
      wishText: trimmedWish,
      honeypot,
    };

    setSubmitting(true);
    try {
      const response = await fetch(
        `/api/c/${encodeURIComponent(publicSlug)}/gifts`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify(requestBody),
        },
      );

      const payload = (await response
        .json()
        .catch(() => null)) as SubmitGiftResponseDto | ApiErrorPayload | null;

      if (!response.ok) {
        const apiError =
          payload && "error" in payload ? payload.error : undefined;

        if (
          response.status === 403 &&
          apiError?.code === "SUBMISSIONS_PAUSED"
        ) {
          setCollection((prev) => ({ ...prev, acceptingGifts: false }));
          setUnavailableSubmitNote(
            "Your wish was not added because the owner paused new submissions.",
          );
          return;
        }

        if (response.status === 403) {
          setCollection((prev) => ({ ...prev, acceptingGifts: false }));
          setUnavailableSubmitNote(
            apiError?.message ??
              "This keepsake is paused for new wishes right now.",
          );
          return;
        }

        if (
          response.status === 409 &&
          apiError?.code === "COLLECTION_FULL"
        ) {
          setCollection((prev) => ({
            ...prev,
            giftCount: Math.max(prev.giftCount, prev.maxGifts),
          }));
          setUnavailableSubmitNote(
            "This keepsake reached its gift limit before your wish could be placed.",
          );
          return;
        }

        if (response.status === 409) {
          setFormError(
            apiError?.message ??
              "We could not submit this wish because it conflicted with an earlier draft. Please try again.",
          );
          return;
        }

        if (response.status === 404) {
          setFormError("This keepsake link is no longer available.");
          return;
        }

        if (response.status === 429) {
          const waitSeconds =
            apiError?.retryAfterSeconds && apiError.retryAfterSeconds > 0
              ? Math.ceil(apiError.retryAfterSeconds)
              : null;
          setFormError(
            waitSeconds
              ? `Too many wishes were sent just now. Please wait ${waitSeconds} seconds and try again — your draft is preserved.`
              : "Too many wishes were sent just now. Please wait a moment and try again — your draft is preserved.",
          );
          return;
        }

        if (response.status === 400 || response.status === 422) {
          setFormError(
            apiError?.message ??
              "Please check your name, gift colour, and wish text and try again.",
          );
          return;
        }

        if (response.status === 503) {
          setFormError(
            "Sending wishes is temporarily unavailable. Your draft is safe — please try again shortly, and no duplicate will be added.",
          );
          return;
        }

        setFormError(
          "We could not confirm delivery just now. Your draft is safe — please try again, and no duplicate will be added.",
        );
        return;
      }

      if (!payload || !("gift" in payload) || !payload.gift) {
        setFormError(
          "We received an unexpected response. Your draft is safe — please retry, and we will avoid duplicates.",
        );
        return;
      }

      setCollection((prev) => ({
        ...prev,
        giftCount:
          typeof payload.giftCount === "number"
            ? payload.giftCount
            : prev.giftCount + (payload.replayed ? 0 : 1),
        serverNow: payload.serverNow || prev.serverNow,
      }));
      setSuccess({
        colorKey: payload.gift.colorKey,
        replayed: Boolean(payload.replayed),
      });
    } catch {
      setFormError(
        "We could not reach the server. Your draft is preserved — please try sending again, and no duplicate will be added.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="field-stack">
      <EditorialEyebrow
        items={[
          collection.isUnlocked
            ? "New Year Keepsake · Unlocked"
            : "Sealed New Year Keepsake",
          "No Account Required",
        ]}
      />

      <div>
        <h1
          id="submit-wish-heading"
          className="display-title display-title--section wish-title-heading"
        >
          {collection.title}
        </h1>
        <p className="field-hint" style={{ marginTop: 8 }}>
          Choose a winter gift wrap, sign your name for the tag, and add a New
          Year wish.
        </p>
      </div>

      <div className="wish-status-strip">
        <div className="wish-status-row">
          <span className="wish-status-primary">
            {collection.isUnlocked
              ? "Unlocked — late New Year wishes are still welcome"
              : "Unlocks January 1, 2027 at 12:00 AM IST"}
          </span>
          <span className="wish-status-secondary">{giftCountLabel}</span>
        </div>
        {!collection.isUnlocked && countdownText ? (
          <span className="wish-countdown" aria-live="off">
            {countdownText}
          </span>
        ) : null}
        <div className="wish-meter-track" aria-hidden="true">
          <div
            className="wish-meter-fill"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </div>

      {success ? (
        <div className="sealed-envelope" aria-live="polite">
          <div
            className="sealed-ribbon-band"
            style={
              {
                backgroundColor: GIFT_PALETTE_META[success.colorKey].box,
                "--ribbon-color": GIFT_PALETTE_META[success.colorKey].ribbon,
              } as CSSProperties
            }
            aria-hidden="true"
          />
          <span className="sealed-seal-mark" aria-hidden="true">
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              focusable="false"
            >
              <path
                d="M8 1.6L9.75 6.25L14.4 8L9.75 9.75L8 14.4L6.25 9.75L1.6 8L6.25 6.25L8 1.6Z"
                fill="currentColor"
              />
            </svg>
          </span>
          <div>
            <h2 className="sealed-heading">Your wish is sealed for midnight</h2>
            <p className="sealed-copy" style={{ marginTop: 8 }}>
              {collection.isUnlocked
                ? "Your wrapped wish has been added to this keepsake and is ready for the owner to open."
                : "Your message stays completely unreadable until January 1, 2027 at 12:00 AM IST."}
            </p>
          </div>

          {success.replayed ? (
            <p className="sealed-replay-note">
              We already received this wish safely — no duplicate was added.
            </p>
          ) : null}

          <div className="sealed-swatch-row">
            <span
              className={
                success.colorKey === "ivory"
                  ? "swatch-chip swatch-chip--ivory"
                  : "swatch-chip"
              }
              style={
                {
                  backgroundColor: GIFT_PALETTE_META[success.colorKey].box,
                  "--ribbon-color": GIFT_PALETTE_META[success.colorKey].ribbon,
                } as CSSProperties
              }
              aria-hidden="true"
            />
            <div className="sealed-swatch-label">
              <strong>
                {GIFT_PALETTE_META[success.colorKey].label} gift wrap
              </strong>
              <span className="sealed-swatch-meta">{giftCountLabel}</span>
            </div>
          </div>

          <div className="sealed-actions">
            {collection.acceptingGifts &&
            collection.giftCount < collection.maxGifts ? (
              <button
                type="button"
                className="ui-button ui-button--primary"
                onClick={handleSendAnotherWish}
              >
                Send another wish
              </button>
            ) : null}
            <Link
              href="/"
              prefetch={false}
              className="ui-button ui-button--secondary"
            >
              Create your own collection
            </Link>
          </div>
        </div>
      ) : isPaused ? (
        <NoticeNote title="Submissions paused">
          <p>This keepsake is paused for new wishes right now.</p>
          {unavailableSubmitNote ? <p>{unavailableSubmitNote}</p> : null}
          <p>
            You can still start your own winter keepsake for friends and family.{" "}
            <Link href="/" prefetch={false} className="link-inline">
              Create your own collection
            </Link>
            .
          </p>
        </NoticeNote>
      ) : isFull ? (
        <NoticeNote title="Keepsake complete">
          <p>
            This keepsake has reached its {collection.maxGifts}-wish limit.
          </p>
          {unavailableSubmitNote ? <p>{unavailableSubmitNote}</p> : null}
          <p>
            Want to gather wishes of your own?{" "}
            <Link href="/" prefetch={false} className="link-inline">
              Create your own collection
            </Link>
            .
          </p>
        </NoticeNote>
      ) : (
        <form className="field-stack" onSubmit={handleSubmit} noValidate>
          <hr className="rule-hairline" />

          {formError ? (
            <div className="form-alert" role="alert">
              <p className="form-alert__title">Could not send wish</p>
              <p>{formError}</p>
            </div>
          ) : null}

          <div className="field-group">
            <span id="gift-colour-label" className="field-label">
              Gift colour
            </span>
            <GiftSwatchGrid
              ariaLabelledBy="gift-colour-label"
              selectedColor={colorKey}
              onSelect={setColorKey}
              disabled={submitting}
            />
          </div>

          <div className="field-group">
            <div className="field-meta-row">
              <label htmlFor="sender-name" className="field-label">
                Your name
              </label>
              <span
                className={[
                  "field-counter",
                  senderOverLimit ? "field-counter--error" : "",
                  senderNearLimit ? "field-counter--warn" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-live="polite"
              >
                {senderCount} / {SENDER_NAME_MAX_GRAPHEMES} characters
              </span>
            </div>
            <input
              id="sender-name"
              name="senderName"
              className={[
                "field-input",
                senderError || senderOverLimit ? "field-input--error" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              type="text"
              value={senderName}
              onChange={(event) => {
                setSenderName(event.target.value);
                if (senderError) {
                  setSenderError(null);
                }
                if (formError) {
                  setFormError(null);
                }
              }}
              placeholder="How your name should appear on the gift tag"
              maxLength={SENDER_NAME_MAX_CHARS}
              autoComplete="name"
              required
              disabled={submitting}
              aria-invalid={Boolean(senderError || senderOverLimit)}
              aria-describedby={
                senderError
                  ? "sender-name-error sender-name-hint"
                  : "sender-name-hint"
              }
            />
            {senderError ? (
              <p id="sender-name-error" className="field-error" role="alert">
                {senderError}
              </p>
            ) : null}
            <span id="sender-name-hint" className="field-hint">
              The collection owner can see your name on the gift tag before
              midnight.
            </span>
          </div>

          <div className="field-group">
            <div className="field-meta-row">
              <label htmlFor="wish-text" className="field-label">
                Your New Year wish
              </label>
              <span
                className={[
                  "field-counter",
                  wishOverLimit ? "field-counter--error" : "",
                  wishNearLimit ? "field-counter--warn" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-live="polite"
              >
                {wishCount.toLocaleString("en-US")} /{" "}
                {WISH_TEXT_MAX_GRAPHEMES.toLocaleString("en-US")} characters
              </span>
            </div>
            <textarea
              id="wish-text"
              name="wishText"
              className={[
                "field-textarea",
                wishError || wishOverLimit ? "field-textarea--error" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              value={wishText}
              onChange={(event) => {
                setWishText(event.target.value);
                if (wishError) {
                  setWishError(null);
                }
                if (formError) {
                  setFormError(null);
                }
              }}
              placeholder="Write something warm for 2027..."
              maxLength={WISH_TEXT_MAX_CHARS}
              required
              disabled={submitting}
              aria-invalid={Boolean(wishError || wishOverLimit)}
              aria-describedby={
                wishError ? "wish-text-error wish-text-hint" : "wish-text-hint"
              }
            />
            {wishError ? (
              <p id="wish-text-error" className="field-error" role="alert">
                {wishError}
              </p>
            ) : null}
            <span id="wish-text-hint" className="field-hint">
              Stays completely sealed until January 1, 2027 at 12:00 AM IST.
            </span>
          </div>

          <div className="hp-field" aria-hidden="true">
            <label htmlFor="wish-website">Website</label>
            <input
              id="wish-website"
              name="website"
              type="text"
              value={honeypot}
              onChange={(event) => setHoneypot(event.target.value)}
              tabIndex={-1}
              autoComplete="off"
            />
          </div>

          <button
            type="submit"
            className="ui-button ui-button--primary ui-button--full"
            disabled={submitting}
          >
            {submitting ? "Sealing your wish..." : "Send sealed wish"}
          </button>

          <NoticeNote title="Your privacy">
            <p>
              This lightweight page loads zero 3D assets and never reveals other
              guests&apos; wishes or gift placements.{" "}
              <Link href="/" prefetch={false} className="link-inline">
                Create your own collection
              </Link>
              .
            </p>
          </NoticeNote>
        </form>
      )}
    </div>
  );
}

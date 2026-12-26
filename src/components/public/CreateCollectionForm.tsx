"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import type {
  ApiErrorPayload,
  CreateCollectionRequestDto,
  CreateCollectionResponseDto,
} from "@/lib/api-types";
import {
  DEFAULT_MAX_GIFTS,
  GLOBAL_UNLOCK_AT_ISO,
  TITLE_MAX_CHARS,
  TITLE_MAX_GRAPHEMES,
} from "@/lib/constants";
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

function safeHref(urlOrPath: string): string {
  if (
    urlOrPath.startsWith("/") ||
    urlOrPath.startsWith("https://") ||
    urlOrPath.startsWith("http://")
  ) {
    return urlOrPath;
  }
  return "#";
}

function resolveDisplayUrl(urlOrPath: string, origin: string): string {
  if (urlOrPath.startsWith("https://") || urlOrPath.startsWith("http://")) {
    return urlOrPath;
  }
  if (urlOrPath.startsWith("/") && origin) {
    return `${origin}${urlOrPath}`;
  }
  return urlOrPath;
}

function slugifyFilename(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "collection";
}

function formatIcsUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    String(date.getUTCFullYear()) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    "T" +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z"
  );
}

function escapeIcsText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  const maxBytes = 75;
  if (encoder.encode(line).length <= maxBytes) {
    return line;
  }

  const parts: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (current.length > 0 && currentBytes + chBytes > maxBytes) {
      parts.push(current);
      current = " " + ch;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    parts.push(current);
  }
  return parts.join("\r\n");
}

function generateClientUuid(): string {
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

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 1000);
}

type CopyTarget = "public" | "owner";
type CopyState = { target: CopyTarget; ok: boolean; text: string } | null;

export function CreateCollectionForm() {
  const [title, setTitle] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [titleError, setTitleError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<
    CreateCollectionResponseDto["collection"] | null
  >(null);
  const [origin, setOrigin] = useState("");
  const [countdownText, setCountdownText] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<CopyState>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!created) {
      setCountdownText(null);
      return;
    }
    const unlockMs = Date.parse(created.unlockAt);
    const serverNowMs = Date.parse(created.serverNow);
    if (!Number.isFinite(unlockMs) || !Number.isFinite(serverNowMs)) {
      return;
    }
    const offsetMs = serverNowMs - Date.now();
    const pad = (n: number) => String(n).padStart(2, "0");
    const updateTick = () => {
      const remainingMs = unlockMs - (Date.now() + offsetMs);
      if (remainingMs <= 0) {
        setCountdownText("Unlocked");
        return;
      }
      const totalSeconds = Math.floor(remainingMs / 1000);
      const days = Math.floor(totalSeconds / 86400);
      const hours = Math.floor((totalSeconds % 86400) / 3600);
      const minutes = Math.floor((totalSeconds % 3600) / 60);
      const seconds = totalSeconds % 60;
      setCountdownText(
        days > 0
          ? `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`
          : `${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`,
      );
    };
    updateTick();
    const id = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(id);
  }, [created]);

  const trimmedTitle = title.trim();
  const titleCharCount = countCharacters(title);
  const isOverLimit =
    titleCharCount > TITLE_MAX_GRAPHEMES || title.length > TITLE_MAX_CHARS;
  const isNearLimit =
    !isOverLimit && titleCharCount >= TITLE_MAX_GRAPHEMES - 12;

  function scheduleCopyClear() {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState(null);
    }, 2600);
  }

  async function handleCopy(target: CopyTarget, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyState({ target, ok: true, text: "Copied" });
    } catch {
      setCopyState({
        target,
        ok: false,
        text: "Copy unavailable here — please select and copy the link above.",
      });
    }
    scheduleCopyClear();
  }

  function handleDownloadTxt(
    collection: CreateCollectionResponseDto["collection"],
    publicFullUrl: string,
    ownerFullUrl: string,
  ) {
    const content = [
      "New Year Gift Experience — Collection Links Backup",
      "===================================================",
      "",
      `Collection title: ${collection.title}`,
      "Unlock date: January 1, 2027 at 12:00 AM IST",
      `Unlock time (UTC): ${collection.unlockAt}`,
      "",
      "PUBLIC GIFT LINK (share with friends and family):",
      publicFullUrl,
      "",
      "PRIVATE OWNER LINK (keep strictly secret — shown only once):",
      ownerFullUrl,
      "",
      "Important: Because there are no accounts, your private owner link",
      "cannot be recovered if lost. Keep this file somewhere safe.",
      "",
    ].join("\r\n");

    const filename = `new-year-wishes-${slugifyFilename(collection.title)}.txt`;
    triggerDownload(filename, content, "text/plain;charset=utf-8");
  }

  function handleDownloadIcs(
    collection: CreateCollectionResponseDto["collection"],
  ) {
    const parsedUnlock = Date.parse(collection.unlockAt);
    const startMs = Number.isFinite(parsedUnlock)
      ? parsedUnlock
      : Date.parse(GLOBAL_UNLOCK_AT_ISO);
    const startDate = new Date(startMs);
    const endDate = new Date(startMs + 15 * 60 * 1000);

    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//New Year Gift Experience//Midnight Reminder//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      `UID:${generateClientUuid()}@new-year-gift-experience.local`,
      `DTSTAMP:${formatIcsUtc(new Date())}`,
      `DTSTART:${formatIcsUtc(startDate)}`,
      `DTEND:${formatIcsUtc(endDate)}`,
      `SUMMARY:${escapeIcsText(`Unwrap ${collection.title} — New Year Wishes`)}`,
      `DESCRIPTION:${escapeIcsText("Your sealed New Year wishes unlock on January 1, 2027 at 12:00 AM IST. Open your saved private owner link (kept in your .txt backup) to enter your snowy diorama.")}`,
      "END:VEVENT",
      "END:VCALENDAR",
    ];

    const icsContent = lines.map(foldIcsLine).join("\r\n") + "\r\n";
    triggerDownload(
      `new-year-unlock-${slugifyFilename(collection.title)}.ics`,
      icsContent,
      "text/calendar;charset=utf-8",
    );
  }

  function handleReset() {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCreated(null);
    setTitle("");
    setHoneypot("");
    setTitleError(null);
    setFormError(null);
    setCopyState(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) {
      return;
    }

    setTitleError(null);
    setFormError(null);

    if (trimmedTitle.length === 0) {
      setTitleError("Please enter a title for your collection.");
      return;
    }

    if (countCharacters(trimmedTitle) > TITLE_MAX_GRAPHEMES) {
      setTitleError(
        `Please keep the title within ${TITLE_MAX_GRAPHEMES} characters.`,
      );
      return;
    }

    if (trimmedTitle.length > TITLE_MAX_CHARS) {
      setTitleError("This title is a little too long. Please shorten it slightly.");
      return;
    }

    const requestBody: CreateCollectionRequestDto = {
      title: trimmedTitle,
      honeypot,
    };

    setSubmitting(true);
    try {
      const response = await fetch("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });

      const payload = (await response
        .json()
        .catch(() => null)) as
        | CreateCollectionResponseDto
        | ApiErrorPayload
        | null;

      if (!response.ok) {
        const apiError =
          payload && "error" in payload ? payload.error : undefined;

        if (response.status === 429) {
          const waitSeconds =
            apiError?.retryAfterSeconds && apiError.retryAfterSeconds > 0
              ? Math.ceil(apiError.retryAfterSeconds)
              : null;
          setFormError(
            waitSeconds
              ? `Too many collections were created recently. Please wait ${waitSeconds} seconds and try again.`
              : "Too many collections were created recently. Please wait a moment and try again.",
          );
          return;
        }

        if (response.status === 503) {
          setFormError(
            "Creating collections is temporarily unavailable. Please wait a moment and try again.",
          );
          return;
        }

        if (response.status === 400 || response.status === 422) {
          setFormError(
            apiError?.message ??
              "Please check your collection title and try again.",
          );
          return;
        }

        setFormError(
          "We could not create your collection just now. Please try again in a moment.",
        );
        return;
      }

      if (!payload || !("collection" in payload) || !payload.collection) {
        setFormError(
          "Received an unexpected response from the server. Please try again.",
        );
        return;
      }

      setCreated(payload.collection);
      setHoneypot("");
    } catch {
      setFormError(
        "We could not reach the server. Please check your connection and try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (created) {
    const publicFullUrl = resolveDisplayUrl(created.publicUrl, origin);
    const ownerFullUrl = resolveDisplayUrl(created.ownerUrlFragment, origin);
    const publicHref = safeHref(created.publicUrl);
    const ownerHref = safeHref(created.ownerUrlFragment);

    const titlePossessive = created.title.trim().endsWith("s")
      ? `${created.title.trim()}’`
      : `${created.title.trim()}’s`;

    return (
      <div className="links-panel" aria-live="polite">
        {typeof document !== "undefined"
          ? createPortal(
              <button
                type="button"
                className="ui-button ui-button--reverse links-portal-btn"
                onClick={handleReset}
              >
                Create another collection
              </button>,
              document.body,
            )
          : null}

        {countdownText ? (
          <span className="links-bottom-timer" aria-live="off">
            {countdownText}
          </span>
        ) : null}

        <div className="links-panel__header">
          <h2
            id="create-shell-heading"
            className="display-title display-title--section"
          >
            {created.title.trim()
              ? `${titlePossessive} links are ready`
              : "Your links are ready"}
          </h2>
        </div>

        <div className="links-grid">
          <section
            className="link-section"
            aria-labelledby="public-link-heading"
          >
            <h3 id="public-link-heading" className="link-section__title">
              Public gift link
            </h3>
            <div className="link-row">
              <code className="link-box">{publicFullUrl}</code>
              <button
                type="button"
                className="ui-button ui-button--secondary link-copy-btn"
                onClick={() => void handleCopy("public", publicFullUrl)}
                aria-label={
                  copyState?.target === "public" && copyState.ok
                    ? "Public link copied"
                    : "Copy public link"
                }
                title={
                  copyState?.target === "public" && copyState.ok
                    ? "Copied"
                    : "Copy link"
                }
              >
                {copyState?.target === "public" && copyState.ok ? (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2.5" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
              </button>
            </div>
            {copyState?.target === "public" ? (
              <p
                className={
                  copyState.ok
                    ? "copy-feedback"
                    : "copy-feedback copy-feedback--warn"
                }
                role="status"
              >
                {copyState.text}
              </p>
            ) : null}
            <a
              href={publicHref}
              target="_blank"
              rel="noopener noreferrer"
              className="ui-button ui-button--primary ui-button--full"
            >
              Open gift page
            </a>
          </section>

          <section
            className="link-section link-section--private"
            aria-labelledby="owner-link-heading"
          >
            <h3 id="owner-link-heading" className="link-section__title">
              Private owner link
            </h3>
            <div className="link-row">
              <code className="link-box">{ownerFullUrl}</code>
              <button
                type="button"
                className="ui-button ui-button--secondary link-copy-btn"
                onClick={() => void handleCopy("owner", ownerFullUrl)}
                aria-label={
                  copyState?.target === "owner" && copyState.ok
                    ? "Private link copied"
                    : "Copy private link"
                }
                title={
                  copyState?.target === "owner" && copyState.ok
                    ? "Copied"
                    : "Copy link"
                }
              >
                {copyState?.target === "owner" && copyState.ok ? (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2.5" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
              </button>
            </div>
            <p className="private-warning">
              Save this link now — shown only once and cannot be recovered.
            </p>
            <a
              href={ownerHref}
              className="ui-button ui-button--primary ui-button--full"
            >
              Open owner space
            </a>
            <div className="link-actions link-actions--end">
              <button
                type="button"
                className="ui-button ui-button--secondary"
                onClick={() =>
                  handleDownloadTxt(created, publicFullUrl, ownerFullUrl)
                }
              >
                Download .txt backup
              </button>
            </div>
            {copyState?.target === "owner" ? (
              <p
                className={
                  copyState.ok
                    ? "copy-feedback"
                    : "copy-feedback copy-feedback--warn"
                }
                role="status"
              >
                {copyState.text}
              </p>
            ) : null}
          </section>
        </div>
      </div>
    );
  }

  return (
    <form className="field-stack" onSubmit={handleSubmit} noValidate>
      <EditorialEyebrow
        items={["Collection Setup", `Up to ${DEFAULT_MAX_GIFTS} wishes`]}
      />
      <div>
        <h2
          id="create-shell-heading"
          className="display-title display-title--section"
        >
          Create a collection
        </h2>
        <p className="field-hint" style={{ marginTop: 8 }}>
          No accounts needed. You will receive one public gift link to share
          with guests and one private owner link for your keepsake diorama.
        </p>
      </div>

      <hr className="rule-hairline" />

      {formError ? (
        <div className="form-alert" role="alert">
          <p className="form-alert__title">Could not create collection</p>
          <p>{formError}</p>
        </div>
      ) : null}

      <div className="field-group">
        <div className="field-meta-row">
          <label htmlFor="collection-title" className="field-label">
            Your name
          </label>
          <span
            className={[
              "field-counter",
              isOverLimit ? "field-counter--error" : "",
              isNearLimit ? "field-counter--warn" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-live="polite"
          >
            {titleCharCount} / {TITLE_MAX_GRAPHEMES} characters
          </span>
        </div>
        <input
          id="collection-title"
          name="title"
          className={[
            "field-input",
            titleError || isOverLimit ? "field-input--error" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          type="text"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            if (titleError) {
              setTitleError(null);
            }
            if (formError) {
              setFormError(null);
            }
          }}
          placeholder="Your name"
          maxLength={TITLE_MAX_CHARS}
          autoComplete="off"
          required
          disabled={submitting}
          aria-invalid={Boolean(titleError || isOverLimit)}
          aria-describedby={
            titleError
              ? "collection-title-error collection-title-hint"
              : "collection-title-hint"
          }
        />
        {titleError ? (
          <p id="collection-title-error" className="field-error" role="alert">
            {titleError}
          </p>
        ) : null}
        <span id="collection-title-hint" className="field-hint">
          Shown to guests so they know who these wishes are for.
        </span>
      </div>

      <div className="hp-field" aria-hidden="true">
        <label htmlFor="collection-website">Website</label>
        <input
          id="collection-website"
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
        {submitting ? "Creating your keepsake..." : "Create collection"}
      </button>

      <p className="public-owner-hint">
        Already holding an owner link?{" "}
        <Link href="/manage" prefetch={false} className="link-inline">
          Open owner space
        </Link>
        .
      </p>
    </form>
  );
}

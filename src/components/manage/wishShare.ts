export const WISH_CARD_FILENAME = "EVEFOLD-New-Year-Wish.png";
export const WISH_CARD_MIME_TYPE = "image/png";
export const SHARE_ATTRIBUTION_TEXT = "From EVEFOLD";

export type ImageShareTarget = "whatsapp" | "instagram" | "more";

export interface ShareNavigatorLike {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
}

export type ImageShareOutcome =
  | { status: "shared"; message: string }
  | { status: "cancelled" }
  | { status: "fallback_downloaded"; message: string }
  | { status: "error"; message: string };

export interface ExecuteImageShareDeps {
  navigator?: ShareNavigatorLike | null;
  downloadBlob: (blob: Blob, filename: string) => void;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

function safeCanShare(
  nav: ShareNavigatorLike,
  data: ShareData,
): boolean {
  if (typeof nav.canShare !== "function") {
    return false;
  }
  try {
    return Boolean(nav.canShare(data));
  } catch {
    return false;
  }
}

export function createWishCardFile(blob: Blob): File {
  return new File([blob], WISH_CARD_FILENAME, {
    type: WISH_CARD_MIME_TYPE,
  });
}

export function getImageShareSupport(
  nav: ShareNavigatorLike | null | undefined,
  file: File,
): "with_text" | "file_only" | "unsupported" {
  if (!nav || typeof nav.share !== "function") {
    return "unsupported";
  }
  if (
    safeCanShare(nav, {
      files: [file],
      text: SHARE_ATTRIBUTION_TEXT,
    })
  ) {
    return "with_text";
  }
  if (safeCanShare(nav, { files: [file] })) {
    return "file_only";
  }
  return "unsupported";
}

function getSharedMessage(target: ImageShareTarget): string {
  switch (target) {
    case "whatsapp":
      return "Share sheet opened — choose WhatsApp to send the card.";
    case "instagram":
      return "Share sheet opened — choose Instagram to share the card.";
    case "more":
      return "Share sheet opened with your wish card.";
  }
}

function getFallbackMessage(
  target: ImageShareTarget,
  shareAttemptFailed: boolean,
): string {
  if (shareAttemptFailed) {
    switch (target) {
      case "whatsapp":
        return `Could not open image sharing here. Saved ${WISH_CARD_FILENAME} — attach it manually in WhatsApp.`;
      case "instagram":
        return `Could not open image sharing here. Saved ${WISH_CARD_FILENAME} — upload it manually in Instagram.`;
      case "more":
        return `Could not open image sharing here. Saved ${WISH_CARD_FILENAME} so you can share it manually.`;
    }
  }

  switch (target) {
    case "whatsapp":
      return `This browser cannot attach images to WhatsApp directly. Saved ${WISH_CARD_FILENAME} — attach it manually in WhatsApp.`;
    case "instagram":
      return `This browser cannot attach images to Instagram directly. Saved ${WISH_CARD_FILENAME} — upload it manually in Instagram.`;
    case "more":
      return `This browser does not support sharing image files directly. Saved ${WISH_CARD_FILENAME} so you can share it manually.`;
  }
}

export async function executeWishImageShare(
  target: ImageShareTarget,
  file: File,
  blob: Blob,
  deps: ExecuteImageShareDeps,
): Promise<ImageShareOutcome> {
  const nav = deps.navigator ?? null;
  const support = getImageShareSupport(nav, file);
  let shareAttemptFailed = false;

  if (support !== "unsupported" && nav && typeof nav.share === "function") {
    const payload: ShareData =
      support === "with_text"
        ? { files: [file], text: SHARE_ATTRIBUTION_TEXT }
        : { files: [file] };

    try {
      await nav.share(payload);
      return {
        status: "shared",
        message: getSharedMessage(target),
      };
    } catch (err) {
      if (isAbortError(err)) {
        return { status: "cancelled" };
      }
      shareAttemptFailed = true;
    }
  }

  try {
    deps.downloadBlob(blob, WISH_CARD_FILENAME);
    return {
      status: "fallback_downloaded",
      message: getFallbackMessage(target, shareAttemptFailed),
    };
  } catch {
    return {
      status: "error",
      message:
        "Direct image sharing is unavailable and the card could not be saved. Please try Download screenshot.",
    };
  }
}

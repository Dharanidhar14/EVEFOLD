"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WinterShell } from "@/components/ui/WinterShell";
import { ParticleRays } from "@/components/public/ParticleRays";
import type {
  ApiErrorPayload,
  OpenGiftResponseDto,
  OwnerCollectionResponseDto,
  OwnerCollectionSummaryDto,
  OwnerGiftItemDto,
  UpdateGiftPlacementConflictDto,
  UpdateGiftPlacementResponseDto,
} from "@/lib/api-types";
import {
  GLOBAL_UNLOCK_AT_ISO,
  ROTATION_Y_MAX,
  ROTATION_Y_MIN,
} from "@/lib/constants";
import { GIFT_PALETTE_META } from "@/lib/palette";
import { DioramaLoader } from "./DioramaLoader";
import type { DioramaHoverInfo } from "./diorama/types";
import { ManageOwnerShell } from "./ManageOwnerShell";
import { OwnerSettingsDrawer } from "./OwnerSettingsDrawer";
import { WishRevealModal, type RevealedGiftData } from "./WishRevealModal";
import "./manage.css";

const SEEN_STORAGE_KEY = "ny_seen_gifts_v1";
const SEEN_MAX_IDS = 500;
const UNDO_MAX_STEPS = 10;
const DEBOUNCE_MS = 300;
const ROTATION_STEP_RAD = Math.PI / 12; // 15 degrees
const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type AuthState = "checking" | "unauthenticated" | "authenticated" | "archived";

interface UndoEntry {
  giftId: string;
  posX: number;
  posZ: number;
  rotationY: number;
}

interface PlacementPayload {
  giftId: string;
  posX: number;
  posZ: number;
  rotationY: number;
  expectedVersion: number;
}

interface PendingCommit {
  timerId: number | null;
  payload: PlacementPayload;
  rollbackSnapshot: OwnerGiftItemDto;
}

interface LockedNotice {
  senderName: string;
  nonce: number;
}

interface ToastMessage {
  id: number;
  text: string;
  tone: "info" | "error";
}

function loadSeenGiftIds(): Set<string> {
  if (typeof window === "undefined") {
    return new Set();
  }
  try {
    const raw = window.localStorage.getItem(SEEN_STORAGE_KEY);
    if (!raw) {
      return new Set();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    const valid: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && UUID_V4_REGEX.test(item)) {
        valid.push(item.toLowerCase());
      }
    }
    return new Set(valid.slice(-SEEN_MAX_IDS));
  } catch {
    return new Set();
  }
}

function saveSeenGiftIds(ids: ReadonlySet<string>): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const validated: string[] = [];
    for (const id of ids) {
      if (UUID_V4_REGEX.test(id)) {
        validated.push(id.toLowerCase());
      }
    }
    const capped = validated.slice(-SEEN_MAX_IDS);
    window.localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(capped));
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

function wrapRotationY(rad: number): number {
  const twoPi = Math.PI * 2;
  let wrapped = (((rad + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI;
  if (wrapped < ROTATION_Y_MIN) {
    wrapped = ROTATION_Y_MIN;
  }
  if (wrapped > ROTATION_Y_MAX) {
    wrapped = ROTATION_Y_MAX;
  }
  return Math.round(wrapped * 1_000_000) / 1_000_000;
}

function formatCountdown(remainingMs: number): string {
  const clamped = Math.max(0, Math.floor(remainingMs / 1000));
  const days = Math.floor(clamped / 86400);
  const hours = Math.floor((clamped % 86400) / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(days)}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
}

function decodeFragmentToken(rawHash: string): string {
  const trimmed = rawHash.startsWith("#") ? rawHash.slice(1).trim() : rawHash.trim();
  if (!trimmed) {
    return "";
  }
  try {
    return decodeURIComponent(trimmed).trim();
  } catch {
    return trimmed;
  }
}

async function safeReadJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export function ManageClient() {
  const [authState, setAuthState] = useState<AuthState>("checking");
  const authStateRef = useRef<AuthState>("checking");
  authStateRef.current = authState;
  const [authError, setAuthError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<string | null>(null);

  const [collection, setCollection] = useState<OwnerCollectionSummaryDto | null>(null);
  const [gifts, setGifts] = useState<OwnerGiftItemDto[]>([]);
  const giftsRef = useRef<OwnerGiftItemDto[]>([]);
  giftsRef.current = gifts;

  const [seenGiftIds, setSeenGiftIds] = useState<Set<string>>(() => new Set());
  const seenHydratedRef = useRef(false);

  const [viewMode, setViewMode] = useState<"3d" | "2d">("3d");
  const [webglUnavailable, setWebglUnavailable] = useState<
    "missing" | "context_lost" | null
  >(null);

  const [hoverInfo, setHoverInfo] = useState<DioramaHoverInfo | null>(null);
  const [selectedGiftId, setSelectedGiftId] = useState<string | null>(null);
  const [openedGiftId, setOpenedGiftId] = useState<string | null>(null);
  const [lockedPulseGiftId, setLockedPulseGiftId] = useState<string | null>(null);
  const [lockedPulseNonce, setLockedPulseNonce] = useState(0);
  const [lockedNotice, setLockedNotice] = useState<LockedNotice | null>(null);
  const [revealedGift, setRevealedGift] = useState<RevealedGiftData | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastIdRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const lockedTimerRef = useRef<number | null>(null);

  const [undoCount, setUndoCount] = useState(0);
  const undoStackRef = useRef<UndoEntry[]>([]);

  const pendingCommitsRef = useRef<Map<string, PendingCommit>>(new Map());
  const inFlightGiftsRef = useRef<Set<string>>(new Set());
  const queuedCommitsRef = useRef<Map<string, PendingCommit>>(new Map());
  const openingGiftsRef = useRef<Set<string>>(new Set());

  const serverOffsetMsRef = useRef(0);
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    Math.max(0, Date.parse(GLOBAL_UNLOCK_AT_ISO) - Date.now()),
  );
  const unlockRetryCountRef = useRef(0);
  const unlockTimerRef = useRef<number | null>(null);
  const bootstrappedRef = useRef(false);

  const syncServerNow = useCallback((serverNowIso: string | undefined) => {
    if (!serverNowIso) {
      return;
    }
    const parsed = Date.parse(serverNowIso);
    if (!Number.isNaN(parsed)) {
      serverOffsetMsRef.current = parsed - Date.now();
    }
  }, []);

  const showToast = useCallback(
    (text: string, tone: "info" | "error" = "info") => {
      const nextId = toastIdRef.current + 1;
      toastIdRef.current = nextId;
      setToast({ id: nextId, text, tone });
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToast((prev) => (prev && prev.id === nextId ? null : prev));
        toastTimerRef.current = null;
      }, 4200);
    },
    [],
  );

  const clearPendingForSessionEnd = useCallback(() => {
    for (const pending of pendingCommitsRef.current.values()) {
      if (pending.timerId !== null) {
        window.clearTimeout(pending.timerId);
      }
    }
    pendingCommitsRef.current.clear();
    queuedCommitsRef.current.clear();
    inFlightGiftsRef.current.clear();
    undoStackRef.current = [];
    setUndoCount(0);
    if (unlockTimerRef.current !== null) {
      window.clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = null;
    }
    if (lockedTimerRef.current !== null) {
      window.clearTimeout(lockedTimerRef.current);
      lockedTimerRef.current = null;
    }
  }, []);

  const transitionSignedOut = useCallback(
    (errorMessage: string | null = null, statusMessage: string | null = null) => {
      clearPendingForSessionEnd();
      setCollection(null);
      setGifts([]);
      setHoverInfo(null);
      setSelectedGiftId(null);
      setOpenedGiftId(null);
      setRevealedGift(null);
      setLockedNotice(null);
      setSettingsOpen(false);
      setAuthError(errorMessage);
      setAuthStatus(statusMessage);
      setAuthState("unauthenticated");
    },
    [clearPendingForSessionEnd],
  );

  const transitionArchived = useCallback(() => {
    clearPendingForSessionEnd();
    setCollection(null);
    setGifts([]);
    setHoverInfo(null);
    setSelectedGiftId(null);
    setOpenedGiftId(null);
    setRevealedGift(null);
    setLockedNotice(null);
    setSettingsOpen(false);
    setAuthError(null);
    setAuthStatus(null);
    setAuthState("archived");
  }, [clearPendingForSessionEnd]);

  const loadCollection = useCallback(
    async (options?: { silent401?: boolean }): Promise<boolean> => {
      try {
        const response = await fetch("/api/owner/collection", {
          method: "GET",
          cache: "no-store",
        });

        if (response.status === 401) {
          if (options?.silent401) {
            transitionSignedOut(null, null);
          } else {
            transitionSignedOut(
              "Your session expired. Open your private owner link again.",
              null,
            );
          }
          return false;
        }

        if (!response.ok) {
          const err = await safeReadJson<ApiErrorPayload>(response);
          if (err?.error.serverNow) {
            syncServerNow(err.error.serverNow);
          }
          if (authStateRef.current === "checking") {
            transitionSignedOut(
              err?.error.message ??
                "Could not reach your collection right now. Try refreshing.",
              null,
            );
          } else {
            showToast(
              err?.error.message ?? "Could not refresh collection status.",
              "error",
            );
          }
          return false;
        }

        const data = (await response.json()) as OwnerCollectionResponseDto;
        syncServerNow(data.collection.serverNow);
        setCollection(data.collection);
        setGifts(data.gifts);
        setAuthError(null);
        setAuthStatus(null);
        setAuthState("authenticated");
        const unlockMs = Date.parse(
          data.collection.unlockAt || GLOBAL_UNLOCK_AT_ISO,
        );
        if (!Number.isNaN(unlockMs)) {
          setRemainingMs(
            Math.max(0, unlockMs - (Date.now() + serverOffsetMsRef.current)),
          );
        }
        return true;
      } catch {
        if (authStateRef.current === "checking") {
          transitionSignedOut(
            "Network error while opening your owner space. Please retry.",
            null,
          );
        } else {
          showToast("Network error while refreshing collection.", "error");
        }
        return false;
      }
    },
    [showToast, syncServerNow, transitionSignedOut],
  );

  // Hydrate seen UUIDv4 gift IDs once on mount.
  useEffect(() => {
    if (seenHydratedRef.current) {
      return;
    }
    seenHydratedRef.current = true;
    setSeenGiftIds(loadSeenGiftIds());
  }, []);

  // One-shot capability fragment exchange / session probe on mount.
  useEffect(() => {
    if (bootstrappedRef.current) {
      return;
    }
    bootstrappedRef.current = true;

    const rawHash = window.location.hash;
    const hasHash = rawHash.length > 0;
    const token = hasHash ? decodeFragmentToken(rawHash) : "";

    // Scrub URL fragment immediately BEFORE any async work or rendering.
    if (hasHash) {
      window.history.replaceState(null, "", "/manage");
    }

    const bootstrap = async () => {
      if (token.length > 0) {
        try {
          const response = await fetch("/api/owner/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
          });

          if (!response.ok) {
            const err = await safeReadJson<ApiErrorPayload>(response);
            if (err?.error.serverNow) {
              syncServerNow(err.error.serverNow);
            }
            const msg =
              response.status === 401 || response.status === 400
                ? "This private owner link is invalid or has been rotated."
                : response.status === 429
                  ? err?.error.message ??
                    "Too many sign-in attempts. Please wait a moment and retry."
                  : err?.error.message ??
                    "Could not verify your private owner link.";
            transitionSignedOut(msg, null);
            return;
          }

          const sessionData = await safeReadJson<{ serverNow?: string }>(response);
          syncServerNow(sessionData?.serverNow);
          await loadCollection({ silent401: false });
          return;
        } catch {
          transitionSignedOut(
            "Network error while verifying your private owner link.",
            null,
          );
          return;
        }
      }

      await loadCollection({ silent401: true });
    };

    void bootstrap();
  }, [loadCollection, syncServerNow, transitionSignedOut]);

  // Cleanup timers on unmount.
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (lockedTimerRef.current !== null) {
        window.clearTimeout(lockedTimerRef.current);
      }
      if (unlockTimerRef.current !== null) {
        window.clearTimeout(unlockTimerRef.current);
      }
      for (const pending of pendingCommitsRef.current.values()) {
        if (pending.timerId !== null) {
          window.clearTimeout(pending.timerId);
        }
      }
    };
  }, []);

  // Server-synced countdown tick (display only — NEVER unlocks locally).
  useEffect(() => {
    if (authState !== "authenticated" || !collection) {
      return;
    }
    if (collection.isUnlocked) {
      setRemainingMs(0);
      unlockRetryCountRef.current = 0;
      if (unlockTimerRef.current !== null) {
        window.clearTimeout(unlockTimerRef.current);
        unlockTimerRef.current = null;
      }
      return;
    }

    const unlockMs = Date.parse(collection.unlockAt || GLOBAL_UNLOCK_AT_ISO);
    if (Number.isNaN(unlockMs)) {
      return;
    }

    const updateRemaining = () => {
      const next = Math.max(
        0,
        unlockMs - (Date.now() + serverOffsetMsRef.current),
      );
      setRemainingMs(next);

      if (
        next <= 0 &&
        unlockTimerRef.current === null &&
        unlockRetryCountRef.current < 4
      ) {
        const isInitial = unlockRetryCountRef.current === 0;
        const delayMs = isInitial
          ? Math.floor(Math.random() * 1500)
          : 5000 + Math.floor(Math.random() * 1500);
        unlockRetryCountRef.current += 1;
        unlockTimerRef.current = window.setTimeout(() => {
          unlockTimerRef.current = null;
          void loadCollection({ silent401: false });
        }, delayMs);
      }
    };

    updateRemaining();
    const intervalId = window.setInterval(updateRemaining, 1000);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [authState, collection, loadCollection]);

  const rollbackGift = useCallback((snapshot: OwnerGiftItemDto) => {
    setGifts((prev) =>
      prev.map((item) => (item.id === snapshot.id ? snapshot : item)),
    );
  }, []);

  const dispatchPlacementPatch = useCallback(
    async (
      commit: PendingCommit,
      options?: { keepalive?: boolean },
    ): Promise<void> => {
      const { payload, rollbackSnapshot } = commit;
      const { giftId } = payload;

      inFlightGiftsRef.current.add(giftId);
      try {
        const response = await fetch(
          `/api/owner/gifts/${encodeURIComponent(giftId)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              posX: payload.posX,
              posZ: payload.posZ,
              rotationY: payload.rotationY,
              expectedVersion: payload.expectedVersion,
            }),
            keepalive: Boolean(options?.keepalive),
          },
        );

        if (response.status === 401) {
          transitionSignedOut(
            "Your session expired. Open your private owner link again.",
            null,
          );
          return;
        }

        if (response.status === 409) {
          queuedCommitsRef.current.delete(giftId);
          const conflict =
            await safeReadJson<UpdateGiftPlacementConflictDto>(response);
          if (conflict?.current) {
            syncServerNow(conflict.error?.serverNow);
            setGifts((prev) =>
              prev.map((item) =>
                item.id === conflict.current.id
                  ? {
                      ...item,
                      posX: conflict.current.posX,
                      posZ: conflict.current.posZ,
                      rotationY: conflict.current.rotationY,
                      version: conflict.current.version,
                    }
                  : item,
              ),
            );
          } else {
            rollbackGift(rollbackSnapshot);
          }
          showToast("Position updated elsewhere — reverted.", "error");
          return;
        }

        if (!response.ok) {
          queuedCommitsRef.current.delete(giftId);
          const err = await safeReadJson<ApiErrorPayload>(response);
          if (err?.error.serverNow) {
            syncServerNow(err.error.serverNow);
          }
          rollbackGift(rollbackSnapshot);
          showToast(
            err?.error.message ?? "Could not save gift position — reverted.",
            "error",
          );
          return;
        }

        const updated =
          await safeReadJson<UpdateGiftPlacementResponseDto>(response);
        if (updated?.gift) {
          syncServerNow(updated.serverNow);
          setGifts((prev) =>
            prev.map((item) =>
              item.id === updated.gift.id
                ? {
                    ...item,
                    posX: updated.gift.posX,
                    posZ: updated.gift.posZ,
                    rotationY: updated.gift.rotationY,
                    version: updated.gift.version,
                  }
                : item,
            ),
          );

          const queued = queuedCommitsRef.current.get(giftId);
          if (queued) {
            queuedCommitsRef.current.delete(giftId);
            const nextCommit: PendingCommit = {
              ...queued,
              payload: {
                ...queued.payload,
                expectedVersion: updated.gift.version,
              },
              rollbackSnapshot: {
                ...queued.rollbackSnapshot,
                posX: updated.gift.posX,
                posZ: updated.gift.posZ,
                rotationY: updated.gift.rotationY,
                version: updated.gift.version,
              },
            };
            inFlightGiftsRef.current.delete(giftId);
            await dispatchPlacementPatch(nextCommit, options);
            return;
          }
        }
      } catch {
        queuedCommitsRef.current.delete(giftId);
        rollbackGift(rollbackSnapshot);
        showToast("Network error saving gift position — reverted.", "error");
      } finally {
        inFlightGiftsRef.current.delete(giftId);
      }
    },
    [rollbackGift, showToast, syncServerNow, transitionSignedOut],
  );

  const schedulePlacementCommit = useCallback(
    (
      giftId: string,
      nextPosX: number,
      nextPosZ: number,
      nextRotationY: number,
      expectedVersion: number,
      recordUndo: boolean,
    ) => {
      const current = giftsRef.current.find((item) => item.id === giftId);
      if (!current) {
        return;
      }

      const clampedRotation = wrapRotationY(nextRotationY);
      const isNoOp =
        Math.abs(current.posX - nextPosX) < 1e-5 &&
        Math.abs(current.posZ - nextPosZ) < 1e-5 &&
        Math.abs(current.rotationY - clampedRotation) < 1e-5;
      if (isNoOp) {
        return;
      }

      if (recordUndo) {
        const snapshot: UndoEntry = {
          giftId,
          posX: current.posX,
          posZ: current.posZ,
          rotationY: current.rotationY,
        };
        undoStackRef.current = [...undoStackRef.current, snapshot].slice(
          -UNDO_MAX_STEPS,
        );
        setUndoCount(undoStackRef.current.length);
      }

      // Optimistic state update.
      setGifts((prev) =>
        prev.map((item) =>
          item.id === giftId
            ? {
                ...item,
                posX: nextPosX,
                posZ: nextPosZ,
                rotationY: clampedRotation,
              }
            : item,
        ),
      );

      const existing = pendingCommitsRef.current.get(giftId);
      if (existing && existing.timerId !== null) {
        window.clearTimeout(existing.timerId);
      }

      const rollbackSnapshot = existing ? existing.rollbackSnapshot : current;
      const versionToUse = existing
        ? existing.payload.expectedVersion
        : expectedVersion;

      const payload: PlacementPayload = {
        giftId,
        posX: nextPosX,
        posZ: nextPosZ,
        rotationY: clampedRotation,
        expectedVersion: versionToUse,
      };

      const commit: PendingCommit = {
        timerId: null,
        payload,
        rollbackSnapshot,
      };

      commit.timerId = window.setTimeout(() => {
        pendingCommitsRef.current.delete(giftId);
        if (inFlightGiftsRef.current.has(giftId)) {
          queuedCommitsRef.current.set(giftId, {
            ...commit,
            timerId: null,
          });
          return;
        }
        void dispatchPlacementPatch(commit);
      }, DEBOUNCE_MS);

      pendingCommitsRef.current.set(giftId, commit);
    },
    [dispatchPlacementPatch],
  );

  // Flush debounced placement patches with keepalive when tab hides / unloads.
  useEffect(() => {
    const flushPendingWithKeepalive = () => {
      if (pendingCommitsRef.current.size === 0) {
        return;
      }
      const entries = Array.from(pendingCommitsRef.current.values());
      pendingCommitsRef.current.clear();
      for (const entry of entries) {
        if (entry.timerId !== null) {
          window.clearTimeout(entry.timerId);
        }
        if (inFlightGiftsRef.current.has(entry.payload.giftId)) {
          queuedCommitsRef.current.set(entry.payload.giftId, {
            ...entry,
            timerId: null,
          });
          continue;
        }
        void dispatchPlacementPatch(
          { ...entry, timerId: null },
          { keepalive: true },
        );
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushPendingWithKeepalive();
      }
    };

    window.addEventListener("pagehide", flushPendingWithKeepalive);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", flushPendingWithKeepalive);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [dispatchPlacementPatch]);

  const handleGiftMoveCommit = useCallback(
    (commit: {
      giftId: string;
      posX: number;
      posZ: number;
      rotationY: number;
      expectedVersion: number;
    }) => {
      schedulePlacementCommit(
        commit.giftId,
        commit.posX,
        commit.posZ,
        commit.rotationY,
        commit.expectedVersion,
        true,
      );
    },
    [schedulePlacementCommit],
  );

  const handleRotateSelected = useCallback(
    (deltaRad: number) => {
      if (!selectedGiftId) {
        return;
      }
      const gift = giftsRef.current.find((item) => item.id === selectedGiftId);
      if (!gift) {
        return;
      }
      const nextRot = wrapRotationY(gift.rotationY + deltaRad);
      schedulePlacementCommit(
        gift.id,
        gift.posX,
        gift.posZ,
        nextRot,
        gift.version,
        true,
      );
    },
    [schedulePlacementCommit, selectedGiftId],
  );

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) {
      return;
    }
    const last = stack[stack.length - 1];
    if (!last) {
      return;
    }
    undoStackRef.current = stack.slice(0, -1);
    setUndoCount(undoStackRef.current.length);

    const current = giftsRef.current.find((item) => item.id === last.giftId);
    if (!current) {
      return;
    }
    schedulePlacementCommit(
      last.giftId,
      last.posX,
      last.posZ,
      last.rotationY,
      current.version,
      false,
    );
  }, [schedulePlacementCommit]);

  const handleGiftsSeen = useCallback((ids: string[]) => {
    if (ids.length === 0) {
      return;
    }
    setSeenGiftIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const rawId of ids) {
        if (typeof rawId === "string" && UUID_V4_REGEX.test(rawId)) {
          const normalized = rawId.toLowerCase();
          if (!next.has(normalized)) {
            next.add(normalized);
            changed = true;
          }
        }
      }
      if (!changed) {
        return prev;
      }
      const capped = new Set(Array.from(next).slice(-SEEN_MAX_IDS));
      saveSeenGiftIds(capped);
      return capped;
    });
  }, []);

  const handleGiftClick = useCallback(
    async (gift: OwnerGiftItemDto) => {
      if (openingGiftsRef.current.has(gift.id)) {
        return;
      }
      openingGiftsRef.current.add(gift.id);
      try {
        const response = await fetch(
          `/api/owner/gifts/${encodeURIComponent(gift.id)}/open`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          },
        );

        if (response.status === 401) {
          transitionSignedOut(
            "Your session expired. Open your private owner link again.",
            null,
          );
          return;
        }

        if (response.status === 423) {
          const err = await safeReadJson<ApiErrorPayload>(response);
          if (err?.error.serverNow) {
            syncServerNow(err.error.serverNow);
          }
          setLockedPulseGiftId(gift.id);
          setLockedPulseNonce((n) => n + 1);
          setLockedNotice((prev) => ({
            senderName: gift.senderName,
            nonce: (prev?.nonce ?? 0) + 1,
          }));
          if (lockedTimerRef.current !== null) {
            window.clearTimeout(lockedTimerRef.current);
          }
          lockedTimerRef.current = window.setTimeout(() => {
            setLockedNotice(null);
            lockedTimerRef.current = null;
          }, 5200);
          return;
        }

        if (!response.ok) {
          const err = await safeReadJson<ApiErrorPayload>(response);
          if (err?.error.serverNow) {
            syncServerNow(err.error.serverNow);
          }
          showToast(
            err?.error.message ?? "Could not open this gift right now.",
            "error",
          );
          return;
        }

        const data = (await response.json()) as OpenGiftResponseDto;
        syncServerNow(data.serverNow);
        setLockedNotice(null);
        setHoverInfo(null);
        setCollection((prev) => (prev ? { ...prev, isUnlocked: true } : prev));
        setGifts((prev) =>
          prev.map((item) =>
            item.id === data.gift.id
              ? { ...item, openedAt: data.gift.openedAt }
              : item,
          ),
        );
        setOpenedGiftId(data.gift.id);
        setRevealedGift({
          id: data.gift.id,
          colorKey: data.gift.colorKey,
          senderName: data.gift.senderName,
          wishText: data.gift.wishText,
          openedAt: data.gift.openedAt,
          createdAt: data.gift.createdAt,
        });
      } catch {
        showToast("Network error while opening this gift.", "error");
      } finally {
        openingGiftsRef.current.delete(gift.id);
      }
    },
    [showToast, syncServerNow, transitionSignedOut],
  );

  const handleWebGLUnavailable = useCallback(
    (reason: "missing" | "context_lost") => {
      setWebglUnavailable(reason);
      setViewMode("2d");
      setHoverInfo(null);
      showToast(
        reason === "missing"
          ? "WebGL is unavailable here — switched to the 2D keepsake gallery."
          : "3D view was paused by the device — switched to the 2D gallery.",
      );
    },
    [showToast],
  );

  // Keyboard shortcuts: Cmd/Ctrl+Z undo, Q/E/Arrows rotate selected gift, Escape deselect.
  useEffect(() => {
    if (authState !== "authenticated" || settingsOpen || revealedGift) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === "z"
      ) {
        if (undoStackRef.current.length > 0) {
          event.preventDefault();
          handleUndo();
        }
        return;
      }

      if (!selectedGiftId || viewMode !== "3d") {
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setSelectedGiftId(null);
        return;
      }

      const key = event.key.toLowerCase();
      if (key === "q" || event.key === "ArrowLeft") {
        event.preventDefault();
        handleRotateSelected(-ROTATION_STEP_RAD);
      } else if (key === "e" || event.key === "ArrowRight") {
        event.preventDefault();
        handleRotateSelected(ROTATION_STEP_RAD);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    authState,
    handleRotateSelected,
    handleUndo,
    revealedGift,
    selectedGiftId,
    settingsOpen,
    viewMode,
  ]);

  const selectedGift = useMemo(
    () =>
      selectedGiftId
        ? gifts.find((item) => item.id === selectedGiftId) ?? null
        : null,
    [gifts, selectedGiftId],
  );

  const countdownLabel = useMemo(
    () => formatCountdown(remainingMs),
    [remainingMs],
  );

  // Clamp floating hover tag cleanly inside viewport.
  const hoverStyle = useMemo<React.CSSProperties | null>(() => {
    if (!hoverInfo || typeof window === "undefined") {
      return null;
    }
    const tagWidth = 260;
    const tagHeight = 58;
    const pad = 12;
    let left = hoverInfo.screenX + 16;
    let top = hoverInfo.screenY + 16;
    if (left + tagWidth + pad > window.innerWidth) {
      left = hoverInfo.screenX - tagWidth - 16;
    }
    if (top + tagHeight + pad > window.innerHeight) {
      top = hoverInfo.screenY - tagHeight - 16;
    }
    left = Math.max(pad, Math.min(left, window.innerWidth - tagWidth - pad));
    top = Math.max(pad, Math.min(top, window.innerHeight - tagHeight - pad));
    return { left, top };
  }, [hoverInfo]);

  if (authState === "checking") {
    return (
      <WinterShell
        className="shell--home-rays shell--loading-violet"
        headerRight={
          <span className="shell-header-note">Private · Checking Session</span>
        }
      >
        <section
          className="stationery-card stationery-card--narrow status-state-card"
          role="status"
          aria-live="polite"
        >
          <div className="manage-loading-rule" aria-hidden="true" />
          <h1 className="display-title display-title--section status-state-title">
            Opening your private space
          </h1>
          <p className="status-state-message">
            Checking your owner session before loading any collection details.
          </p>
        </section>
      </WinterShell>
    );
  }

  const raysBackground = (
    <div className="particle-rays-layer" aria-hidden="true">
      <ParticleRays
        color="#a855f7"
        particleColor="#6a00cd"
        intensity={0.68}
        spread={2.05}
        length={0.95}
        originX={0.5}
        angle={0}
        rayCount={12}
        particleCount={16500}
        particleSize={1}
        speed={1}
        sparkle={1}
        hoverRadius={0.16}
        rippleStrength={1}
        rippleSpeed={1}
        intro={true}
        introDuration={1.4}
        lightMode={false}
      />
    </div>
  );

  if (authState === "archived") {
    return (
      <WinterShell
        className="shell--home-rays"
        background={raysBackground}
        headerRight={
          <span className="shell-header-note">Private · Archived</span>
        }
      >
        <ManageOwnerShell archived />
      </WinterShell>
    );
  }

  if (authState === "unauthenticated" || !collection) {
    return (
      <WinterShell
        className="shell--home-rays"
        background={raysBackground}
        headerRight={
          <span className="shell-header-note">Private · Not Signed In</span>
        }
      >
        <ManageOwnerShell
          errorMessage={authError}
          statusMessage={authStatus}
        />
      </WinterShell>
    );
  }

  const showGallery = viewMode === "2d" || webglUnavailable !== null;
  const giftCountLabel =
    gifts.length === 1 ? "1 gift" : `${gifts.length} gifts`;

  return (
    <div
      className={
        showGallery ? "manage-stage manage-stage--gallery" : "manage-stage"
      }
    >
      {showGallery ? (
        <div className="particle-rays-layer" aria-hidden="true">
          <ParticleRays
            color="#a855f7"
            particleColor="#6a00cd"
            intensity={0.68}
            spread={2.05}
            length={0.95}
            originX={0.5}
            angle={0}
            rayCount={12}
            particleCount={16500}
            particleSize={1}
            speed={1}
            sparkle={1}
            hoverRadius={0.16}
            rippleStrength={1}
            rippleSpeed={1}
            intro={true}
            introDuration={1.4}
            lightMode={false}
          />
        </div>
      ) : null}

      {/* Top Perimeter Chrome */}
      <header
        className={
          showGallery ? "manage-topbar manage-topbar--gallery" : "manage-topbar"
        }
      >
        <div className="manage-brand-card">
          <div className="manage-brand-row">
            <span className="shell-brand-seal" aria-hidden="true" />
            <h1 className="manage-brand-title">{collection.title}</h1>
          </div>
          <div className="manage-brand-meta">
            <span>{giftCountLabel}</span>
            <span className="manage-meta-sep" aria-hidden="true">
              ·
            </span>
            {collection.isUnlocked ? (
              <span className="manage-status-unlocked">Unlocked</span>
            ) : (
              <span>Unlocks in {countdownLabel}</span>
            )}
            {!collection.acceptingGifts ? (
              <>
                <span className="manage-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="manage-status-paused">Paused</span>
              </>
            ) : null}
          </div>
        </div>

        <nav className="manage-topbar-actions" aria-label="Owner controls">
          {undoCount > 0 && !showGallery && !selectedGift ? (
            <button
              type="button"
              className="manage-chip-btn"
              onClick={handleUndo}
              title="Undo last gift move (Ctrl/Cmd+Z)"
            >
              Undo
            </button>
          ) : null}

          <div
            className="manage-view-toggle"
            data-mode={showGallery ? "2d" : "3d"}
            role="group"
            aria-label="View mode"
          >
            <span
              className="manage-view-toggle__thumb"
              aria-hidden="true"
            />
            <button
              type="button"
              className={
                !showGallery
                  ? "manage-view-toggle__btn manage-view-toggle__btn--active"
                  : "manage-view-toggle__btn"
              }
              aria-pressed={!showGallery}
              disabled={webglUnavailable !== null}
              onClick={() => {
                setHoverInfo(null);
                setViewMode("3d");
              }}
            >
              3D
            </button>
            <button
              type="button"
              className={
                showGallery
                  ? "manage-view-toggle__btn manage-view-toggle__btn--active"
                  : "manage-view-toggle__btn"
              }
              aria-pressed={showGallery}
              onClick={() => {
                setHoverInfo(null);
                setViewMode("2d");
              }}
            >
              2D
            </button>
          </div>

          <button
            type="button"
            className="manage-settings-circle"
            aria-label="Open settings"
            title="Settings"
            onClick={() => {
              setHoverInfo(null);
              setSettingsOpen(true);
            }}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
        </nav>
      </header>

      {/* Main Content: 3D Full-Bleed Diorama OR 2D Accessible Gallery */}
      {showGallery ? (
        <main className="manage-gallery" aria-label="Gifts gallery">
          <div className="manage-gallery__header">
            <h2 className="display-title display-title--section">
              Keepsake gift gallery
            </h2>
            <p className="lead-copy manage-gallery__notice">
              {webglUnavailable === "missing"
                ? "This browser or device does not support WebGL, so your gifts are shown in the accessible 2D stationery gallery."
                : webglUnavailable === "context_lost"
                  ? "The 3D graphics context was interrupted, so your gifts are shown here so every wish stays reachable."
                  : collection.isUnlocked
                    ? "Select any gift below to unwrap and read its New Year wish."
                    : "Gifts remain sealed until January 1, 2027 at 12:00 AM IST. You can see each sender's name on the tag beforehand."}
            </p>
          </div>

          {gifts.length === 0 ? (
            <div className="manage-gallery__empty">
              <p className="manage-empty-overlay__title">
                No gifts have arrived yet
              </p>
              <p className="manage-empty-overlay__copy">
                Share your public link from Settings to invite friends and
                family to seal wishes.
              </p>
              <button
                type="button"
                className="ui-button ui-button--secondary"
                onClick={() => setSettingsOpen(true)}
              >
                Open Settings &amp; Share Link
              </button>
            </div>
          ) : (
            <div className="manage-gallery__grid">
              {gifts.map((gift) => {
                const meta = GIFT_PALETTE_META[gift.colorKey];
                const isOpened = Boolean(gift.openedAt);
                const statusLabel = !collection.isUnlocked
                  ? "Sealed"
                  : isOpened
                    ? "Opened"
                    : "Ready";
                return (
                  <button
                    key={gift.id}
                    type="button"
                    className="manage-gallery-card"
                    style={
                      {
                        "--card-box-color": meta.box,
                      } as React.CSSProperties
                    }
                    onClick={() => void handleGiftClick(gift)}
                  >
                    <div className="manage-gallery-card__top">
                      <span className="manage-gallery-card__color">
                        {meta.label}
                      </span>
                      <span
                        className={
                          isOpened
                            ? "manage-gallery-card__status manage-gallery-card__status--opened"
                            : "manage-gallery-card__status"
                        }
                      >
                        {statusLabel}
                      </span>
                    </div>
                    <p className="manage-gallery-card__name">
                      {gift.senderName}
                    </p>
                    <span className="manage-gallery-card__cta">
                      {!collection.isUnlocked
                        ? "Sealed until midnight"
                        : isOpened
                          ? "Read wish again"
                          : "Tap to unwrap"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </main>
      ) : (
        <>
          <div className="manage-canvas-host">
            <DioramaLoader
              terrainSeed={collection.terrainSeed}
              gifts={gifts}
              seenGiftIds={seenGiftIds}
              isUnlocked={collection.isUnlocked}
              selectedGiftId={selectedGiftId}
              openedGiftId={openedGiftId}
              lockedPulseGiftId={lockedPulseGiftId}
              lockedPulseNonce={lockedPulseNonce}
              onGiftsSeen={handleGiftsSeen}
              onGiftHover={setHoverInfo}
              onGiftClick={(gift) => void handleGiftClick(gift)}
              onGiftSelect={setSelectedGiftId}
              onGiftMoveCommit={handleGiftMoveCommit}
              onWebGLUnavailable={handleWebGLUnavailable}
            />
          </div>

          {gifts.length === 0 ? (
            <div className="manage-empty-overlay">
              <p className="manage-empty-overlay__title">
                Your snowy clearing is waiting
              </p>
              <p className="manage-empty-overlay__copy">
                Share your public gift link from Settings so wishes appear here
                wrapped in winter paper.
              </p>
              <div>
                <button
                  type="button"
                  className="ui-button ui-button--secondary"
                  onClick={() => setSettingsOpen(true)}
                >
                  Copy public link
                </button>
              </div>
            </div>
          ) : !selectedGift ? (
            <div className="manage-hint-bar" aria-hidden="true">
              Hover for tag · Drag to arrange · Click to{" "}
              {collection.isUnlocked ? "unwrap" : "peek seal"}
            </div>
          ) : null}

          {/* Selection / Rotation / Undo Pill */}
          {selectedGift ? (
            <div
              className="manage-selection-bar"
              role="toolbar"
              aria-label={`Controls for ${selectedGift.senderName}'s gift`}
            >
              <div className="manage-selection-identity">
                <span
                  className="manage-ribbon-dot"
                  aria-hidden="true"
                  style={
                    {
                      backgroundColor:
                        GIFT_PALETTE_META[selectedGift.colorKey].box,
                      "--ribbon-color":
                        GIFT_PALETTE_META[selectedGift.colorKey].ribbon,
                    } as React.CSSProperties
                  }
                />
                <span className="manage-selection-name">
                  {selectedGift.senderName}
                </span>
              </div>

              <button
                type="button"
                className="manage-chip-btn"
                onClick={() => handleRotateSelected(-ROTATION_STEP_RAD)}
                title="Rotate left (Q or Left Arrow)"
              >
                ⟲ Rotate left
              </button>
              <button
                type="button"
                className="manage-chip-btn"
                onClick={() => handleRotateSelected(ROTATION_STEP_RAD)}
                title="Rotate right (E or Right Arrow)"
              >
                ⟳ Rotate right
              </button>

              <span className="manage-selection-divider" aria-hidden="true" />

              <button
                type="button"
                className="manage-chip-btn manage-chip-btn--primary"
                onClick={() => void handleGiftClick(selectedGift)}
              >
                Open
              </button>

              {undoCount > 0 ? (
                <button
                  type="button"
                  className="manage-chip-btn"
                  onClick={handleUndo}
                  title="Undo last move (Ctrl/Cmd+Z)"
                >
                  Undo
                </button>
              ) : null}

              <button
                type="button"
                className="manage-chip-btn"
                onClick={() => setSelectedGiftId(null)}
              >
                Done
              </button>
            </div>
          ) : null}

          {/* Floating Hover Tag */}
          {hoverInfo && hoverStyle && !settingsOpen && !revealedGift ? (
            <div
              className="manage-hover-tag"
              style={hoverStyle}
              role="tooltip"
            >
              <span
                className="manage-ribbon-dot"
                aria-hidden="true"
                style={
                  {
                    backgroundColor: GIFT_PALETTE_META[hoverInfo.colorKey].box,
                    "--ribbon-color":
                      GIFT_PALETTE_META[hoverInfo.colorKey].ribbon,
                  } as React.CSSProperties
                }
              />
              <div className="manage-hover-tag__text">
                <span className="manage-hover-tag__name">
                  {hoverInfo.senderName}
                </span>
                <span className="manage-hover-tag__status">
                  {!collection.isUnlocked
                    ? "Sealed"
                    : hoverInfo.opened
                      ? "Opened"
                      : "Tap to unwrap"}
                </span>
              </div>
            </div>
          ) : null}
        </>
      )}

      {/* Locked Popover & Transient Toast Region */}
      {(lockedNotice || toast) && (
        <div
          className="manage-toast-region"
          aria-live="polite"
          aria-atomic="true"
        >
          {lockedNotice ? (
            <div className="manage-toast manage-locked-card" role="status">
              <div className="manage-locked-card__header">
                <p className="manage-locked-card__title">
                  {lockedNotice.senderName}&apos;s wish is still sealed
                </p>
                <button
                  type="button"
                  className="manage-icon-close"
                  aria-label="Dismiss notice"
                  onClick={() => setLockedNotice(null)}
                >
                  ×
                </button>
              </div>
              <p className="manage-locked-card__sub">
                Opens in{" "}
                <span className="manage-locked-card__countdown">
                  {countdownLabel}
                </span>{" "}
                — January 1, 2027 at 12:00 AM IST.
              </p>
            </div>
          ) : null}

          {toast ? (
            <div
              className={
                toast.tone === "error"
                  ? "manage-toast manage-toast--error"
                  : "manage-toast"
              }
              role={toast.tone === "error" ? "alert" : "status"}
            >
              {toast.text}
            </div>
          ) : null}
        </div>
      )}

      {/* Wish Reveal Modal */}
      <WishRevealModal
        gift={revealedGift}
        onClose={() => {
          setRevealedGift(null);
          setOpenedGiftId(null);
        }}
      />

      {/* Owner Settings Drawer */}
      <OwnerSettingsDrawer
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        collection={collection}
        onCollectionUpdated={(updated) => setCollection(updated)}
        onSignedOut={(message) => transitionSignedOut(null, message ?? null)}
        onDeleted={transitionArchived}
        onServerNow={syncServerNow}
        onNotify={showToast}
      />
    </div>
  );
}

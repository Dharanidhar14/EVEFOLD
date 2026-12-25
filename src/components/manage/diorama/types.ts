import type { OwnerGiftItemDto } from "@/lib/api-types";
import type { GiftColor } from "@/lib/constants";

export interface DioramaHoverInfo {
  giftId: string;
  senderName: string;
  colorKey: GiftColor;
  opened: boolean;
  screenX: number;
  screenY: number;
}

export interface WinterDioramaSceneProps {
  terrainSeed: number;
  gifts: ReadonlyArray<OwnerGiftItemDto>;
  seenGiftIds: ReadonlySet<string>;
  isUnlocked: boolean;
  selectedGiftId: string | null;
  openedGiftId: string | null;
  lockedPulseGiftId: string | null;
  lockedPulseNonce: number;
  onGiftsSeen: (giftIds: string[]) => void;
  onGiftHover: (info: DioramaHoverInfo | null) => void;
  onGiftClick: (gift: OwnerGiftItemDto) => void;
  onGiftSelect: (giftId: string | null) => void;
  onGiftMoveCommit: (commit: {
    giftId: string;
    posX: number;
    posZ: number;
    rotationY: number;
    expectedVersion: number;
  }) => void;
  onWebGLUnavailable: (reason: "missing" | "context_lost") => void;
}

export type QualityTier = "high" | "balanced" | "saver";

export interface QualityConfig {
  tier: QualityTier;
  dpr: [number, number];
  shadowsEnabled: boolean;
  shadowMapSize: number;
  snowCount: number;
  swayEnabled: boolean;
}

export type GiftArchetypeIndex = 0 | 1 | 2;

export interface SnowBurstHandle {
  triggerBurst: (x: number, y: number, z: number, intensity?: number) => void;
}

export interface GiftLayerHandle {
  cancelInteraction: () => void;
}

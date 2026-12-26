import type { GiftColor } from "./constants";

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    unlockAt?: string;
    serverNow?: string;
    retryAfterSeconds?: number;
    details?: unknown;
  };
}

export interface CreateCollectionRequestDto {
  title: string;
  honeypot?: string;
}

export interface CreateCollectionResponseDto {
  collection: {
    title: string;
    publicUrl: string;
    ownerUrlFragment: string;
    unlockAt: string;
    serverNow: string;
    maxGifts: number;
    acceptingGifts: boolean;
  };
}

export interface PublicCollectionResponseDto {
  title: string;
  unlockAt: string;
  serverNow: string;
  isUnlocked: boolean;
  giftCount: number;
  maxGifts: number;
  acceptingGifts: boolean;
}

export interface SubmitGiftRequestDto {
  colorKey: GiftColor;
  senderName: string;
  wishText: string;
  honeypot?: string;
}

export interface SubmitGiftResponseDto {
  replayed: boolean;
  serverNow: string;
  giftCount: number;
  gift: {
    id: string;
    colorKey: GiftColor;
  };
}

export interface OwnerSessionRequestDto {
  token: string;
}

export interface OwnerSessionResponseDto {
  authenticated: true;
  unlockAt: string;
  serverNow: string;
  isUnlocked: boolean;
}

export interface OwnerCollectionSummaryDto {
  title: string;
  publicSlug: string;
  acceptingGifts: boolean;
  unlockAt: string;
  serverNow: string;
  isUnlocked: boolean;
  terrainSeed: number;
  maxGifts: number;
  giftCount: number;
}

export interface OwnerGiftItemDto {
  id: string;
  colorKey: GiftColor;
  senderName: string;
  posX: number;
  posZ: number;
  rotationY: number;
  placementSeed: number;
  version: number;
  openedAt: string | null;
}

export interface OwnerCollectionResponseDto {
  collection: OwnerCollectionSummaryDto;
  gifts: OwnerGiftItemDto[];
}

export interface OwnerGiftsListResponseDto {
  gifts: OwnerGiftItemDto[];
  unlockAt: string;
  serverNow: string;
  isUnlocked: boolean;
}

export interface UpdateCollectionRequestDto {
  title?: string;
  acceptingGifts?: boolean;
}

export interface UpdateCollectionResponseDto {
  collection: OwnerCollectionSummaryDto;
}

export interface RotateTokenResponseDto {
  ownerUrlFragment: string;
  serverNow: string;
}

export interface UpdateGiftPlacementRequestDto {
  posX: number;
  posZ: number;
  rotationY: number;
  expectedVersion: number;
}

export interface UpdateGiftPlacementResponseDto {
  gift: {
    id: string;
    posX: number;
    posZ: number;
    rotationY: number;
    version: number;
  };
  serverNow: string;
}

export interface UpdateGiftPlacementConflictDto {
  error: {
    code: "VERSION_CONFLICT";
    message: string;
    serverNow: string;
  };
  current: {
    id: string;
    posX: number;
    posZ: number;
    rotationY: number;
    version: number;
  };
}

export interface OpenGiftResponseDto {
  gift: {
    id: string;
    colorKey: GiftColor;
    senderName: string;
    wishText: string;
    openedAt: string;
    createdAt: string;
  };
  serverNow: string;
}

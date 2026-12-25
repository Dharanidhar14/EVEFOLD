import type { GiftColor } from "@/lib/constants";

export const GIFT_PALETTE_META: Record<
  GiftColor,
  { label: string; box: string; ribbon: string }
> = {
  crimson: { label: "Crimson", box: "#9E1B22", ribbon: "#D4AF37" },
  pine: { label: "Pine", box: "#1E4035", ribbon: "#D4AF37" },
  midnight: { label: "Midnight", box: "#1C2B48", ribbon: "#E2C167" },
  ivory: { label: "Ivory", box: "#EDE6DA", ribbon: "#B8922E" },
  plum: { label: "Plum", box: "#5B1D2F", ribbon: "#DFC4A6" },
  slate: { label: "Slate", box: "#4A667E", ribbon: "#D8DFE6" },
};

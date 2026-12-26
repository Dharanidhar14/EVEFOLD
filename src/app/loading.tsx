import { RouteLoadingState } from "@/components/ui/RouteLoadingState";
import { WinterShell } from "@/components/ui/WinterShell";

export default function Loading() {
  return (
    <WinterShell className="shell--home-rays shell--loading-violet">
      <RouteLoadingState
        eyebrow="Winter Stationery"
        title="Preparing your keepsake"
        message="Setting out fresh winter paper for your New Year collection."
      />
    </WinterShell>
  );
}

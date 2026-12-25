import { RouteLoadingState } from "@/components/ui/RouteLoadingState";
import { WinterShell } from "@/components/ui/WinterShell";

export default function Loading() {
  return (
    <WinterShell>
      <RouteLoadingState
        eyebrow="Winter Stationery"
        title="Preparing your keepsake"
        message="Setting out fresh winter paper for your New Year collection."
      />
    </WinterShell>
  );
}

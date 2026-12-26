import { RouteLoadingState } from "@/components/ui/RouteLoadingState";
import { WinterShell } from "@/components/ui/WinterShell";

export default function Loading() {
  return (
    <WinterShell className="shell--home-rays shell--loading-violet">
      <RouteLoadingState
        eyebrow="Private Owner View"
        title="Preparing the owner space"
        message="Setting out the collection stationery view. Please wait a quiet moment."
      />
    </WinterShell>
  );
}

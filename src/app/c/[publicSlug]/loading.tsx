import { RouteLoadingState } from "@/components/ui/RouteLoadingState";
import { WinterShell } from "@/components/ui/WinterShell";

export default function Loading() {
  return (
    <WinterShell>
      <RouteLoadingState
        eyebrow="Gift Invitation"
        title="Opening your invitation"
        message="Preparing the gift card and stationery note. Please wait a quiet moment."
      />
    </WinterShell>
  );
}

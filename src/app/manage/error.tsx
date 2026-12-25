"use client";

import { RouteErrorState } from "@/components/ui/RouteErrorState";
import { WinterShell } from "@/components/ui/WinterShell";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  void error;

  return (
    <WinterShell>
      <RouteErrorState
        eyebrow="Owner space unavailable"
        title="We could not open the owner view"
        message="Something interrupted the owner stationery view. You can try loading it again or return home."
        reset={reset}
      />
    </WinterShell>
  );
}

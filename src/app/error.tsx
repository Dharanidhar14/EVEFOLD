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
        eyebrow="Temporarily unavailable"
        title="We could not open this page"
        message="Something interrupted this winter stationery view. You can try loading it again or return home."
        reset={reset}
      />
    </WinterShell>
  );
}

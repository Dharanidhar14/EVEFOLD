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
        eyebrow="Invitation unavailable"
        title="We could not open this gift link"
        message="Something interrupted this invitation card. You can try loading it again or return home to start a new collection."
        reset={reset}
      />
    </WinterShell>
  );
}

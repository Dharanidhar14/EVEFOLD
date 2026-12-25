import Link from "next/link";
import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import { StationeryCard } from "@/components/ui/StationeryCard";
import { WinterShell } from "@/components/ui/WinterShell";

export default function NotFound() {
  return (
    <WinterShell>
      <StationeryCard
        narrow
        className="status-state-card"
        aria-labelledby="not-found-heading"
      >
        <EditorialEyebrow items={["Page unavailable", "Link not found"]} />
        <h1
          id="not-found-heading"
          className="display-title display-title--section status-state-title"
        >
          That winter link could not be found.
        </h1>
        <p className="status-state-message">
          Check that the full link was copied, or return home to begin a new New
          Year wish collection.
        </p>
        <div className="status-actions">
          <Link
            href="/"
            className="ui-button ui-button--primary"
            prefetch={false}
          >
            Return home
          </Link>
        </div>
      </StationeryCard>
    </WinterShell>
  );
}

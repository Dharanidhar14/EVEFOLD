import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import { StationeryCard } from "@/components/ui/StationeryCard";
import { CreateCollectionForm } from "@/components/public/CreateCollectionForm";
import "./public.css";

export function CreateCollectionShell() {
  return (
    <div className="hero-grid">
      <section className="hero-copy" aria-labelledby="hero-heading">
        <EditorialEyebrow items={["January 1, 2027 · 12:00 AM IST"]} />
        <h1 id="hero-heading" className="display-title display-title--hero">
          Sealed wishes for midnight.
        </h1>
        <p className="lead-copy">
          Share one link, gather sealed wishes, and unwrap them together at
          midnight.
        </p>
        <div className="hero-meta-strip" aria-label="Collection highlights">
          <span>No accounts</span>
          <span className="hero-meta-dot" aria-hidden="true" />
          <span>250 wishes</span>
          <span className="hero-meta-dot" aria-hidden="true" />
          <span>Midnight unlock</span>
        </div>
      </section>

      <StationeryCard narrow aria-labelledby="create-shell-heading">
        <CreateCollectionForm />
      </StationeryCard>
    </div>
  );
}

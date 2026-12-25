import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import { StationeryCard } from "@/components/ui/StationeryCard";
import { CreateCollectionForm } from "@/components/public/CreateCollectionForm";
import { GiftSwatchGrid } from "@/components/public/GiftSwatchGrid";
import "./public.css";

export function CreateCollectionShell() {
  return (
    <div className="hero-grid">
      <section className="hero-copy" aria-labelledby="hero-heading">
        <EditorialEyebrow
          items={[
            "Private Winter Keepsake",
            "January 1, 2027 · 12:00 AM IST",
          ]}
        />
        <h1 id="hero-heading" className="display-title display-title--hero">
          Gather sealed wishes for the new year.
        </h1>
        <p className="lead-copy">
          Create a private winter gift collection, share a lightweight link with
          friends and family, and unwrap every wish at midnight inside your
          private 3D snowy diorama.
        </p>
        <GiftSwatchGrid ariaLabel="Available gift wrap colours" />
      </section>

      <StationeryCard narrow aria-labelledby="create-shell-heading">
        <CreateCollectionForm />
      </StationeryCard>
    </div>
  );
}

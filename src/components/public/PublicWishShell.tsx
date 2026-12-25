import Link from "next/link";
import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import { NoticeNote } from "@/components/ui/NoticeNote";
import { StationeryCard } from "@/components/ui/StationeryCard";
import { PublicWishForm } from "@/components/public/PublicWishForm";
import type { PublicCollectionResponseDto } from "@/lib/api-types";
import "./public.css";

export type PublicWishShellProps =
  | {
      status: "ready";
      publicSlug: string;
      collection: PublicCollectionResponseDto;
    }
  | {
      status: "unavailable";
    };

export function PublicWishShell(props: PublicWishShellProps) {
  if (props.status === "unavailable") {
    return (
      <StationeryCard narrow aria-labelledby="wish-unavailable-heading">
        <div className="status-state-card">
          <EditorialEyebrow
            items={["Temporarily Unavailable", "Please Try Again"]}
          />
          <h1
            id="wish-unavailable-heading"
            className="display-title display-title--section status-state-title"
          >
            This keepsake is taking a brief pause
          </h1>
          <p className="status-state-message">
            We could not load this gift link right now. Please wait a moment and
            reload the page to try again — no wishes have been lost.
          </p>
          <div className="status-actions">
            <a href="" className="ui-button ui-button--primary">
              Try again
            </a>
            <Link
              href="/"
              prefetch={false}
              className="ui-button ui-button--secondary"
            >
              Create your own collection
            </Link>
          </div>
          <NoticeNote title="Midnight unlock">
            <p>
              Wishes stay sealed until January 1, 2027 at 12:00 AM IST.
            </p>
          </NoticeNote>
        </div>
      </StationeryCard>
    );
  }

  return (
    <StationeryCard narrow aria-labelledby="submit-wish-heading">
      <PublicWishForm
        publicSlug={props.publicSlug}
        initialCollection={props.collection}
      />
    </StationeryCard>
  );
}

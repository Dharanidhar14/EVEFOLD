import Link from "next/link";
import { EditorialEyebrow } from "@/components/ui/EditorialEyebrow";
import { NoticeNote } from "@/components/ui/NoticeNote";
import { StationeryCard } from "@/components/ui/StationeryCard";

export interface ManageOwnerShellProps {
  errorMessage?: string | null;
  statusMessage?: string | null;
  archived?: boolean;
}

export function ManageOwnerShell({
  errorMessage = null,
  statusMessage = null,
  archived = false,
}: ManageOwnerShellProps) {
  if (archived) {
    return (
      <StationeryCard narrow aria-labelledby="manage-archived-heading">
        <div className="field-stack">
          <EditorialEyebrow items={["Owner Space", "Collection Archived"]} />

          <div>
            <h1
              id="manage-archived-heading"
              className="display-title display-title--section"
            >
              This collection has been deleted
            </h1>
            <p className="lead-copy" style={{ marginTop: 10 }}>
              Your owner session has been cleared and both the public gift link
              and private owner link are no longer active.
            </p>
          </div>

          <hr className="rule-hairline" />

          <div className="meta-row">
            <Link
              href="/"
              prefetch={false}
              className="ui-button ui-button--primary"
            >
              Create a new collection
            </Link>
          </div>
        </div>
      </StationeryCard>
    );
  }

  return (
    <StationeryCard narrow aria-labelledby="manage-shell-heading">
      <div className="field-stack">
        <EditorialEyebrow
          items={["Owner Space", "Not Signed In", "Private Link Required"]}
        />

        <div>
          <h1
            id="manage-shell-heading"
            className="display-title display-title--section"
          >
            Owner access requires a private link
          </h1>
          <p className="lead-copy" style={{ marginTop: 10 }}>
            Opening this page on its own does not grant access to any
            collection. Use your private bookmarked owner link containing your
            secret token after the hash so it is exchanged safely in your
            browser without appearing in server URLs.
          </p>
        </div>

        {errorMessage ? (
          <NoticeNote id="manage-auth-error" title="Could not sign in">
            <p role="alert">{errorMessage}</p>
          </NoticeNote>
        ) : null}

        {!errorMessage && statusMessage ? (
          <NoticeNote id="manage-auth-status" title="Signed out">
            <p role="status">{statusMessage}</p>
          </NoticeNote>
        ) : null}

        <hr className="rule-hairline" />

        <NoticeNote id="manage-unauthenticated-note" title="How owner access works">
          <ul className="notice-list">
            <li>
              <strong>Private fragment exchange:</strong> Your secret token
              after <code>#</code> is cleared immediately from the address bar
              and exchanged for an HttpOnly session cookie.
            </li>
            <li>
              <strong>Midnight seal enforced server-side:</strong> Sealed wishes
              cannot be read before January 1, 2027 at 12:00 AM IST.
            </li>
            <li>
              <strong>Accessible anywhere:</strong> Once signed in, arrange
              gifts inside your snowy diorama or switch to the 2D keepsake
              gallery at any time.
            </li>
          </ul>
        </NoticeNote>

        <div className="meta-row">
          <Link
            href="/"
            prefetch={false}
            className="ui-button ui-button--secondary"
          >
            Back to home
          </Link>
        </div>
      </div>
    </StationeryCard>
  );
}

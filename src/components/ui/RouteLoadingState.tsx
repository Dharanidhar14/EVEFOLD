import { EditorialEyebrow } from "./EditorialEyebrow";
import { StationeryCard } from "./StationeryCard";

export interface RouteLoadingStateProps {
  eyebrow?: string;
  title?: string;
  message?: string;
}

export function RouteLoadingState({
  eyebrow = "Winter Stationery",
  title = "Opening your page",
  message = "Preparing the stationery view. Please wait a quiet moment.",
}: RouteLoadingStateProps) {
  return (
    <StationeryCard
      narrow
      className="status-state-card"
      aria-labelledby="route-loading-heading"
    >
      <EditorialEyebrow items={[eyebrow]} />
      <h1
        id="route-loading-heading"
        className="display-title display-title--section status-state-title"
      >
        {title}
      </h1>
      <p className="status-state-message" role="status" aria-live="polite">
        {message}
      </p>
      <div className="status-loading-rule" aria-hidden="true" />
    </StationeryCard>
  );
}

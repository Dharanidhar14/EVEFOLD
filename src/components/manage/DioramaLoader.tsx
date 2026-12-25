"use client";

import dynamic from "next/dynamic";
import type { WinterDioramaSceneProps } from "./diorama/types";

const WinterDioramaScene = dynamic(
  () => import("./diorama/WinterDioramaScene"),
  {
    ssr: false,
    loading: () => (
      <div
        className="manage-diorama-loading"
        role="status"
        aria-live="polite"
      >
        <div className="manage-loading-rule" aria-hidden="true" />
        <p className="manage-diorama-loading__title">
          Preparing your snowy clearing…
        </p>
        <p className="manage-diorama-loading__sub">
          Arranging the winter terrain and sealed gifts
        </p>
      </div>
    ),
  },
);

export function DioramaLoader(props: WinterDioramaSceneProps) {
  return <WinterDioramaScene {...props} />;
}

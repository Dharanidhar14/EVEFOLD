import type { Metadata } from "next";
import { ManageShell } from "./ManageShell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Owner Space · New Year Gift Experience",
  robots: {
    index: false,
    follow: false,
  },
};

export default function ManagePage() {
  return <ManageShell />;
}

import { WinterShell } from "@/components/ui/WinterShell";
import { CreateCollectionShell } from "@/components/public/CreateCollectionShell";

export const dynamic = "force-dynamic";

export default function HomePage() {
  return (
    <WinterShell>
      <CreateCollectionShell />
    </WinterShell>
  );
}

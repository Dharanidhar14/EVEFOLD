import Link from "next/link";
import type { ReactNode } from "react";
import { EvefoldLogo } from "./EvefoldLogo";

export interface WinterShellProps {
  children: ReactNode;
  headerRight?: ReactNode;
  background?: ReactNode;
  className?: string;
}

export function WinterShell({
  children,
  headerRight,
  background,
  className,
}: WinterShellProps) {
  const shellClass = className ? `shell ${className}` : "shell";

  return (
    <div className={shellClass}>
      {background}
      <header className="shell-header">
        <Link href="/" prefetch={false} className="shell-brand" aria-label="EVEFOLD home">
          <EvefoldLogo />
        </Link>
        {headerRight ?? (
          <span className="shell-header-note">
            Unfolds on January 1, 2027 at 12:00 AM IST
          </span>
        )}
      </header>
      <main className="shell-main">{children}</main>
    </div>
  );
}

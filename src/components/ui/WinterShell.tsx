import Link from "next/link";
import type { ReactNode } from "react";

export interface WinterShellProps {
  children: ReactNode;
  headerRight?: ReactNode;
}

export function WinterShell({ children, headerRight }: WinterShellProps) {
  return (
    <div className="shell">
      <header className="shell-header">
        <Link href="/" prefetch={false} className="shell-brand">
          <span className="shell-brand-seal" aria-hidden="true" />
          <span>New Year Gift Experience</span>
        </Link>
        {headerRight ?? (
          <span className="shell-header-note">
            Unlocks January 1, 2027 at 12:00 AM IST
          </span>
        )}
      </header>
      <main className="shell-main">{children}</main>
      <footer className="shell-footer">
        <span>Sealed until January 1, 2027 at 12:00 AM IST</span>
        <span>Private wishes remain unreadable before midnight.</span>
      </footer>
    </div>
  );
}

import type { ReactNode } from "react";

export interface NoticeNoteProps {
  id?: string;
  title?: string;
  children: ReactNode;
  className?: string;
}

export function NoticeNote({
  id,
  title,
  children,
  className,
}: NoticeNoteProps) {
  const classes = ["notice-note", className ?? ""].filter(Boolean).join(" ");

  return (
    <div id={id} className={classes}>
      {title ? <p className="notice-note__title">{title}</p> : null}
      <div className="notice-note__body">{children}</div>
    </div>
  );
}

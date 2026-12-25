export interface EditorialEyebrowProps {
  items: ReadonlyArray<string>;
  className?: string;
}

export function EditorialEyebrow({ items, className }: EditorialEyebrowProps) {
  const visibleItems = items.filter((item) => item.trim().length > 0);
  if (visibleItems.length === 0) {
    return null;
  }

  const classes = ["eyebrow-row", className ?? ""].filter(Boolean).join(" ");

  return (
    <div className={classes}>
      {visibleItems.map((item, index) => (
        <span key={`${index}-${item}`} className="eyebrow-item">
          {index > 0 ? (
            <span className="eyebrow-sep" aria-hidden="true">
              {"·\u00A0\u00A0"}
            </span>
          ) : null}
          <span>{item}</span>
        </span>
      ))}
    </div>
  );
}

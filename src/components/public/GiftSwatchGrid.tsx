"use client";

import { useRef, type CSSProperties, type KeyboardEvent } from "react";
import { GIFT_COLORS, type GiftColor } from "@/lib/constants";
import { GIFT_PALETTE_META } from "@/lib/palette";
import "./public.css";

export interface GiftSwatchGridProps {
  ariaLabel?: string;
  ariaLabelledBy?: string;
  role?: "group";
  selectedColor?: GiftColor;
  onSelect?: (color: GiftColor) => void;
  disabled?: boolean;
}

export function GiftSwatchGrid({
  ariaLabel = "Available gift colours",
  ariaLabelledBy,
  role,
  selectedColor,
  onSelect,
  disabled = false,
}: GiftSwatchGridProps) {
  const isInteractive = selectedColor !== undefined && onSelect !== undefined;
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  function handleKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    if (!onSelect || disabled) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % GIFT_COLORS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + GIFT_COLORS.length) % GIFT_COLORS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = GIFT_COLORS.length - 1;
    }

    if (nextIndex === null) {
      return;
    }

    const nextColor = GIFT_COLORS[nextIndex];
    if (!nextColor) {
      return;
    }

    event.preventDefault();
    onSelect(nextColor);
    optionRefs.current[nextIndex]?.focus();
  }

  if (isInteractive) {
    return (
      <div
        className="swatch-grid"
        role="radiogroup"
        aria-label={ariaLabelledBy ? undefined : ariaLabel}
        aria-labelledby={ariaLabelledBy}
      >
        {GIFT_COLORS.map((colorKey, index) => {
          const meta = GIFT_PALETTE_META[colorKey];
          const isSelected = selectedColor === colorKey;
          const chipClass =
            colorKey === "ivory"
              ? "swatch-chip swatch-chip--ivory"
              : "swatch-chip";

          return (
            <button
              key={colorKey}
              ref={(el) => {
                optionRefs.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={isSelected}
              tabIndex={isSelected ? 0 : -1}
              disabled={disabled}
              className="swatch-item swatch-button"
              onClick={() => onSelect(colorKey)}
              onKeyDown={(event) => handleKeyDown(event, index)}
            >
              <span
                className={chipClass}
                style={
                  {
                    backgroundColor: meta.box,
                    "--ribbon-color": meta.ribbon,
                  } as CSSProperties
                }
                aria-hidden="true"
              />
              <span className="swatch-name">{meta.label}</span>
              {isSelected ? (
                <span className="swatch-check" aria-hidden="true">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 16 16"
                    fill="none"
                    focusable="false"
                  >
                    <path
                      d="M3.2 8.4L6.4 11.6L12.8 4.8"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="swatch-grid"
      role={role}
      aria-label={ariaLabelledBy ? undefined : ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      {GIFT_COLORS.map((colorKey) => {
        const meta = GIFT_PALETTE_META[colorKey];
        const chipClass =
          colorKey === "ivory"
            ? "swatch-chip swatch-chip--ivory"
            : "swatch-chip";

        return (
          <div key={colorKey} className="swatch-item">
            <span
              className={chipClass}
              style={
                {
                  backgroundColor: meta.box,
                  "--ribbon-color": meta.ribbon,
                } as CSSProperties
              }
              aria-hidden="true"
            />
            <span className="swatch-name">{meta.label}</span>
          </div>
        );
      })}
    </div>
  );
}

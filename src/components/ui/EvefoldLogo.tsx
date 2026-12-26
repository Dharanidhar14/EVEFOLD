import { useId } from "react";

export interface EvefoldLogoProps {
  compact?: boolean;
}

export function EvefoldLogo({ compact = false }: EvefoldLogoProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `ef-bg-${uid}`;
  const frameId = `ef-frame-${uid}`;
  const bodyId = `ef-body-${uid}`;
  const flapId = `ef-flap-${uid}`;
  const glowId = `ef-glow-${uid}`;
  const starId = `ef-star-${uid}`;

  return (
    <span className="evefold-brand">
      <svg
        className="evefold-mark"
        viewBox="0 0 32 32"
        width="30"
        height="30"
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient
            id={bgId}
            x1="3"
            y1="2"
            x2="29"
            y2="30"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#190c30" />
            <stop offset="52%" stopColor="#0b0616" />
            <stop offset="100%" stopColor="#2e0f52" />
          </linearGradient>
          <linearGradient
            id={frameId}
            x1="2"
            y1="2"
            x2="30"
            y2="30"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#e9d5ff" stopOpacity="0.72" />
            <stop offset="50%" stopColor="#a855f7" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#c084fc" stopOpacity="0.6" />
          </linearGradient>
          <linearGradient
            id={bodyId}
            x1="16"
            y1="11"
            x2="16"
            y2="23"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#2a144d" />
            <stop offset="100%" stopColor="#120822" />
          </linearGradient>
          <linearGradient
            id={flapId}
            x1="7"
            y1="10"
            x2="25"
            y2="19"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#c084fc" />
            <stop offset="48%" stopColor="#7e22ce" />
            <stop offset="100%" stopColor="#3b0764" />
          </linearGradient>
          <radialGradient
            id={glowId}
            cx="16"
            cy="17.2"
            r="6.2"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#e9d5ff" stopOpacity="0.75" />
            <stop offset="100%" stopColor="#a855f7" stopOpacity="0" />
          </radialGradient>
          <linearGradient
            id={starId}
            x1="16"
            y1="12"
            x2="16"
            y2="22.3"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="100%" stopColor="#d8b4fe" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="7.5" fill={`url(#${bgId})`} />
        <rect
          x="1.25"
          y="1.25"
          width="29.5"
          height="29.5"
          rx="6.25"
          stroke={`url(#${frameId})`}
          strokeWidth="0.9"
        />
        {/* Folded envelope body */}
        <path
          d="M6.5 11.2L16 18.6L25.5 11.2V21.6C25.5 22.3732 24.8732 23 24.1 23H7.9C7.1268 23 6.5 22.3732 6.5 21.6V11.2Z"
          fill={`url(#${bodyId})`}
          stroke="#c084fc"
          strokeOpacity="0.55"
          strokeWidth="0.85"
          strokeLinejoin="round"
        />
        {/* Top folded flap */}
        <path
          d="M6.5 11.2C6.5 10.4268 7.1268 9.8 7.9 9.8H24.1C24.8732 9.8 25.5 10.4268 25.5 11.2L16 18.6L6.5 11.2Z"
          fill={`url(#${flapId})`}
          stroke="#e9d5ff"
          strokeOpacity="0.6"
          strokeWidth="0.8"
          strokeLinejoin="round"
        />
        {/* Inner paper creases */}
        <path
          d="M7.2 22.5L13.1 16.4M24.8 22.5L18.9 16.4"
          stroke="#d8b4fe"
          strokeOpacity="0.34"
          strokeWidth="0.8"
          strokeLinecap="round"
        />
        {/* Ambient star glow */}
        <circle cx="16" cy="17.2" r="6.2" fill={`url(#${glowId})`} />
        {/* Four-point Eve star wax seal */}
        <path
          d="M16 12.1L17.15 16.05L21.1 17.2L17.15 18.35L16 22.3L14.85 18.35L10.9 17.2L14.85 16.05L16 12.1Z"
          className="evefold-mark-star"
          fill={`url(#${starId})`}
        />
        <circle cx="16" cy="17.2" r="1.05" fill="#ffffff" />
      </svg>
      {!compact && <span className="evefold-wordmark">EVEFOLD</span>}
    </span>
  );
}

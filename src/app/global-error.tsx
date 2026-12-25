"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  void error;

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          backgroundColor: "#f5f3ee",
          backgroundImage:
            "radial-gradient(ellipse at 50% 0%, #f9f8f4 0%, #f5f3ee 62%, #ece9e1 100%)",
          color: "#1a2433",
          fontFamily:
            'Inter, "Segoe UI", system-ui, -apple-system, sans-serif',
          lineHeight: 1.58,
          boxSizing: "border-box",
        }}
      >
        <main style={{ width: "100%", maxWidth: "560px" }}>
          <section
            aria-labelledby="global-error-heading"
            style={{
              backgroundColor: "#fcfbf8",
              border: "1px solid rgba(28, 43, 72, 0.13)",
              borderRadius: "14px",
              boxShadow:
                "0 1px 2px rgba(26, 36, 51, 0.04), 0 12px 32px -18px rgba(26, 36, 51, 0.12)",
              padding: "32px",
              display: "grid",
              gap: "16px",
            }}
          >
            <div
              style={{
                fontSize: "0.78rem",
                fontWeight: 500,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "#8c6d1b",
              }}
            >
              Temporarily unavailable
            </div>
            <h1
              id="global-error-heading"
              style={{
                margin: 0,
                fontFamily: 'Georgia, "Times New Roman", serif',
                fontWeight: 500,
                fontSize: "clamp(1.65rem, 3.2vw, 2.2rem)",
                lineHeight: 1.14,
                letterSpacing: "-0.015em",
                color: "#1c2b48",
              }}
            >
              We could not open New Year Gift Experience
            </h1>
            <p
              role="alert"
              style={{
                margin: 0,
                fontSize: "0.96rem",
                lineHeight: 1.6,
                color: "#43546b",
              }}
            >
              Something unexpected interrupted the page. Please try loading it
              again or return to the home stationery card.
            </p>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "12px",
                alignItems: "center",
              }}
            >
              <button
                type="button"
                onClick={() => reset()}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minHeight: "44px",
                  padding: "0 20px",
                  borderRadius: "6px",
                  border: "1px solid rgba(184, 146, 46, 0.42)",
                  backgroundColor: "#9e1b22",
                  color: "#fcfaf6",
                  fontSize: "0.9375rem",
                  fontWeight: 500,
                  letterSpacing: "0.01em",
                  cursor: "pointer",
                  fontFamily: "inherit",
                }}
              >
                Try again
              </button>
              <a
                href="/"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minHeight: "44px",
                  padding: "0 20px",
                  borderRadius: "6px",
                  border: "1px solid rgba(28, 43, 72, 0.24)",
                  backgroundColor: "#ffffff",
                  color: "#1c2b48",
                  fontSize: "0.9375rem",
                  fontWeight: 500,
                  letterSpacing: "0.01em",
                  textDecoration: "none",
                }}
              >
                Return home
              </a>
            </div>
          </section>
        </main>
      </body>
    </html>
  );
}

import { ImageResponse } from "next/og";
import { FOLIO_MARK_PATH } from "@/lib/brand-mark-path";
import { APP_NAME } from "@/lib/constants";

export const alt =
  "Folio — Calm personal tasks, quiet notes, honest habits, and Panda AI assistant";
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#F9F8F6",
          color: "#171614",
          padding: "56px 64px",
          fontFamily: "system-ui, -apple-system, sans-serif",
        }}
      >
        {/* Top bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderBottom: "1px solid #E6E4DF",
            paddingBottom: "24px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
            <svg
              width="42"
              height="42"
              viewBox="0 0 100 100"
              style={{ display: "flex" }}
            >
              <path
                d={FOLIO_MARK_PATH}
                fill="#171614"
                fillRule="evenodd"
              />
            </svg>
            <span
              style={{
                fontSize: "28px",
                fontWeight: 700,
                letterSpacing: "-0.03em",
              }}
            >
              {APP_NAME}
            </span>
          </div>
          <div
            style={{
              fontSize: "15px",
              color: "#6E6B64",
              letterSpacing: "0.08em",
              textTransform: "uppercase",
            }}
          >
            WARM PAPER · CARBON INK
          </div>
        </div>

        {/* Editorial Headline */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "20px",
            maxWidth: "960px",
          }}
        >
          <div
            style={{
              fontSize: "62px",
              fontWeight: 600,
              lineHeight: 1.08,
              letterSpacing: "-0.035em",
              color: "#171614",
            }}
          >
            Tasks, quiet notes, and honest habits — in one calm sheet.
          </div>
          <div
            style={{
              fontSize: "24px",
              lineHeight: 1.4,
              color: "#6E6B64",
              maxWidth: "860px",
            }}
          >
            Natural-language quick capture, Panda AI assistant with 1-click Undo,
            durable reminders, shared projects, and repeatable blueprints.
          </div>
        </div>

        {/* Bottom capability strip */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid #E6E4DF",
            paddingTop: "24px",
          }}
        >
          <div style={{ display: "flex", gap: "12px" }}>
            {[
              { label: "Panda AI Assistant", color: "#171614" },
              { label: "Durable Reminders", color: "#B4690E" },
              { label: "Real-Calendar Habits", color: "#2E7D5B" },
              { label: "Shared Blueprints", color: "#3B5B8A" },
            ].map((pill) => (
              <div
                key={pill.label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "8px 14px",
                  borderRadius: "6px",
                  border: "1px solid #E6E4DF",
                  backgroundColor: "#FFFFFF",
                  fontSize: "16px",
                  fontWeight: 500,
                  color: "#171614",
                }}
              >
                <div
                  style={{
                    width: "8px",
                    height: "8px",
                    borderRadius: "9999px",
                    backgroundColor: pill.color,
                  }}
                />
                <span>{pill.label}</span>
              </div>
            ))}
          </div>
          <span
            style={{
              fontSize: "16px",
              color: "#6E6B64",
            }}
          >
            folio.renult.xyz
          </span>
        </div>
      </div>
    ),
    {
      ...size,
    }
  );
}

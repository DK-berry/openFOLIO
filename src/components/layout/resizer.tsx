import { useT } from "@/i18n/client/use-t";
import { useRef } from "react";

export function Resizer({
  side,
  width,
  setWidth,
}: {
  side: "left" | "right";
  width: number;
  setWidth: (width: number) => void;
}) {
  const t = useT("shell");
  const start = useRef(0);
  const min = side === "left" ? 184 : 320;
  const max = side === "left" ? 280 : 480;
  const sign = side === "left" ? 1 : -1;
  function resize(value: number) {
    setWidth(Math.min(max, Math.max(min, value)));
  }
  return (
    <div
      role="separator"
      aria-label={side === "left" ? t("navWidth") : t("assistantWidth")}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={"resizer " + side}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = width - sign * e.clientX;
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(start.current + sign * e.clientX);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight")
          resize(width + sign * (e.key === "ArrowRight" ? 10 : -10));
      }}
    />
  );
}

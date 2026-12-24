import Image from "next/image";

export const OPENFOLIO_BRAND_NAME = "openFOLIO";
export const OPENFOLIO_SLOGAN_ZH = "你的本地开源科研雷达。";
export const OPENFOLIO_SLOGAN_EN = "Your local-first research radar.";

export function OpenFolioMark({
  size = 24,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <Image
      src="/icon.svg"
      alt=""
      aria-hidden="true"
      unoptimized
      width={size}
      height={size}
      className={className}
      style={{
        width: size,
        height: size,
        display: "block",
        flexShrink: 0,
      }}
    />
  );
}

export function OpenFolioBrand({
  markSize = 24,
  className,
}: {
  markSize?: number;
  className?: string;
}) {
  return (
    <span
      className={className ? `brand-lockup ${className}` : "brand-lockup"}
      data-brand-lockup="openfolio"
    >
      <OpenFolioMark size={markSize} />
      <strong className="brand">{OPENFOLIO_BRAND_NAME}</strong>
    </span>
  );
}

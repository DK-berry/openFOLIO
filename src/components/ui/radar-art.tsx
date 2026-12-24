export function RadarArt() {
  return (
    <svg
      className="accent"
      width="182"
      height="152"
      viewBox="0 0 182 152"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="sweep" x1="0" x2="1" y1="0" y2=".5">
          <stop stopColor="currentColor" stopOpacity=".02" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".27" />
        </linearGradient>
        <radialGradient id="glow">
          <stop stopColor="currentColor" stopOpacity=".12" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".03" />
        </radialGradient>
      </defs>
      <g transform="translate(91 76)" className="accent">
        <circle r="70" fill="url(#glow)" />
        <g stroke="currentColor" fill="none" strokeOpacity=".25">
          <circle r="68" strokeDasharray="2 5" />
          <circle r="54" />
          <circle r="36" />
          <circle r="18" />
          <path d="M-60 0H60M0-60V60" strokeOpacity=".15" />
        </g>
        <path d="M0 0V-54A54 54 0 0 1 46-28Z" fill="url(#sweep)" />
        <path
          d="m0 0 46-28"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <g fill="currentColor">
          <circle r="5" />
          <circle cx="-27" cy="-22" r="4" opacity=".6" />
          <circle cx="26" cy="23" r="3" opacity=".4" />
          <circle cx="35" cy="-21" r="4" />
          <circle cx="35" cy="-21" r="9" opacity=".18" />
        </g>
      </g>
    </svg>
  );
}

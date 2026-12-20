/**
 * The Iranian edition's logo building itself: the mark is drawn, filled and
 * punched, slides into place, and the Persian logotype follows with its
 * dots (the brand's story animation, owner 2026-12-20: "show the animated
 * logo we made for the story on the first sign-in"). Timings and shapes are
 * the story kit's; the keyframes are in onboarding.css (.ob-logo).
 *
 * Only reached behind SHIPS_IRAN_KIT (BrandIntro), so the RESPOK build
 * leaves it out with the rest of the Iranian kit.
 */
const MARK =
  'M480.67 -34.88A44 44 0 0 0 407.66 -73.7A44 44 0 0 0 438.63 2.97A27.5 27.5 0 0 0 412.11 29.66A1.54 1.54 0 0 1 410.69 31.15A77 77 0 0 0 480.67 -34.88Z';

export function KitLogoBuild({ label }: { label: string }) {
  return (
    <div className="ob-logo relative w-[min(380px,78vw)]">
      <i className="ob-halo" aria-hidden />
      <svg
        viewBox="-1.84 -137.99 484.93 186.35"
        role="img"
        aria-label={label}
        className="block h-auto w-full overflow-visible"
      >
        <defs>
          <mask id="ob-mk-mask" maskUnits="userSpaceOnUse" x="380" y="-100" width="115" height="145">
            <path fill="#fff" d={MARK} />
            <path className="hole h1" fill="#000" d="M418.62 -48.48L426.1 -41L418.62 -33.52L411.14 -41Z" />
            <path className="hole h2" fill="#000" d="M437.1 -48.48L444.58 -41L437.1 -33.52L429.62 -41Z" />
            <path className="hole h3" fill="#000" d="M455.58 -48.48L463.06 -41L455.58 -33.52L448.1 -41Z" />
          </mask>
          <linearGradient id="ob-edge" gradientUnits="userSpaceOnUse" x1="380.5" y1="0" x2="390.5" y2="0">
            <stop offset="0" stopColor="#fff" />
            <stop offset="1" stopColor="#000" />
          </linearGradient>
          <mask id="ob-wd-mask" maskUnits="userSpaceOnUse" x="-20" y="-160" width="520" height="230">
            <rect x="-20" y="-160" width="520" height="230" fill="url(#ob-edge)" />
          </mask>
          <linearGradient id="ob-shine" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#fff" stopOpacity="0" />
            <stop offset=".5" stopColor="#fff" stopOpacity=".7" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g>
          <g mask="url(#ob-wd-mask)">
            <path
              className="gl g-r"
              d="M23.1 -56A18 18 0 0 1 59.1 -56L59.1 -34.21A66 66 0 0 1 3.04 31.04A2.5 2.5 0 0 1 0.18 28.28A27.5 27.5 0 0 1 3.92 17.28A134.7 134.7 0 0 0 23.1 -52L23.1 -56Z"
            />
            <path
              className="gl g-ya"
              d="M139.1 -56A18 18 0 0 1 175.1 -56L175.1 -44A44 44 0 0 1 131.1 0L123.1 0A44 44 0 0 1 79.1 -44L79.1 -118A18 18 0 0 1 115.1 -118L115.1 -45A12 12 0 0 0 127.1 -33L127.1 -33A12 12 0 0 0 139.1 -45Z"
            />
            <path
              className="gl g-b"
              d="M343.1 -56A18 18 0 0 1 379.1 -56L379.1 -44A44 44 0 0 1 335.1 0L243.1 0A44 44 0 0 1 202.25 -60.34A4 4 0 0 1 209.58 -60.57A48.14 48.14 0 0 0 253.1 -33L331.1 -33A12 12 0 0 0 343.1 -45Z"
            />
          </g>
          <path className="wd-dot d1" d="M136.92 11L154.6 28.68L136.92 46.36L119.25 28.68Z" />
          <path className="wd-dot d2" d="M177.28 11L194.96 28.68L177.28 46.36L159.6 28.68Z" />
          <path className="wd-dot d3" d="M289.1 11L306.78 28.68L289.1 46.36L271.42 28.68Z" />
        </g>
        <g className="mk">
          <circle className="mk-ring" cx="437.1" cy="-26.93" r="58" vectorEffect="non-scaling-stroke" />
          <path className="mk-fill" fill="#16C7A8" mask="url(#ob-mk-mask)" d={MARK} />
          <g mask="url(#ob-mk-mask)">
            <rect className="mk-sweep" x="492" y="-120" width="44" height="190" fill="url(#ob-shine)" />
          </g>
          <path className="mk-line" pathLength={1} d={MARK} />
        </g>
      </svg>
    </div>
  );
}

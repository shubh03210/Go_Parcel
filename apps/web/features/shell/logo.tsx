// Horizontal lockup for the header (Design Brief §3.1 (b)): mark left, wordmark right, no line.
// The mark is an interim flat SVG drawn from assets/brand/goparcel-logo.png until the design pass (DD-1)
// delivers the vector redraw; the wordmark is set in Manrope.
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2">
      {/* eslint-disable-next-line @next/next/no-img-element -- static SVG; next/image would add JavaScript (TD-13) */}
      <img src="/brand/goparcel-mark.svg" alt="" width={size} height={size} />
      <span className="text-h2 font-extrabold tracking-tight" aria-hidden="true">
        <span className="text-primary">Go</span>
        <span className="text-dark">Parcel</span>
      </span>
    </span>
  );
}

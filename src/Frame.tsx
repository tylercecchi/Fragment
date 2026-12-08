import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { FRAMES, type Device, type Region } from "../shared/types";

/** Shows `children` (an element sized to the device) scaled to fit the available width. */
function Scaled({ device, children }: { device: Device; children: ReactNode }) {
  const { width, height } = FRAMES[device];
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(([entry]) => setScale(entry!.contentRect.width / width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  return (
    <div ref={ref} className="scaled" style={{ aspectRatio: `${width} / ${height}` }}>
      {scale > 0 && (
        <div style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }}>{children}</div>
      )}
    </div>
  );
}

/** Drafts are model-written HTML, so the iframe gets no permissions at all. */
export function DraftIframe({ url, title, style }: { url: string; title: string; style?: CSSProperties }) {
  return (
    <iframe
      src={url}
      title={title}
      sandbox=""
      className="draft-iframe"
      tabIndex={-1}
      style={{ pointerEvents: "none", ...style }}
    />
  );
}

/**
 * A design shown live, as its HTML, so it stays sharp at any screen resolution. A screen fits its
 * width to the space it has (never larger than its true width); a flow's strip fits its height.
 */
export function LiveDesign({ url, title, width, height, fit = "width", stripHeight = 340 }: {
  url: string; title: string; width: number; height: number; fit?: "width" | "height"; stripHeight?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(fit === "height" ? stripHeight / height : 1);
  useEffect(() => {
    if (fit === "height") { setScale(stripHeight / height); return; }
    const element = ref.current!;
    const observer = new ResizeObserver(([entry]) => {
      // Within a few pixels of its true width, show it at exactly 1:1: any resampling softens it.
      const fit = entry!.contentRect.width / width;
      setScale(fit >= 0.985 ? 1 : fit);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit, width, height, stripHeight]);
  const box = fit === "height" ? { width: width * scale, height: stripHeight } : { width: "100%", aspectRatio: `${width} / ${height}` };
  return (
    <div ref={ref} className="live-design" style={box}>
      <DraftIframe url={url} title={title} style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }} />
    </div>
  );
}

export function Frame({ device, children }: { device: Device; children: ReactNode }) {
  return <Scaled device={device}>{children}</Scaled>;
}

/** A region of a draft, cut from its screenshot. Used wherever a point or mix part is listed. */
export function RegionThumb({ screenshotUrl, region, device, width = 120 }: { screenshotUrl: string | null; region: Region | null; device: Device; width?: number }) {
  if (!screenshotUrl) return null;
  const frame = FRAMES[device];
  const area = region ?? { x: 0, y: 0, width: frame.width, height: frame.height };
  const scale = width / area.width;
  return (
    <span
      className="region-thumb"
      aria-hidden="true"
      style={{
        width,
        height: Math.min(area.height * scale, width * 1.2),
        backgroundImage: `url(${screenshotUrl})`,
        backgroundSize: `${frame.width * scale}px auto`,
        backgroundPosition: `${-area.x * scale}px ${-area.y * scale}px`,
      }}
    />
  );
}

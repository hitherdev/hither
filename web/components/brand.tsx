import { useEffect, useRef } from "react";

import { startDitherTrail } from "../lib/dither-trail";

/** Brush-painted product mark. */
export function BrushMark({ size }: { size?: number }) {
  return (
    <span
      className="brush-mark"
      style={size ? ({ "--mark-size": `${size}px` } as never) : undefined}
      aria-hidden="true"
    />
  );
}

/**
 * A dithered illustration in the palette's art color. It renders as a CSS
 * mask first, then a canvas adds a trail that follows the pointer.
 */
export function Dither({
  art,
  className,
  fit,
  align,
  palette,
}: {
  art: string;
  className?: string;
  fit?: "contain";
  align?: "right";
  palette?: string | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const repaint = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Mounts and tears down the imperative canvas dither animation on host.current.
  useEffect(() => {
    if (!host.current) {
      return;
    }
    const trail = startDitherTrail(
      host.current,
      `/art/${art}.png`,
      fit ?? "cover",
      align ?? "center"
    );
    if (!trail) {
      return;
    }
    repaint.current = trail.repaint;
    return () => {
      repaint.current = null;
      trail.stop();
    };
  }, [art, fit, align]);
  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Repaints the existing canvas when the landing theme changes.
  useEffect(() => {
    if (palette) {
      repaint.current?.();
    }
  }, [palette]);
  return (
    <div
      ref={host}
      className={className ? `dither ${className}` : "dither"}
      data-art={art}
      data-fit={fit}
      data-align={align}
      aria-hidden="true"
    />
  );
}

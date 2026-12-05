import { useEffect, useRef, useState } from "react";

export function LandingArt({
  src,
  className,
  width,
  height,
}: {
  src: string;
  className: string;
  width?: number;
  height?: number;
}) {
  const image = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(false);

  // oxlint-disable-next-line hither/no-unreasoned-state-sync -- Defers decorative downloads until the art reaches the viewport.
  useEffect(() => {
    const element = image.current;
    if (!element) {
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  return (
    <img
      ref={image}
      src={visible ? src : undefined}
      alt=""
      className={className}
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
    />
  );
}

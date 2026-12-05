import { BrushMark } from "./brand";

export function SiteBrand() {
  return (
    <a
      href="/"
      className="text-foreground font-heading inline-flex items-center gap-[9px] font-serif text-[1.3125rem]"
      aria-label="Hither home"
    >
      <BrushMark size={26} />
      Hither
    </a>
  );
}

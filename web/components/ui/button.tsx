import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import * as Slot from "radix-ui/slot";
import * as React from "react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 inline-flex shrink-0 items-center justify-center gap-2 rounded-[6px] border border-transparent text-[0.8125rem] leading-[calc(20/14)] font-medium whitespace-nowrap shadow-none transition-[background-color,border-color,box-shadow] duration-150 outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary border-primary text-primary-foreground shadow-[0_1px_2px_#0002] hover:bg-[color-mix(in_srgb,var(--accent)_88%,var(--ink))] active:bg-[color-mix(in_srgb,var(--accent)_80%,var(--ink))] active:shadow-[inset_0_1px_3px_#0003]",
        "destructive-outline":
          "text-destructive hover:border-destructive border-[color-mix(in_srgb,var(--danger)_40%,var(--rule))] bg-transparent hover:bg-[color-mix(in_srgb,var(--danger)_8%,var(--card))]",
        destructive:
          "bg-destructive hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40 text-white",
        outline:
          "bg-card text-foreground border-border hover:bg-secondary hover:border-muted-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost: "text-muted-foreground hover:bg-secondary hover:text-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        site: "h-9 rounded-md px-4 py-2 text-sm leading-5 has-[>svg]:px-3",
        xs: "h-6 gap-1 px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 px-3 has-[>svg]:px-2.5",
        lg: "h-auto rounded-md px-6 py-3 text-base leading-[1.6] font-semibold has-[>svg]:px-6",
        icon: "size-9",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    compoundVariants: [
      {
        variant: "outline",
        size: "lg",
        className: "px-5 py-[11px] font-normal",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };

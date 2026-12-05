// Adapted from shadcn's Radix field registry item.
import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export function Field({ className, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="field" className={cn("grid gap-2", className)} {...props} />
  );
}

export function FieldDescription(props: ComponentProps<"p">) {
  return (
    <p
      data-slot="field-description"
      className="text-muted-foreground text-sm"
      {...props}
    />
  );
}

export function FieldError({
  errors,
  ...props
}: ComponentProps<"p"> & { errors?: { message?: string }[] }) {
  return (
    <p
      data-slot="field-error"
      role="alert"
      className="text-destructive text-sm"
      {...props}
    >
      {errors?.map((error) => error.message).join(" ")}
    </p>
  );
}

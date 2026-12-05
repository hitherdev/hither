import { cva } from "class-variance-authority";
import type { VariantProps } from "class-variance-authority";
import { Tabs as TabsPrimitive } from "radix-ui";
import type * as React from "react";

import { cn } from "@/lib/utils";

// `pill` is a segmented control; `line` underlines the active tab.
const tabsListVariants = cva("flex gap-1", {
  variants: {
    variant: {
      pill: "bg-secondary w-fit rounded-full p-1",
      line: "border-b",
    },
  },
  defaultVariants: { variant: "pill" },
});

const tabsTriggerVariants = cva("text-muted-foreground min-h-11", {
  variants: {
    variant: {
      pill: "data-[state=active]:bg-card data-[state=active]:text-foreground rounded-full px-3.5 py-1.5 text-[0.8125rem] data-[state=active]:shadow-[0_1px_2px_rgb(0_0_0/10%)]",
      line: "data-[state=active]:border-primary data-[state=active]:text-primary border-b-2 border-transparent px-4 py-2.5 text-[0.875rem] focus-visible:-outline-offset-2",
    },
  },
  defaultVariants: { variant: "pill" },
});

function Tabs(props: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" {...props} />;
}

function TabsList({
  className,
  variant,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  );
}

function TabsTrigger({
  className,
  variant,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> &
  VariantProps<typeof tabsTriggerVariants>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(tabsTriggerVariants({ variant }), className)}
      {...props}
    />
  );
}

function TabsContent(
  props: React.ComponentProps<typeof TabsPrimitive.Content>
) {
  return <TabsPrimitive.Content data-slot="tabs-content" {...props} />;
}

export { Tabs, TabsList, TabsTrigger, TabsContent };

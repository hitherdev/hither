import { useRouteContext } from "@tanstack/react-router";

/**
 * The page origin and whether the visitor is on a phone. The root route
 * resolves both per request, so server rendering and hydration agree without
 * a post-paint correction.
 */
export function useVisitor() {
  return useRouteContext({
    from: "__root__",
    select: (context) => context.visitor,
  });
}

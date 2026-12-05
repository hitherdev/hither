import { createFileRoute } from "@tanstack/react-router";
import type { SearchSchemaInput } from "@tanstack/react-router";

import { DeviceConsole } from "../components/device-console";
import type { Pane } from "../components/device-console";
import { loadDashboard } from "../lib/console.functions";

interface DashboardSearch {
  pane?: Pane;
  item?: string;
}
const panes = new Set<Pane>([
  "home",
  "devices",
  "agents",
  "activity",
  "helper",
  "guide",
]);

export const Route = createFileRoute("/dashboard")({
  validateSearch: ({
    pane = "home",
    item,
  }: DashboardSearch & SearchSchemaInput) => {
    if (!panes.has(pane)) {
      throw new Error("Invalid pane search parameter");
    }
    if (item !== undefined && (typeof item !== "string" || item.length > 64)) {
      throw new Error("Invalid item search parameter");
    }
    return { pane, item };
  },
  loader: async ({ cause }) => await loadDashboard({ data: cause !== "stay" }),
  component: Page,
});
function Page() {
  const { pane, item } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { account, snapshot } = Route.useLoaderData();
  return (
    <DeviceConsole
      account={account}
      initialSnapshot={snapshot ?? undefined}
      pane={pane}
      item={item}
      changePane={async (next, nextItem) =>
        await navigate({ search: { pane: next, item: nextItem } })
      }
    />
  );
}

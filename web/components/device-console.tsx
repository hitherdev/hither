import {
  Activity,
  AlertCircle,
  Bot,
  BookOpen,
  CheckCircle2,
  House,
  LogOut,
  Monitor,
  PlusCircle,
  RefreshCw,
  X,
} from "lucide-react";
import type { ReactNode } from "react";

import type {
  ActivityPage,
  ConsoleAct,
  ConsoleData,
} from "../lib/console-client";
import type { loadConsoleAccount } from "../lib/console.functions";
import { useConsole, useConsoleActivity } from "../lib/use-console";
import { AccountSignIn } from "./account-signin";
import { ConsoleActivity } from "./console-activity";
import type { ActivityFeed } from "./console-activity";
import { ConsoleAgents } from "./console-agents";
import { ConsoleLoading } from "./console-common";
import { ConsoleComputers } from "./console-computers";
import { ConsoleHome } from "./console-home";
import { HelperPane, GuidePane } from "./console-resources";
import { SiteBrand } from "./site-brand";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "./ui/sidebar";

type Account = Awaited<ReturnType<typeof loadConsoleAccount>>;
export type Pane =
  | "home"
  | "devices"
  | "agents"
  | "activity"
  | "helper"
  | "guide";
export interface Navigation {
  pane: Pane;
  item?: string;
  changePane: (pane: Pane, item?: string) => void;
}
export interface Actions {
  act: ConsoleAct;
  busy: boolean;
}
const mainPanes = [
  { id: "home" as const, label: "Home", icon: House },
  { id: "devices" as const, label: "Computers", icon: Monitor },
  { id: "agents" as const, label: "Agents", icon: Bot },
  { id: "activity" as const, label: "Activity", icon: Activity },
];
const morePanes = [
  { id: "helper" as const, label: "Add a computer", icon: PlusCircle },
  { id: "guide" as const, label: "Guides", icon: BookOpen },
];

export function DeviceConsole({
  account,
  initialSnapshot,
  initialActivity,
  ...navigation
}: {
  account: Account;
  initialSnapshot?: ConsoleData;
  initialActivity?: ActivityPage;
} & Navigation) {
  if (account.user) {
    return (
      <SignedInConsole
        user={account.user}
        initialSnapshot={initialSnapshot}
        initialActivity={initialActivity}
        {...navigation}
      />
    );
  }
  if (navigation.pane !== "helper" && navigation.pane !== "guide") {
    return (
      <AccountSignIn
        configured={account.configured}
        googleEnabled={account.googleEnabled}
        otpEnabled={account.otpEnabled}
        continueTo="/dashboard"
      />
    );
  }
  return (
    <ConsoleFrame {...navigation}>
      {navigation.pane === "helper" ? (
        <HelperPane
          signedIn={false}
          signIn={() => {
            navigation.changePane("home");
          }}
        />
      ) : (
        <GuidePane navigate={navigation.changePane} />
      )}
    </ConsoleFrame>
  );
}
function SignedInConsole({
  user,
  initialSnapshot,
  initialActivity,
  ...navigation
}: {
  user: NonNullable<Account["user"]>;
  initialSnapshot?: ConsoleData;
  initialActivity?: ActivityPage;
} & Navigation) {
  const { snapshot, act, busy, message, error, dismissMessage, logout } =
    useConsole(user.id, initialSnapshot);
  const history = useConsoleActivity(
    user.id,
    initialActivity,
    showsActivity(navigation.pane)
  );
  const feed: ActivityFeed = {
    entries: history.data?.pages.flatMap((page) => page.entries),
    error: history.error?.message ?? null,
    hasMore: history.hasNextPage,
    loadingMore: history.isFetchingNextPage,
    loadMore: () => {
      void history.fetchNextPage();
    },
    retry: () => {
      void history.refetch();
    },
  };
  return (
    <ConsoleFrame
      {...navigation}
      user={user}
      data={snapshot.data}
      logout={logout}
    >
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {message && (
        <Alert role="status" className="mb-4">
          <CheckCircle2 className="text-[var(--ok)]" />
          <AlertDescription className="flex items-start justify-between gap-2">
            <span>{message}</span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Dismiss confirmation"
              onClick={dismissMessage}
            >
              <X />
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {snapshot.isError && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{snapshot.error.message}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={async () => await snapshot.refetch()}
            >
              <RefreshCw />
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <ConsoleContent
        {...navigation}
        user={user}
        data={snapshot.data}
        feed={feed}
        act={act}
        busy={busy}
      />
    </ConsoleFrame>
  );
}
/** Only Home and Activity show history, so only they load it. */
function showsActivity(pane: Pane): boolean {
  return pane === "home" || pane === "activity";
}

function navCount(data: ConsoleData | undefined, pane: Pane) {
  if (!data) {
    return null;
  }
  if (pane === "devices") {
    return data.devices.length;
  }
  if (pane === "agents") {
    return data.agents.filter((a) => !a.revoked_at).length;
  }
  return null;
}
type ConsoleSidebarProps = Navigation & {
  user?: NonNullable<Account["user"]>;
  data?: ConsoleData;
  logout?: () => void;
};

function ConsoleFrame({
  children,
  ...sidebar
}: ConsoleSidebarProps & { children: ReactNode }) {
  return (
    <SidebarProvider className="console-shell text-foreground bg-paper min-h-[100svh] font-sans text-[0.875rem] leading-[1.55]">
      <ConsoleSidebar {...sidebar} />
      <div className="min-w-0 flex-1">
        <header className="bg-sidebar flex items-center justify-between gap-2 border-b px-4 py-3 md:hidden">
          <SiteBrand />
          <SidebarTrigger
            className="text-foreground size-9 rounded-md text-[0.875rem] leading-5"
            aria-label="Open dashboard navigation"
          />
        </header>
        <main className="console-main md:narrow:px-6 md:narrow:pt-7 md:narrow:pb-14 w-full max-w-[1180px] min-w-0 px-11 pt-9 pb-16 max-md:px-4 max-md:pt-[22px] max-md:pb-10">
          <div key={sidebar.pane} className="animate-fade-in">
            {children}
          </div>
        </main>
      </div>
    </SidebarProvider>
  );
}

function ConsoleSidebar({
  pane,
  changePane,
  user,
  data,
  logout,
}: ConsoleSidebarProps) {
  const { setOpenMobile } = useSidebar();
  const navButton = ({
    id,
    label,
    icon: Icon,
  }: (typeof mainPanes)[number] | (typeof morePanes)[number]) => {
    const count = navCount(data, id);
    return (
      <SidebarMenuItem key={id}>
        <SidebarMenuButton
          type="button"
          isActive={pane === id}
          aria-current={pane === id ? "page" : undefined}
          className="h-9 pr-9 data-[active=true]:bg-[var(--accent-soft)]"
          onClick={() => {
            setOpenMobile(false);
            changePane(id);
          }}
        >
          <Icon aria-hidden="true" />
          <span>{label}</span>
        </SidebarMenuButton>
        {count !== null && (
          <SidebarMenuBadge className="bg-background peer-data-[size=default]/menu-button:top-2">
            {count}
          </SidebarMenuBadge>
        )}
      </SidebarMenuItem>
    );
  };
  return (
    <Sidebar>
      <SidebarHeader className="px-6 pt-6 pb-4">
        <SiteBrand />
      </SidebarHeader>
      <SidebarContent className="px-3">
        <nav aria-label="Dashboard" className="grid gap-3">
          <SidebarMenu>{mainPanes.map(navButton)}</SidebarMenu>
          <SidebarSeparator />
          <SidebarMenu>{morePanes.map(navButton)}</SidebarMenu>
        </nav>
      </SidebarContent>
      <SidebarFooter className="gap-3 border-t px-3 py-4">
        {user && (
          <div className="flex min-w-0 items-center gap-[11px] px-1.5">
            <span
              className="bg-primary text-primary-foreground grid size-8 shrink-0 place-items-center rounded-[8px] font-semibold"
              aria-hidden="true"
            >
              {((user.name || user.email)[0] ?? "?").toUpperCase()}
            </span>
            <div className="min-w-0">
              <strong className="block truncate text-[0.8125rem] font-semibold">
                {user.name || "Your account"}
              </strong>
              <small className="text-muted-foreground block truncate text-[0.75rem]">
                {user.email}
              </small>
            </div>
          </div>
        )}
        {user && (
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={logout}>
              <LogOut />
              Sign out
            </Button>
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
function ConsoleContent({
  pane,
  item,
  changePane,
  user,
  data,
  feed,
  ...actions
}: Navigation &
  Actions & {
    user: NonNullable<Account["user"]>;
    data: ConsoleData | undefined;
    feed: ActivityFeed;
  }) {
  if (pane === "helper") {
    return (
      <HelperPane
        data={data}
        signedIn
        signIn={() => {
          changePane("home");
        }}
      />
    );
  }
  if (pane === "guide") {
    return <GuidePane navigate={changePane} />;
  }
  if (!data) {
    return <ConsoleLoading />;
  }
  const navigation = { pane, item, changePane };
  if (pane === "devices") {
    return <ConsoleComputers data={data} {...navigation} {...actions} />;
  }
  if (pane === "agents") {
    return <ConsoleAgents data={data} {...navigation} {...actions} />;
  }
  if (pane === "activity") {
    return <ConsoleActivity data={data} feed={feed} />;
  }
  return (
    <ConsoleHome
      data={data}
      feed={feed}
      firstName={(user.name || "").split(" ")[0] ?? ""}
      {...navigation}
    />
  );
}

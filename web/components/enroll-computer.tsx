import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, LoaderCircle, Plus, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState } from "react";

import { consoleRequest } from "../lib/console-client";
import type { Enrollment, ConsoleData } from "../lib/console-client";
import { useVisitor } from "../lib/visitor";
import { InstallHelper } from "./install-helper";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";

/**
 * Whether the pending setup added its computer. While the dialog is open it
 * asks about that one enrollment, then refreshes the dashboard once.
 */
function useEnrollmentSaved(
  data: ConsoleData | undefined,
  pending: Enrollment | null,
  open: boolean
): boolean {
  const cache = useQueryClient();
  const id = pending?.id ?? null;
  const known = Boolean(
    id && data?.enrollments.some((e) => e.id === id && Boolean(e.device_id))
  );
  const status = useQuery({
    queryKey: ["enrollment-status", id],
    queryFn: async () => {
      const result = await consoleRequest("enrollment-status", { id: id! });
      if (result.state === "saved") {
        await cache.invalidateQueries({ queryKey: ["console"] });
      }
      return result;
    },
    enabled: open && id !== null && !known,
    // No answer yet, including a failed first request, keeps asking too.
    refetchInterval: (query) =>
      (query.state.data?.state ?? "pending") === "pending" ? 3000 : false,
    retry: 1,
  });
  return known || status.data?.state === "saved";
}

export function EnrollComputer({
  data,
  label = "Add a computer",
  variant = "default",
}: {
  data: ConsoleData | undefined;
  label?: string;
  variant?: "default" | "outline";
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Enrollment | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { phone } = useVisitor();
  const finished = useEnrollmentSaved(data, pending, open);
  async function begin() {
    setOpen(true);
    if (pending && pending.expiresAt > Date.now() && !finished) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      setPending(await consoleRequest("enrollment", {}));
    } catch (error_) {
      setError(
        error_ instanceof Error ? error_.message : "Could not start setup."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant={variant} onClick={begin}>
          <Plus size={16} />
          {label}
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out fixed inset-0 z-50 bg-[#0008]" />
        <Dialog.Content className="text-foreground bg-card data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out shadow-card fixed top-1/2 left-1/2 z-[51] max-h-[calc(100svh-48px)] w-[min(620px,calc(100vw-32px))] -translate-1/2 overflow-y-auto rounded-[10px] border p-6.5 font-sans text-[0.875rem] leading-[1.55] max-md:p-5.5">
          <Dialog.Title className="mr-10 mb-1.5 font-sans text-[1.1875rem] leading-[1.4] font-semibold">
            Add a computer
          </Dialog.Title>
          <Dialog.Description className="text-muted-foreground mt-2 mr-10 mb-[22px] max-w-[76ch] text-[0.75rem]">
            Run setup on the computer you want to add. Agents already connected
            there keep their access.
          </Dialog.Description>
          <Dialog.Close asChild>
            <Button
              variant="ghost"
              size="icon"
              className="absolute top-[17px] right-[17px]"
              aria-label="Close setup"
            >
              <X />
            </Button>
          </Dialog.Close>
          {finished ? (
            <Alert role="status" className="mt-4">
              <CheckCircle2 className="text-[var(--ok)]" aria-hidden="true" />
              <AlertTitle>
                <h2 className="mb-1.5 font-sans text-[1rem] leading-[1.4] font-semibold">
                  Computer added
                </h2>
              </AlertTitle>
              <AlertDescription>
                <p className="text-muted-foreground mb-4 max-w-[76ch]">
                  Choose this computer under Computers to manage its agents and
                  permissions.
                </p>
                <Dialog.Close asChild>
                  <Button>Close</Button>
                </Dialog.Close>
              </AlertDescription>
            </Alert>
          ) : (
            <>
              {busy && (
                <Alert role="status" className="mt-4">
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                  <AlertDescription>Preparing your setup…</AlertDescription>
                </Alert>
              )}
              {pending && <EnrollmentSteps pending={pending} phone={phone} />}
            </>
          )}
          {error && (
            <Alert variant="destructive" className="mt-4">
              <AlertDescription>
                {error}
                <Button variant="outline" onClick={begin}>
                  Try again
                </Button>
              </AlertDescription>
            </Alert>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function EnrollmentSteps({
  pending,
  phone,
}: {
  pending: Enrollment;
  phone: boolean;
}) {
  return (
    <div>
      <InstallHelper
        setupCode={pending.setupCode}
        command={pending.installCommand}
        windowsCommand={pending.windowsInstallCommand}
        phone={phone}
      />
      <Alert role="status" className="mt-5">
        <LoaderCircle className="animate-spin" aria-hidden="true" />
        <AlertDescription className="flex flex-wrap items-center justify-between gap-x-3">
          Waiting for local approval
          <span className="text-xs">
            Expires {new Date(pending.expiresAt).toLocaleTimeString()}
          </span>
        </AlertDescription>
      </Alert>
      <p className="text-muted-foreground my-3 max-w-[76ch] text-[0.75rem] leading-[1.6]">
        This lets your account manage access. Choose each new agent's
        permissions in the dashboard.
      </p>
    </div>
  );
}

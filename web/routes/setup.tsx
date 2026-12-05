import { createFileRoute } from "@tanstack/react-router";

import { GuestSetup } from "../components/guest-setup";

export const Route = createFileRoute("/setup")({ component: GuestSetup });

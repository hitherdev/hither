import { defineRelations } from "drizzle-orm";

import * as schema from "./schema";

export const relations = defineRelations(schema, (r) => ({
  authSession: {
    user: r.one.authUser({ from: r.authSession.userId, to: r.authUser.id }),
  },
  authAccount: {
    user: r.one.authUser({ from: r.authAccount.userId, to: r.authUser.id }),
  },
  deviceAccounts: {
    device: r.one.devices({
      from: r.deviceAccounts.device_id,
      to: r.devices.id,
    }),
    account: r.one.authUser({
      from: r.deviceAccounts.account_id,
      to: r.authUser.id,
    }),
  },
  deviceEnrollments: {
    device: r.one.devices({
      from: r.deviceEnrollments.device_id,
      to: r.devices.id,
    }),
    account: r.one.authUser({
      from: r.deviceEnrollments.account_id,
      to: r.authUser.id,
    }),
  },
  deviceFolders: {
    device: r.one.devices({
      from: r.deviceFolders.device_id,
      to: r.devices.id,
    }),
  },
  agents: {
    account: r.one.authUser({ from: r.agents.account_id, to: r.authUser.id }),
    connections: r.many.connections({
      from: r.agents.id,
      to: r.connections.agent_id,
    }),
  },
  connections: {
    agent: r.one.agents({ from: r.connections.agent_id, to: r.agents.id }),
    device: r.one.devices({ from: r.connections.device_id, to: r.devices.id }),
    extensionAccount: r.one.authUser({
      from: r.connections.extension_requested_by_account,
      to: r.authUser.id,
    }),
    folders: r.many.connectionFolders({
      from: r.connections.id,
      to: r.connectionFolders.connection_id,
    }),
  },
  connectionFolders: {
    connection: r.one.connections({
      from: r.connectionFolders.connection_id,
      to: r.connections.id,
    }),
    folder: r.one.deviceFolders({
      from: r.connectionFolders.folder_id,
      to: r.deviceFolders.id,
    }),
  },
}));

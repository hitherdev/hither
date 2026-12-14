import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Records every live connection of this machine in the helper's own approval
 * record, as `hither pair` does when the person approves at the machine.
 * Tests that approve through the raw device API skip the helper, so they
 * record here before the real helper runs a call.
 */
export async function recordLocalApprovals(url, deviceToken, stateDir) {
  const response = await fetch(`${url}/api/device/connections`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${deviceToken}`,
    },
    body: "{}",
  });
  const reply = await response.json();
  if (!response.ok) {
    throw new Error(`/api/device/connections: ${reply.error}`);
  }
  const path = join(stateDir, "approvals.json");
  let record = { grants: {}, sharing: null };
  try {
    record = JSON.parse(await readFile(path, "utf-8"));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
  for (const connection of reply.connections) {
    record.grants[connection.grantId] = {
      agentName: connection.agentName,
      permissions: connection.permissions,
      expiresAt: connection.expiresAt ?? null,
      mcpServers: connection.mcpServers ?? null,
      folders: connection.folders,
    };
  }
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
  await rename(temporary, path);
}

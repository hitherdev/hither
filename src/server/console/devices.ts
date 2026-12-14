import { and, count, eq, exists, gt, isNull, ne, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { z } from "zod";

import { ApiError } from "../../shared/api-error";
import { sharingSchema } from "../../shared/sharing";
import type { Sharing } from "../../shared/sharing";
import { liveDeviceToken } from "../auth";
import { applySharing } from "../connections/sharing";
import { database } from "../db/client";
import { toCredentialWire } from "../db/contracts";
import {
  devices,
  deviceAccounts,
  deviceEnrollments,
  authUser,
} from "../db/schema";
import { bearer, body, hash, json, randomToken } from "../http";
import { setupCommands } from "../setup-commands";
import { consoleInputs } from "./contracts";

export function ownedDevice(
  db: ReturnType<typeof database>,
  accountId: string,
  deviceId: string
) {
  return exists(
    db
      .select({ id: devices.id })
      .from(deviceAccounts)
      .innerJoin(devices, eq(devices.id, deviceAccounts.device_id))
      .where(
        and(eq(deviceAccounts.account_id, accountId), eq(devices.id, deviceId))
      )
  );
}
export async function enrollmentStatus(
  env: Env,
  accountId: string,
  input: unknown
) {
  const { id } = consoleInputs["enrollment-status"].parse(input);
  const row = await database(env)
    .select({
      device_id: deviceEnrollments.device_id,
      expires_at: deviceEnrollments.expires_at,
    })
    .from(deviceEnrollments)
    .where(
      and(
        eq(deviceEnrollments.id, id),
        eq(deviceEnrollments.account_id, accountId)
      )
    )
    .get();
  if (!row) {
    throw new ApiError("enrollment_not_found", 404);
  }
  if (row.device_id) {
    return { state: "saved" as const, deviceId: row.device_id };
  }
  return {
    state:
      row.expires_at.getTime() <= Date.now()
        ? ("expired" as const)
        : ("pending" as const),
  };
}
export async function startEnrollment(
  env: Env,
  accountId: string,
  origin: string
) {
  const active = await database(env)
    .select({ n: count() })
    .from(deviceEnrollments)
    .where(
      and(
        eq(deviceEnrollments.account_id, accountId),
        isNull(deviceEnrollments.used_at),
        gt(deviceEnrollments.expires_at, new Date())
      )
    )
    .get();
  if ((active?.n ?? 0) >= 5) {
    throw new ApiError("too_many_pending_devices", 429);
  }
  const id = crypto.randomUUID();
  const code = randomToken(6).toUpperCase();
  const expiresAt = Date.now() + 600_000;
  await database(env)
    .insert(deviceEnrollments)
    .values({
      id,
      account_id: accountId,
      code_hash: await hash(code),
      expires_at: new Date(expiresAt),
    });
  return toCredentialWire({
    id,
    code,
    expiresAt,
    existingCommand: `hither enroll ${code}`,
    ...setupCommands(origin, code, true),
  });
}
function enrollmentQuery(db: ReturnType<typeof database>, codeHash: string) {
  return db
    .select({
      id: deviceEnrollments.id,
      account_id: deviceEnrollments.account_id,
      email: authUser.email,
    })
    .from(deviceEnrollments)
    .innerJoin(authUser, eq(authUser.id, deviceEnrollments.account_id))
    .where(
      and(
        eq(deviceEnrollments.code_hash, codeHash),
        isNull(deviceEnrollments.used_at),
        gt(deviceEnrollments.expires_at, new Date())
      )
    );
}

type EnrollmentRow = Awaited<ReturnType<typeof enrollmentQuery>>[number];

function validEnrollment(row: EnrollmentRow | undefined) {
  if (!row?.id) {
    throw new ApiError("invalid_or_expired_code", 404);
  }
  return { ...row, id: row.id };
}
export async function inspectEnrollment(request: Request, env: Env) {
  const { code } = z
    .object({ code: z.string().regex(/^[a-fA-F0-9]{12}$/) })
    .parse(await body(request));
  const query = enrollmentQuery(database(env), await hash(code.toUpperCase()));
  const row = validEnrollment(await query.get());
  return json({
    accountId: row.account_id,
    accountEmail: row.email,
    requestedAccess:
      "Add this machine to this account. Existing agent connections keep their permissions and expiry. Browser approval remains separate.",
  });
}
export async function confirmEnrollment(request: Request, env: Env) {
  const input = z
    .object({
      code: z.string().regex(/^[a-fA-F0-9]{12}$/),
      name: z.string().min(1).max(100),
      deviceToken: z.string().min(40).max(200).optional(),
      // What the person at the machine let this account give other agents.
      sharing: sharingSchema.optional(),
    })
    .strict()
    .parse(await body(request));
  const token = bearer(request);
  const db = database(env);
  const query = enrollmentQuery(db, await hash(input.code.toUpperCase()));
  const { row, existing } = await enrollmentAndComputer(db, query, token);
  if (!existing && !input.deviceToken) {
    throw new ApiError("device_token_required", 400);
  }
  checkOwner(row.account_id, existing?.account_id, input.sharing);
  const deviceId = existing?.id ?? crypto.randomUUID();
  const result = await db
    .update(deviceEnrollments)
    .set({ used_at: new Date() })
    .where(
      and(
        eq(deviceEnrollments.id, row.id),
        isNull(deviceEnrollments.used_at),
        gt(deviceEnrollments.expires_at, new Date())
      )
    )
    .run();
  if (result.meta.changes !== 1) {
    throw new ApiError("code_already_used", 409);
  }
  return await finishEnrollment(env, row, deviceId, input, existing);
}
/** A machine joins one account, and its sharing limit names that account. */
function checkOwner(
  account: string,
  current: string | null | undefined,
  sharing: Sharing | undefined
) {
  if (current && current !== account) {
    throw new ApiError("device_belongs_to_another_account", 403);
  }
  if (sharing && sharing.account !== account) {
    throw new ApiError("sharing_account_mismatch", 409);
  }
}
async function enrollmentAndComputer(
  db: ReturnType<typeof database>,
  query: ReturnType<typeof enrollmentQuery>,
  token: string
) {
  if (!token) {
    return { row: validEnrollment(await query.get()), existing: null };
  }
  const [[enrollment], [existing]] = await db.batch([
    query,
    db
      .select({
        id: sql<string>`${devices.id}`.as("device_id"),
        name: devices.name,
        account_id: deviceAccounts.account_id,
      })
      .from(devices)
      .leftJoin(deviceAccounts, eq(deviceAccounts.device_id, devices.id))
      .where(await liveDeviceToken(token)),
  ]);
  return { row: validEnrollment(enrollment), existing: existing ?? null };
}

async function finishEnrollment(
  env: Env,
  row: {
    id: string;
    account_id: string;
  },
  deviceId: string,
  input: { name: string; deviceToken?: string; sharing?: Sharing },
  existing: { name: string } | null
) {
  const db = database(env);
  const attach = db
    .insert(deviceAccounts)
    .values({ device_id: deviceId, account_id: row.account_id })
    .onConflictDoNothing();
  const owner = db
    .select({ device_id: deviceAccounts.device_id })
    .from(deviceAccounts)
    .where(
      and(
        eq(deviceAccounts.device_id, deviceId),
        eq(deviceAccounts.account_id, row.account_id)
      )
    );
  const finish = db
    .update(deviceEnrollments)
    .set({ device_id: deviceId })
    .where(and(eq(deviceEnrollments.id, row.id), exists(owner)))
    .returning({ device_id: deviceEnrollments.device_id });
  const attached = existing
    ? (await db.batch([attach, finish]))[1]
    : (
        await db.batch([
          db.insert(devices).values({
            id: deviceId,
            name: input.name,
            token_hash: await hash(input.deviceToken!),
            protocol: 2,
          }),
          attach,
          finish,
        ])
      )[2];
  if (!attached[0]?.device_id) {
    throw new ApiError("device_belongs_to_another_account", 403);
  }
  if (input.sharing) {
    await applySharing(env, deviceId, input.sharing);
  }
  return json({ deviceId, name: existing?.name ?? input.name }, 201);
}
export async function deviceSettings(
  env: Env,
  accountId: string,
  input: unknown
) {
  const data = consoleInputs.device.parse(input);
  const db = database(env);
  const owned = db
    .select({ id: devices.id })
    .from(devices)
    .where(
      and(
        eq(devices.id, data.deviceId),
        ownedDevice(db, accountId, data.deviceId)
      )
    );
  const writes: BatchItem<"sqlite">[] = [];
  if (data.permissions) {
    writes.push(
      db
        .update(deviceAccounts)
        .set({ permissions: data.permissions })
        .where(
          and(
            eq(deviceAccounts.device_id, data.deviceId),
            eq(deviceAccounts.account_id, accountId),
            ownedDevice(db, accountId, data.deviceId),
            or(
              isNull(deviceAccounts.permissions),
              ne(deviceAccounts.permissions, data.permissions)
            )
          )
        )
    );
  }
  if (data.notifyAgents !== undefined) {
    writes.push(
      db
        .update(devices)
        .set({ notify_agents: data.notifyAgents })
        .where(
          and(
            eq(devices.id, data.deviceId),
            ownedDevice(db, accountId, data.deviceId)
          )
        )
    );
  }
  const [rows] = writes.length
    ? await db.batch([owned, ...writes])
    : [await owned];
  if (!rows.length) {
    throw new ApiError("device_not_found", 404);
  }
  if (data.permissions) {
    await env.DEVICES.getByName(data.deviceId).revokeSessions();
  }
  return { saved: true };
}

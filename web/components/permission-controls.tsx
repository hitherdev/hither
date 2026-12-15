import { useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import type {
  ConsoleInput,
  PermissionSettings,
} from "../../src/server/console/contracts";
import {
  defaultPermissions,
  insideFolder,
  narrowPermissions,
} from "../../src/shared/permissions";
import type { FolderScope, Permissions } from "../../src/shared/permissions";
import type { Folder, Grant, Rule } from "../lib/console-client";
import { PermissionPanel } from "./permission-panel";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";

export function ToolControls({
  value,
  onChange,
}: {
  value: Permissions;
  onChange: (permissions: Permissions) => void;
}) {
  return (
    <PermissionPanel
      value={value}
      onChange={(next) => {
        onChange(next);
      }}
      shellChoice={false}
    />
  );
}
function defaults(grant: Grant | undefined, rules: Rule[]): PermissionSettings {
  return {
    permissions: grant?.permissions ?? defaultPermissions,
    allow: rules
      .filter((r) => r.grant_id === grant?.id && r.mode === "allow")
      .map((r) => r.folder_id),
    block: rules
      .filter((r) => r.grant_id === grant?.id && r.mode === "block")
      .map((r) => r.folder_id),
  };
}
const choice = "flex items-center gap-[9px]";

type FolderSelection = PermissionSettings;
interface PermissionEditorProps {
  children?: ReactNode;
  rules: Rule[];
  folders: Folder[];
  busy: boolean;
  grant: Grant;
  save: (data: ConsoleInput<"permissions">) => Promise<void>;
}

export function PermissionEditor(props: PermissionEditorProps) {
  const { grant, rules, folders, busy } = props;
  const [selection, setSelection] = useState(() => defaults(grant, rules));
  const guest = grant.expires_at !== null;
  const effective = limitToApproved(
    limitGuestSelection(selection, guest),
    grant.approved_permissions
  );
  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    await props.save({ grantId: grant.id, ...effective });
  }
  return (
    <form className="px-5 pt-[18px] pb-5" onSubmit={submit}>
      <PermissionPanel
        temporary={guest}
        value={effective.permissions}
        onChange={(next) => {
          setSelection((s) => ({ ...s, permissions: next }));
        }}
      />
      <FolderAccess
        id={grant.id}
        limit={grant.folder_limit}
        folders={folders}
        selection={selection}
        change={(value) => {
          setSelection((s) => ({ ...s, ...value }));
        }}
      />
      <p className="text-muted-foreground my-3 max-w-[76ch] text-[0.75rem] leading-[1.6]">
        You can turn off anything here, or turn back on what was approved on the
        machine. To allow more, approve it in Hither on that machine.
      </p>
      <p className="text-muted-foreground my-3 max-w-[76ch] text-[0.75rem] leading-[1.6]">
        Sandboxed Terminal commands follow the same reading and changing
        choices. With full access, commands run as your computer user and ignore
        folder rules.
      </p>
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save permissions"}
        </Button>
        {props.children}
      </div>
    </form>
  );
}
/** The dashboard can't widen past what was approved at the computer. */
function limitToApproved(
  selection: PermissionSettings,
  approved: Permissions | null
): PermissionSettings {
  return {
    ...selection,
    permissions: narrowPermissions(
      approved ?? selection.permissions,
      selection.permissions
    ),
  };
}
function limitGuestSelection(
  selection: PermissionSettings,
  guest: boolean
): PermissionSettings {
  if (!guest) {
    return selection;
  }
  return {
    ...selection,
    permissions: narrowPermissions(selection.permissions, defaultPermissions),
  };
}
function FolderAccess({
  id,
  limit,
  folders,
  selection,
  change,
}: {
  id: string;
  limit: Grant["folder_limit"];
  folders: Folder[];
  selection: FolderSelection;
  change: (value: FolderSelection) => void;
}) {
  const { permissions, allow, block } = selection;
  const allowed = new Set(allow);
  const blocked = new Set(block);
  const narrowed =
    permissions.read === "selected" || permissions.write === "selected";
  // The same bound the server checks: allowed folders inside the machine's,
  // and its blocks kept. Locked choices say so beside them.
  const bounded = (["read", "write"] as const).some(
    (kind) =>
      permissions[kind] === "selected" &&
      limit?.permissions[kind] === "selected"
  );
  const canAllow = (f: Folder) =>
    !bounded ||
    (limit?.allow.some((root) => insideFolder(f.path, root)) ?? false);
  const keepsBlock = (f: Folder) =>
    limit?.block.some((path) => insideFolder(path, f.path)) ?? false;
  function toggle(folderId: string, checked: boolean, mode: "allow" | "block") {
    const update = (ids: string[]) =>
      checked
        ? [...new Set([...ids, folderId])]
        : ids.filter((x) => x !== folderId);
    const other = mode === "allow" ? "block" : "allow";
    change({
      ...selection,
      [mode]: update(selection[mode]),
      [other]: checked
        ? selection[other].filter((x) => x !== folderId)
        : selection[other],
    });
  }
  return (
    <fieldset className="mt-[22px] mb-5 flex flex-col gap-2.5">
      <legend className="mb-3 text-[0.75rem] font-semibold">
        Folder access for file tools
      </legend>
      {(["read", "write"] as const).map((kind) => (
        <ScopeChoice
          key={kind}
          id={`${id}-${kind}`}
          label={kind === "read" ? "Reading" : "Changing"}
          scope={permissions[kind]}
          onScope={(scope) => {
            change({
              ...selection,
              permissions: { ...permissions, [kind]: scope },
            });
          }}
        />
      ))}
      {limit && (limit.block.length > 0 || bounded) && (
        <p className="text-muted-foreground mb-4 max-w-[76ch]">
          {bounded &&
            `Approved on the machine for ${limit.allow.join(", ") || "no folders"}. `}
          {limit.block.length > 0 &&
            `${limit.block.join(", ")} stays blocked. `}
          To change that, approve it in Hither on that machine.
        </p>
      )}
      {narrowed && !allow.length && (
        <p className="text-muted-foreground mb-4 max-w-[76ch]">
          Allow a folder below. With no folders allowed, “only allowed folders”
          reaches nothing.
        </p>
      )}
      {folders.map((f) => (
        <div
          className="flex items-center gap-4.5 border-t py-[9px] max-md:flex-wrap"
          key={f.id}
        >
          <span className="flex-1 max-md:basis-full">
            {f.name}
            <small className="text-muted-foreground mt-[3px] block text-[0.75rem] wrap-anywhere">
              {f.path}
            </small>
          </span>
          {narrowed && (
            <label className={choice}>
              <Checkbox
                checked={allowed.has(f.id)}
                disabled={
                  !allowed.has(f.id) &&
                  (!canAllow(f) || (blocked.has(f.id) && keepsBlock(f)))
                }
                onCheckedChange={(checked) => {
                  toggle(f.id, checked === true, "allow");
                }}
              />
              Allow
            </label>
          )}
          <label className={choice}>
            <Checkbox
              checked={blocked.has(f.id)}
              disabled={blocked.has(f.id) && keepsBlock(f)}
              onCheckedChange={(checked) => {
                toggle(f.id, checked === true, "block");
              }}
            />
            Block
          </label>
        </div>
      ))}
    </fieldset>
  );
}

function ScopeChoice({
  id,
  label,
  scope,
  onScope,
}: {
  id: string;
  label: string;
  scope: FolderScope;
  onScope: (scope: FolderScope) => void;
}) {
  if (scope === "off") {
    return null;
  }
  return (
    <div className="mb-2">
      <p id={id} className="mb-1.5 text-[0.75rem] font-medium">
        {label}
      </p>
      <RadioGroup
        aria-labelledby={id}
        value={scope}
        onValueChange={(value) => {
          if (value === "all" || value === "selected") {
            onScope(value);
          }
        }}
      >
        <label htmlFor={`${id}-all`} className={choice}>
          <RadioGroupItem id={`${id}-all`} value="all" />
          All folders, except blocked folders
        </label>
        <label htmlFor={`${id}-selected`} className={choice}>
          <RadioGroupItem id={`${id}-selected`} value="selected" />
          Only allowed folders
        </label>
      </RadioGroup>
    </div>
  );
}

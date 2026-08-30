import type { PingMode } from "@rukki/shared";

export interface AllowedMentionsSpec {
  parse: Array<"roles" | "users" | "everyone">;
  roles: string[];
}

export interface MentionPermissionContext {
  botHasMentionEveryonePermission: boolean;
  pingMode: PingMode;
  allowedPingRoleId: string | null;
  adAllowsRoles: boolean;
  adAllowsEveryone: boolean;
}

export class UnauthorizedMentionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedMentionError";
  }
}

export function buildAllowedMentions(spec: {
  roleIds?: string[];
  includeUsers?: boolean;
  includeEveryone?: boolean;
}): AllowedMentionsSpec {
  const parse: AllowedMentionsSpec["parse"] = [];
  if (spec.roleIds && spec.roleIds.length > 0) parse.push("roles");
  if (spec.includeUsers) parse.push("users");
  if (spec.includeEveryone) parse.push("everyone");
  return { parse, roles: spec.roleIds ?? [] };
}

export function resolveDeliveryMentions(ctx: MentionPermissionContext): AllowedMentionsSpec {
  switch (ctx.pingMode) {
    case "none":
      return buildAllowedMentions({});
    case "role": {
      if (!ctx.allowedPingRoleId) {
        throw new UnauthorizedMentionError("Role ping configured without an allowed role");
      }
      if (!ctx.adAllowsRoles) {
        throw new UnauthorizedMentionError("Ad version does not permit role mentions");
      }
      return buildAllowedMentions({ roleIds: [ctx.allowedPingRoleId] });
    }
    case "here":
    case "everyone": {
      if (!ctx.botHasMentionEveryonePermission) {
        throw new UnauthorizedMentionError(
          "Bot lacks MentionEveryone permission for mass mention ping mode",
        );
      }
      if (!ctx.adAllowsEveryone) {
        throw new UnauthorizedMentionError("Ad version does not permit mass mentions");
      }
      return buildAllowedMentions({ includeEveryone: true });
    }
    default: {
      const exhaustive: never = ctx.pingMode;
      throw new UnauthorizedMentionError(`Unknown ping mode: ${String(exhaustive)}`);
    }
  }
}

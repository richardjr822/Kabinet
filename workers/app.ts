import { createRemoteJWKSet, jwtVerify } from "jose";
import { createRequestHandler } from "react-router";
import { reminderProviders, type ReminderProviderEnv } from "./providers";
import { deliverReminder, dispatchReminders } from "./reminders";
import type { KnowledgeEnv } from "./assistant-knowledge";
import { compareModels } from "./assistant-evaluation";
import { assistantRequest } from "./assistant";
import { configuredProviders, type AssistantEnv } from "./assistant-provider";

declare const __WORKSPACE_LOCAL_SERVER__: boolean;

type WorkspaceEnv = Env & ReminderProviderEnv & AssistantEnv & KnowledgeEnv & {
  ACCESS_TEAM_URL?: string;
  ACCESS_AUDIENCE?: string;
  LOCAL_WORKSPACE?: string;
  REMINDER_QUEUE: Queue;
};

declare module "react-router" {
  interface AppLoadContext {
    db: D1Database;
    pushPublicKey: string | null;
    emailAvailable: boolean;
  }
}

const accessKeys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

async function hasWorkspaceAccess(request: Request, env: WorkspaceEnv) {
  const url = new URL(request.url);
  if (
    __WORKSPACE_LOCAL_SERVER__ &&
    env.LOCAL_WORKSPACE === "enabled" &&
    url.hostname === "127.0.0.1"
  ) {
    return true;
  }

  const issuer = env.ACCESS_TEAM_URL;
  const audience = env.ACCESS_AUDIENCE;
  const ownerEmail = env.WORKSPACE_OWNER_EMAIL?.trim().toLowerCase();
  const token = request.headers.get("Cf-Access-Jwt-Assertion");

  if (
    !issuer ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
    !audience ||
    !ownerEmail ||
    !token
  ) {
    return false;
  }

  let keys = accessKeys.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
    accessKeys.set(issuer, keys);
  }

  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub", "email"],
    });
    return (
      typeof payload.sub === "string" &&
      payload.sub.trim().length > 0 &&
      typeof payload.email === "string" &&
      payload.email.toLowerCase() === ownerEmail
    );
  } catch {
    return false;
  }
}

const handleRequest = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

function privateResponse(body: string, status: number) {
  return new Response(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function workspaceReminderProviders(env: WorkspaceEnv) {
  const externalDelivery = typeof __WORKSPACE_LOCAL_SERVER__ !== "undefined" &&
    !__WORKSPACE_LOCAL_SERVER__ && !import.meta.env.DEV && env.LOCAL_WORKSPACE !== "enabled";
  return reminderProviders(env, externalDelivery);
}

export default {
  async fetch(request, env) {
    if (!(await hasWorkspaceAccess(request, env))) {
      return privateResponse("Workspace access required.", 403);
    }

    if (request.method === "POST" && request.headers.get("Origin") !== new URL(request.url).origin) {
      return privateResponse("Request origin is not allowed.", 403);
    }

    if (new URL(request.url).pathname === "/api/assistant") {
      if (request.method !== "POST") {
        const response = privateResponse("POST required.", 405);
        response.headers.set("Allow", "POST");
        return response;
      }
      const local = __WORKSPACE_LOCAL_SERVER__ || import.meta.env.DEV;
      return assistantRequest(env.DB, configuredProviders(env, local), request, local ? {} : env);
    }
    const { pushPublicKey, emailAvailable } = workspaceReminderProviders(env);
    const response = await handleRequest(request, { db: env.DB, pushPublicKey, emailAvailable });
    const privatePage = new Response(response.body, response);
    privatePage.headers.set("Cache-Control", "private, no-store");
    privatePage.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    privatePage.headers.set("X-Content-Type-Options", "nosniff");
    privatePage.headers.set("Referrer-Policy", "no-referrer");
    return privatePage;
  },
  async scheduled(_controller, env, ctx) {
    const { pushPublicKey, emailAvailable } = workspaceReminderProviders(env);
    await dispatchReminders(env.DB, env.REMINDER_QUEUE, new Date(), { push: !!pushPublicKey, email: emailAvailable });
    if (env.GROQ_API_KEY && !__WORKSPACE_LOCAL_SERVER__ && !import.meta.env.DEV)
      ctx.waitUntil(compareModels(env.DB,configuredProviders(env,false)).catch(()=>undefined));
  },
  async queue(batch, env) {
    const { send } = workspaceReminderProviders(env);
    for (const message of batch.messages) {
      try {
        await deliverReminder(env.DB, message.body, send);
        message.ack();
      } catch {
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<WorkspaceEnv>;

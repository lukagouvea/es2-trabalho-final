import { Hono } from "hono";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { catalogAdminRoutes } from "./catalog-admin.js";
import {
  ApiError,
  body,
  checked,
  dbError,
  dto,
  invalid,
  rpc,
  text,
  uuid,
  type Env,
} from "./api-support.js";
import { registerOccurrenceRoutes } from "./occurrences.js";
import { decodeCursor, page, pageSchema } from "./pagination.js";

type Config = {
  clientFactory?: (token: string) => SupabaseClient;
  supabaseUrl?: string;
  supabaseKey?: string;
};

export function periodBounds(from: string, to: string) {
  const day = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid("Período inválido.");
    const date = new Date(`${value}T03:00:00.000Z`);
    if (
      !Number.isFinite(date.valueOf()) ||
      date.toISOString().slice(0, 10) !== value
    )
      throw invalid("Período inválido.");
    return date;
  };
  const a = day(from),
    b = day(to);
  if (a > b) throw invalid("Período inválido.");
  b.setUTCDate(b.getUTCDate() + 1);
  return { from: a.toISOString(), to: b.toISOString() };
}

async function readProfile(
  db: SupabaseClient,
  id: string,
  email: string | undefined,
) {
  const [profile, roles, memberships] = await Promise.all([
    db.from("profiles").select("id,name").eq("id", id).single(),
    db.from("admin_roles").select("user_id").eq("user_id", id).maybeSingle(),
    db.from("sector_memberships").select("sector_id").eq("user_id", id),
  ]);
  [profile, roles, memberships].forEach((result) => dbError(result.error));
  return {
    ...profile.data,
    email,
    isAdmin: !!roles.data,
    sectorIds: memberships.data?.map((member) => member.sector_id) ?? [],
  };
}
async function readCatalog(db: SupabaseClient) {
  const [sectors, categories] = await Promise.all([
    db.from("sectors").select("*").order("name"),
    db.from("categories").select("*").order("name"),
  ]);
  dbError(sectors.error);
  dbError(categories.error);
  return { sectors: dto(sectors.data), categories: dto(categories.data) };
}
async function requireAdmin(db: SupabaseClient, userId: string) {
  const { data, error } = await db
    .from("admin_roles")
    .select("user_id")
    .eq("user_id", userId)
    .maybeSingle();
  dbError(error);
  if (!data)
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Acesso exclusivo de administradores.",
    );
}

export function createApp(config: Config = {}) {
  const app = new Hono<Env>();
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.onError((e, c) => {
    const error =
      e instanceof ApiError
        ? e
        : new ApiError(
            500,
            "INTERNAL_ERROR",
            "Não foi possível concluir a operação.",
          );
    return c.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.fields ? { fields: error.fields } : {}),
        },
      },
      error.status as any,
    );
  });
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.use("/api/*", async (c, next) => {
    const token = /^Bearer\s+(\S+)$/i.exec(
      c.req.header("Authorization") ?? "",
    )?.[1];
    if (!token)
      throw new ApiError(
        401,
        "UNAUTHENTICATED",
        "Entre na sua conta para continuar.",
      );
    const url = config.supabaseUrl ?? process.env.SUPABASE_URL,
      key = config.supabaseKey ?? process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!config.clientFactory && (!url || !key))
      throw new ApiError(503, "NOT_CONFIGURED", "Serviço indisponível.");
    const db =
      config.clientFactory?.(token) ??
      createClient(url!, key!, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      });
    const { data, error } = await db.auth.getUser(token);
    if (
      error &&
      (error.status === undefined ||
        error.status === 0 ||
        error.status === 408 ||
        error.status === 429 ||
        error.status >= 500)
    )
      throw new ApiError(
        503,
        "AUTH_UNAVAILABLE",
        "Serviço de autenticação indisponível. Tente novamente.",
      );
    if (error || !data.user)
      throw new ApiError(
        401,
        "UNAUTHENTICATED",
        "Sessão inválida ou expirada.",
      );
    c.set("db", db);
    c.set("userId", data.user.id);
    c.set("email", data.user.email);
    await next();
  });
  app.get("/api/bootstrap", async (c) => {
    const [profile, catalog] = await Promise.all([
      readProfile(c.get("db"), c.get("userId"), c.get("email")),
      readCatalog(c.get("db")),
    ]);
    return c.json({ profile, catalog });
  });
  app.get("/api/me", async (c) =>
    c.json(await readProfile(c.get("db"), c.get("userId"), c.get("email"))),
  );
  app.patch("/api/me", async (c) => {
    const b = checked(z.object({ name: text(3, 80) }).strict(), await body(c));
    return c.json(await rpc(c.get("db"), "update_profile", { p_name: b.name }));
  });
  app.get("/api/catalog", async (c) => c.json(await readCatalog(c.get("db"))));
  registerOccurrenceRoutes(app);
  app.get("/api/statistics", async (c) => {
    const b = checked(
      z.object({ from: z.string(), to: z.string() }),
      c.req.query(),
    );
    periodBounds(b.from, b.to);
    return c.json(
      await rpc(c.get("db"), "get_statistics", {
        p_start: b.from,
        p_end: b.to,
      }),
    );
  });
  app.use("/api/admin/*", async (c, next) => {
    await requireAdmin(c.get("db"), c.get("userId"));
    await next();
  });
  app.get("/api/admin/users", async (c) => {
    const p = checked(
        pageSchema.extend({ q: text(0, 160).default("") }),
        c.req.query(),
      ),
      after = decodeCursor(p.cursor);
    const rows = await rpc(c.get("db"), "list_admin_users", {
      p_search: p.q,
      p_limit: p.limit + 1,
      p_after_id: after?.id ?? null,
    });
    return c.json(page(rows ?? [], p.limit, false));
  });
  app.route("/api/admin", catalogAdminRoutes);
  app.put("/api/admin/users/:id/sectors", async (c) => {
    const id = checked(uuid, c.req.param("id"));
    const b = checked(
      z
        .object({
          sectorIds: z
            .array(uuid)
            .max(100)
            .refine((value) => new Set(value).size === value.length),
        })
        .strict(),
      await body(c),
    );
    await rpc(c.get("db"), "set_user_sectors", {
      p_user_id: id,
      p_sector_ids: b.sectorIds,
    });
    return c.json({ userId: id, sectorIds: b.sectorIds });
  });
  const routes = [
    /^\/api\/health$/,
    /^\/api\/(me|bootstrap|catalog|statistics|occurrences)$/,
    /^\/api\/occurrences\/[^/]+(?:\/(events|contributions|confirmations|transitions|transfers))?$/,
    /^\/api\/admin\/(users|sectors|categories)$/,
    /^\/api\/admin\/(sectors|categories)\/[^/]+$/,
    /^\/api\/admin\/users\/[^/]+\/sectors$/,
  ];
  app.notFound((c) => {
    const known = routes.some((route) => route.test(c.req.path));
    return c.json(
      {
        error: {
          code: known ? "METHOD_NOT_ALLOWED" : "NOT_FOUND",
          message: known ? "Método não permitido." : "Rota não encontrada.",
        },
      },
      known ? 405 : 404,
    );
  });
  return app;
}

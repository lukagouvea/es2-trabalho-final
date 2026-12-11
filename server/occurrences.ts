import type { Hono } from "hono";
import { z } from "zod";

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
import {
  buildSearchFilter,
  occurrenceDtos,
  occurrenceSelect,
} from "./occurrence-query.js";
import {
  applyCursor,
  decodeCursor,
  page,
  pageArgs,
  pageSchema,
} from "./pagination.js";

const status = z.enum([
  "registrada",
  "analise",
  "andamento",
  "resolvida",
  "encerrada",
]);
const occurrenceSchema = z
  .object({
    requestId: uuid,
    categoryId: uuid,
    description: text(10, 1500),
    latitude: z.number().min(-20.774).max(-20.75),
    longitude: z.number().min(-42.879).max(-42.853),
    locationName: text(0, 160).default(""),
    reference: text(0, 160).default(""),
    locationSource: z
      .enum(["coordinates", "photon", "manual"])
      .default("coordinates"),
    locationMetadata: z.record(z.string(), z.unknown()).nullable().optional(),
    photoPath: text(1, 512).nullable().optional(),
  })
  .strict();

export function registerOccurrenceRoutes(app: Hono<Env>) {
  app.get("/api/occurrences", async (c) => {
    const p = checked(
      pageSchema.extend({
        categoryId: uuid.optional(),
        sectorId: uuid.optional(),
        status: z.union([status, z.literal("ativas")]).optional(),
        scope: z
          .enum(["all", "authored", "confirmed", "assigned"])
          .default("all"),
        q: text(0, 160).optional(),
      }),
      c.req.query(),
    );
    const after = decodeCursor(p.cursor),
      db = c.get("db");
    let query = db
      .from("occurrences")
      .select(
        occurrenceSelect +
          (p.scope === "confirmed"
            ? ",own_confirmation:confirmations!inner(user_id)"
            : ""),
      )
      .eq("my_confirmation.user_id", c.get("userId"))
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(p.limit + 1);
    if (p.categoryId) query = query.eq("category_id", p.categoryId);
    if (p.sectorId) query = query.eq("sector_id", p.sectorId);
    if (p.status === "ativas")
      query = query.in("status", ["registrada", "analise", "andamento"]);
    else if (p.status) query = query.eq("status", p.status);
    if (p.q) {
      const pattern = `%${p.q.replace(/[\\%_]/g, "\\$&")}%`;
      const categories = await db
        .from("categories")
        .select("id")
        .ilike("name", pattern);
      dbError(categories.error);
      query = query.or(
        buildSearchFilter(
          p.q,
          categories.data?.map((category) => category.id) ?? [],
        ),
      );
    }
    if (p.scope === "authored") query = query.eq("author_id", c.get("userId"));
    if (p.scope === "confirmed")
      query = query.eq("own_confirmation.user_id", c.get("userId"));
    if (p.scope === "assigned") {
      const members = await db
        .from("sector_memberships")
        .select("sector_id")
        .eq("user_id", c.get("userId"));
      dbError(members.error);
      const ids = members.data?.map((member) => member.sector_id) ?? [];
      if (!ids.length) return c.json({ items: [], nextCursor: null });
      query = query.in("sector_id", ids);
    }
    const { data, error } = await applyCursor(query, after);
    dbError(error);
    return c.json(page(occurrenceDtos(data ?? []), p.limit));
  });
  app.post("/api/occurrences", async (c) => {
    const b = checked(occurrenceSchema, await body(c));
    if (Buffer.byteLength(JSON.stringify(b.locationMetadata ?? null)) > 4096)
      throw invalid("Metadados de localização muito grandes.");
    return c.json(
      await rpc(c.get("db"), "create_occurrence", {
        p_request_id: b.requestId,
        p_category_id: b.categoryId,
        p_description: b.description,
        p_latitude: b.latitude,
        p_longitude: b.longitude,
        p_location_name: b.locationName,
        p_reference: b.reference,
        p_location_source: b.locationSource,
        p_geocoder_metadata: b.locationMetadata ?? null,
        p_photo_path: b.photoPath ?? null,
      }),
      201,
    );
  });
  app.get("/api/occurrences/:id", async (c) => {
    const id = checked(uuid, c.req.param("id")),
      db = c.get("db");
    const { data, error } = await db
      .from("occurrences")
      .select(occurrenceSelect)
      .eq("my_confirmation.user_id", c.get("userId"))
      .eq("id", id)
      .maybeSingle();
    dbError(error);
    if (!data)
      throw new ApiError(404, "NOT_FOUND", "Ocorrência não encontrada.");
    const [result] = occurrenceDtos([data]);
    if (data.photo_path) {
      const signed = await db.storage
        .from("occurrence-photos")
        .createSignedUrl(data.photo_path, 300);
      dbError(signed.error);
      result.photoUrl = signed.data?.signedUrl ?? null;
    }
    return c.json(result);
  });
  for (const resource of ["events", "contributions"]) {
    app.get(`/api/occurrences/:id/${resource}`, async (c) => {
      const id = checked(uuid, c.req.param("id")),
        p = pageArgs(c.req.query()),
        db = c.get("db");
      const exists = await db
        .from("occurrences")
        .select("id")
        .eq("id", id)
        .maybeSingle();
      dbError(exists.error);
      if (!exists.data)
        throw new ApiError(404, "NOT_FOUND", "Ocorrência não encontrada.");
      const table =
          resource === "events" ? "occurrence_events" : "contributions",
        authorColumn = resource === "events" ? "actor" : "author";
      const { data, error } = await applyCursor(
        db
          .from(table)
          .select(`*,author:profiles!${table}_${authorColumn}_id_fkey(id,name)`)
          .eq("occurrence_id", id)
          .order("created_at")
          .order("id")
          .limit(p.limit + 1),
        p.after,
        true,
      );
      dbError(error);
      const rows = dto(data ?? []).map((row: any) => ({
        ...row,
        authorId: row.authorId ?? row.actorId,
        status: row.newStatus ?? row.status,
        sectorId: row.newSectorId ?? row.sectorId,
        text: row.body ?? row.note ?? row.text,
      }));
      return c.json(page(rows, p.limit));
    });
  }
  app.post("/api/occurrences/:id/confirmations", async (c) => {
    const id = checked(uuid, c.req.param("id"));
    const inserted = await rpc(c.get("db"), "confirm_occurrence", {
      p_occurrence_id: id,
    });
    return c.json({ confirmedByMe: true, hasConfirmed: true, inserted });
  });
  app.post("/api/occurrences/:id/contributions", async (c) => {
    const id = checked(uuid, c.req.param("id"));
    const b = checked(
      z.object({ requestId: uuid, text: text(5, 1500) }).strict(),
      await body(c),
    );
    const result = await rpc(c.get("db"), "add_contribution", {
      p_occurrence_id: id,
      p_request_id: b.requestId,
      p_body: b.text,
    });
    return c.json({ ...result, text: result.body }, 201);
  });
  app.post("/api/occurrences/:id/transitions", async (c) => {
    const id = checked(uuid, c.req.param("id"));
    const b = checked(
      z
        .object({
          status,
          expectedStatus: status,
          expectedSectorId: uuid,
          note: text(0, 1500).default(""),
        })
        .strict(),
      await body(c),
    );
    if (["resolvida", "encerrada"].includes(b.status) && b.note.length < 10)
      throw invalid("Informe uma justificativa de 10 a 1500 caracteres.");
    return c.json(
      await rpc(c.get("db"), "transition_occurrence", {
        p_occurrence_id: id,
        p_expected_status: b.expectedStatus,
        p_expected_sector_id: b.expectedSectorId,
        p_status: b.status,
        p_note: b.note,
      }),
    );
  });
  app.post("/api/occurrences/:id/transfers", async (c) => {
    const id = checked(uuid, c.req.param("id"));
    const b = checked(
      z
        .object({
          sectorId: uuid,
          expectedStatus: status,
          expectedSectorId: uuid,
          reason: text(10, 1500),
        })
        .strict(),
      await body(c),
    );
    return c.json(
      await rpc(c.get("db"), "transfer_occurrence", {
        p_occurrence_id: id,
        p_expected_status: b.expectedStatus,
        p_expected_sector_id: b.expectedSectorId,
        p_sector_id: b.sectorId,
        p_reason: b.reason,
      }),
    );
  });
}

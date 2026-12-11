import { z } from "zod";

import { checked, invalid, uuid } from "./api-support.js";

export const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});

type Cursor = { id: string; createdAt?: string };

export function decodeCursor(value?: string): Cursor | undefined {
  if (!value) return;
  try {
    return checked(
      z
        .object({
          id: uuid,
          createdAt: z.string().datetime({ offset: true }).optional(),
        })
        .strict(),
      JSON.parse(Buffer.from(value, "base64url").toString()),
    );
  } catch {
    throw invalid("Cursor inválido.");
  }
}

export function pageArgs(query: Record<string, string>) {
  const p = checked(pageSchema, query);
  return { ...p, after: decodeCursor(p.cursor) };
}

export function page(rows: any[], limit: number, chronological = true) {
  const items = rows.slice(0, limit),
    last = items.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? Buffer.from(
          JSON.stringify({
            id: last.id,
            ...(chronological ? { createdAt: last.createdAt } : {}),
          }),
        ).toString("base64url")
      : null;
  return { items, nextCursor };
}

export function applyCursor(
  query: any,
  cursor: Cursor | undefined,
  ascending = false,
) {
  if (!cursor) return query;
  if (!cursor.createdAt) throw invalid("Cursor inválido para esta listagem.");
  const op = ascending ? "gt" : "lt";
  return query.or(
    `created_at.${op}.${cursor.createdAt},and(created_at.eq.${cursor.createdAt},id.${op}.${cursor.id})`,
  );
}

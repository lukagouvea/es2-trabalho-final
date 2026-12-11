import { checked, dto, uuid } from "./api-support.js";

export function buildSearchFilter(term: string, categoryIds: string[]) {
  // Quote PostgREST reserved punctuation, then escape SQL LIKE wildcards.
  const pattern = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  const literal =
    '"' + pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  const filters = ["description", "location_name", "reference"].map(
    (column) => `${column}.ilike.${literal}`,
  );
  if (categoryIds.length)
    filters.push(
      `category_id.in.(${categoryIds.map((id) => checked(uuid, id)).join(",")})`,
    );
  const number = /^#?(\d{1,19})$/.exec(term)?.[1];
  if (number && BigInt(number) <= 9223372036854775807n)
    filters.push(`number.eq.${BigInt(number)}`);
  return filters.join(",");
}

export const occurrenceSelect =
  "id,number,author_id,category_id,sector_id,status,description,location_name,reference,latitude,longitude,location_source,photo_path,created_at,updated_at,resolved_at,author:profiles!occurrences_author_id_fkey(id,name),confirmations(count),contributions(count),occurrence_events(count),my_confirmation:confirmations(user_id)";

export function occurrenceDtos(rows: any[]) {
  return rows.map((row) => {
    const {
      confirmations,
      contributions,
      occurrence_events,
      photo_path,
      my_confirmation,
      own_confirmation,
      ...rest
    } = row;
    const confirmed = (my_confirmation?.length ?? 0) > 0;
    return {
      ...dto(rest),
      confirmationCount: confirmations?.[0]?.count ?? 0,
      contributionCount: contributions?.[0]?.count ?? 0,
      eventCount: occurrence_events?.[0]?.count ?? 0,
      confirmedByMe: confirmed,
      hasConfirmed: confirmed,
    };
  });
}

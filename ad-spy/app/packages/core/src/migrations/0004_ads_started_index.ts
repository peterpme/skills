import { sql, type Kysely } from "kysely";

// The library's default sort ("Newest launched") is started_at per brand; 0001 only indexed
// first_seen_at. Idempotent.
export async function up(db: Kysely<any>): Promise<void> {
  await sql.raw("CREATE INDEX IF NOT EXISTS ads_brand_started ON ads(brand_id, started_at DESC NULLS LAST, id DESC)").execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql.raw("DROP INDEX IF EXISTS ads_brand_started").execute(db);
}

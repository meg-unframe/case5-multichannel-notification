import { readFileSync } from "node:fs";
import { z } from "zod";
import { CATEGORIES } from "../../src/lib/classify/categories.js";

/** 検証用問い合わせ22件（tests/fixtures/inquiries.json）の読み込みと検査 */

export const fixtureInquirySchema = z.strictObject({
  id: z.string().regex(/^T\d{2}$/),
  source: z.enum(["gmail", "line"]),
  external_id: z.string().min(1),
  sender: z.string().min(1),
  subject: z.string().min(1).nullable(),
  body: z.string().min(1),
  expected: z.enum(CATEGORIES),
  kind: z.enum(["normal", "duplicate", "ambiguous"]),
  duplicate_of: z.string().optional(),
  note: z.string().optional(),
});

export const fixtureFileSchema = z.strictObject({
  description: z.string(),
  inquiries: z.array(fixtureInquirySchema),
});

export type FixtureInquiry = z.infer<typeof fixtureInquirySchema>;

export function loadFixtureInquiries(): FixtureInquiry[] {
  const text = readFileSync(new URL("./inquiries.json", import.meta.url), "utf8");
  return fixtureFileSchema.parse(JSON.parse(text)).inquiries;
}

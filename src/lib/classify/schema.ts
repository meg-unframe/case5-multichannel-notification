import { z } from "zod";
import { CATEGORIES } from "./categories.js";

/**
 * Claude に返させる分類結果の形式。
 *
 * - CLASSIFICATION_JSON_SCHEMA: structured outputs（output_config.format）に渡す JSON Schema
 * - classificationOutputSchema: 返ってきた JSON を検査する zod スキーマ
 *
 * 数値の範囲などは JSON Schema 側に書かず、zod 側で検査する。
 */
export const CLASSIFICATION_JSON_SCHEMA = {
  type: "object",
  properties: {
    category: {
      type: "string",
      enum: [...CATEGORIES],
      description: "rental=賃貸, sale=売買, viewing=内見, complaint=クレーム",
    },
    confidence: {
      type: "number",
      description: "分類の確信度（0〜1）",
    },
    reason: {
      type: "string",
      description: "分類の理由（日本語で1文。個人情報を含めない）",
    },
  },
  required: ["category", "confidence", "reason"],
  additionalProperties: false,
} as const;

export const classificationOutputSchema = z.strictObject({
  category: z.enum(CATEGORIES),
  confidence: z.number().min(0).max(1),
  reason: z.string().trim().min(1).max(1000),
});

export type ClassificationOutput = z.infer<typeof classificationOutputSchema>;

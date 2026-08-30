import type { StructuredEvidence } from "./types.js";

export const ANALYZER_SYSTEM_PROMPT = `You are Rukki AI Analyzer. You receive structured evidence only. Do not invent events, numbers, or causes. Produce recommendations strictly grounded in provided evidence. Return JSON only: {summary, health, trend, recommendations: [{title, action, why, evidence, confidence}] }. Advisory only, no auto-actions.`;

export interface LlmProvider {
  complete(prompt: string, evidence: StructuredEvidence): Promise<string>;
}

export function buildPrompt(evidence: StructuredEvidence): string {
  return `${ANALYZER_SYSTEM_PROMPT}\nEvidence: ${JSON.stringify(evidence)}\nReturn valid JSON.`;
}

export function validateAnalysisOutput(raw: string): { valid: boolean; data?: unknown; error?: string } {
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { valid: false, error: "Not an object" };
    const obj = parsed as Record<string, unknown>;
    if (typeof obj["summary"] !== "string") return { valid: false, error: "Missing summary" };
    if (!Array.isArray(obj["recommendations"])) return { valid: false, error: "Missing recommendations" };
    return { valid: true, data: parsed };
  } catch (e) {
    return { valid: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function runAiReasoning(evidence: StructuredEvidence, provider?: LlmProvider): Promise<{ summary: string; recommendations: { title: string; action: string; why: string; confidence: number }[] } | null> {
  if (!provider) return null;
  try {
    const raw = await provider.complete(buildPrompt(evidence), evidence);
    const v = validateAnalysisOutput(raw);
    if (!v.valid) return null;
    const data = v.data as { summary: string; recommendations: { title: string; action: string; why: string; confidence: number }[] };
    return { summary: data.summary, recommendations: data.recommendations };
  } catch {
    return null;
  }
}

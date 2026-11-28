/** Personal narrative is read-only presentation state. All links and imagery
 * resolve against current permitted records in the client; never model URLs. */
export const PERSONAL_BRIEFING_MODEL = "xiaomi/mimo-v2.6-flash";
export type BriefingVisual =
  | "source"
  | "calendar"
  | "review-count"
  | "time-trend"
  | "emoji";
export interface PersonalBriefingSegment {
  text: string;
  signalId?: string;
  sourceId?: string;
  visual?: BriefingVisual;
  emoji?: string;
}
export interface PersonalBriefingResponse {
  status: "generated" | "fallback";
  greeting: { familyId: string; text: string };
  segments: PersonalBriefingSegment[];
  generatedAt: string;
  snapshotRevision: number;
  model: string | null;
  cached: boolean;
}
export interface PersonalBriefingConfig {
  enabled: boolean;
  provider: "OpenRouter";
  model: string;
  mode: "connected" | "fallback";
}

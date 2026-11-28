/** Default vibrant avatar palette sampled from the studio reference. */
export const DEFAULT_AVATAR_COLORS = [
  "#9159fe", // violet
  "#ff4faa", // pink
  "#00bca6", // teal
  "#1084fe", // blue
  "#ff6701", // orange
  "#ff253c", // red
  "#111111", // ink
] as const;

export function defaultAvatarColor(seed?: string | null): string {
  const key = (seed ?? "").trim().toLowerCase();
  if (!key) return DEFAULT_AVATAR_COLORS[0];
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return DEFAULT_AVATAR_COLORS[hash % DEFAULT_AVATAR_COLORS.length]!;
}

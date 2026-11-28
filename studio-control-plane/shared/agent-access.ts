/** Public metadata only; no credentials belong in this module or UI state. */
export function agentExpiry(expiresAt: string, now = Date.now()) {
  const secondsRemaining = Math.max(
    0,
    Math.ceil((Date.parse(expiresAt) - now) / 1000),
  );
  const daysRemaining = Math.ceil(secondsRemaining / 86400);
  const expiresSoon = secondsRemaining > 0 && secondsRemaining <= 10 * 86400;
  return {
    secondsRemaining,
    daysRemaining,
    expiresSoon,
    warning: expiresSoon
      ? `This connection expires in ${daysRemaining} ${daysRemaining === 1 ? "day" : "days"}. Pair again before it expires.`
      : null,
  };
}
export interface AgentPairingReview {
  name: string;
  scope: "read" | "write";
  expiresInDays: 7 | 30 | 90;
  expiresAt: string;
}

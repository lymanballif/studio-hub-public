const small: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
function quantity(raw: string): number | null {
  const value = raw
    .trim()
    .replace(/^and\s+/, "")
    .replace(/^(?:a|an)\s+/, "")
    .replace(/\s+of$/, "")
    .trim();
  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (value === "couple" || value === "couple of") return 2;
  if (value === "half") return 0.5;
  if (value === "quarter") return 0.25;
  if (value === "three quarters") return 0.75;
  const fraction = value.match(
    /^(.+?)\s+and\s+(?:a\s+)?(half|quarter|three quarters)$/,
  );
  if (fraction) {
    const whole = quantity(fraction[1]);
    const part = quantity(fraction[2]);
    return whole == null || part == null ? null : whole + part;
  }
  const words = value.split(/\s+/);
  if (words.length === 1 && Object.hasOwn(small, value)) return small[value];
  if (
    words.length === 2 &&
    Object.hasOwn(small, words[0]) &&
    small[words[0]] >= 20 &&
    small[words[0]] % 10 === 0 &&
    Object.hasOwn(small, words[1]) &&
    small[words[1]] > 0 &&
    small[words[1]] < 10
  )
    return small[words[0]] + small[words[1]];
  return null;
}

/** Parse a duration field. Never infer a duration from a work note or an ambiguous range. */
export function parseTimeDuration(input: string): number | null {
  let text = input
    .trim()
    .toLowerCase()
    .replace(/(\d),(\d)/g, "$1.$2");
  if (!text || text.length > 200) return null;
  const bounded = (hours: number): number | null =>
    Number.isFinite(hours) && hours > 0 && hours <= 24 ? hours : null;
  if (/^\d+(?:\.\d+)?$/.test(text))
    return bounded(
      /^\d+$/.test(text) && Number(text) > 12
        ? Number(text) / 60
        : Number(text),
    );
  const clock = text.match(/^(\d+):(\d{1,2})$/);
  if (clock)
    return Number(clock[2]) < 60
      ? bounded(Number(clock[1]) + Number(clock[2]) / 60)
      : null;
  text = text
    .replace(/^(?:about|around|roughly|approximately)\s+/, "")
    .replace(/([a-z])-([a-z])/g, "$1 $2")
    .replace(/,\s+/g, " ")
    .replace(/(?:a\s+)?quarter\s+of\s+an?\s+hour/g, "quarter hour")
    .replace(/half\s+an?\s+hour/g, "half hour")
    .replace(/\ban?\s+hour\b/g, "one hour")
    .replace(/\ban?\s+minute\b/g, "one minute")
    .replace(/(\d+)\s+1\/2/g, "$1.5");
  if (/^\d+(?:\.\d+)?$/.test(text))
    return bounded(
      /^\d+$/.test(text) && Number(text) > 12
        ? Number(text) / 60
        : Number(text),
    );
  // Natural English places a fraction after the unit: "an hour and a half".
  text = text.replace(
    /^(.*?)\s+(hours?|hrs?)\s+and\s+(?:a\s+)?(half|quarter)$/,
    "$1 and $3 $2",
  );
  const parts = /(.+?)\s*(hours?|hrs?|h|minutes?|mins?|m)(?=\d|\s|$)/g;
  let total = 0,
    cursor = 0,
    found = false;
  const units = new Set<string>();
  for (const match of text.matchAll(parts)) {
    if (text.slice(cursor, match.index).trim()) return null;
    const amount = quantity(match[1]);
    if (amount == null || !Number.isFinite(amount)) return null;
    const unit = match[2].startsWith("h") ? "hour" : "minute";
    if (units.has(unit)) return null;
    units.add(unit);
    total += unit === "hour" ? amount : amount / 60;
    cursor = match.index! + match[0].length;
    found = true;
  }
  return found && !text.slice(cursor).trim() ? bounded(total) : null;
}

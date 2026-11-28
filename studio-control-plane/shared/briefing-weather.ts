export interface WeatherPlace {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  admin1?: string;
}
export interface BriefingForecast {
  fetchedAt: string;
  observedAt: string;
  temperature: number;
  code: number;
  isDay: boolean;
  unit: "°C" | "°F";
  days: {
    time: number;
    code: number;
    high: number;
    low: number;
    rainChance: number | null;
  }[];
}
export function weatherCondition(
  code: number,
  isDay = true,
): { label: string; emoji: string } {
  if (code === 0) return { label: "Clear", emoji: isDay ? "☀️" : "🌙" };
  if (code === 1 || code === 2)
    return { label: "Partly cloudy", emoji: isDay ? "🌤️" : "☁️" };
  if (code === 3) return { label: "Cloudy", emoji: "☁️" };
  if ([45, 48].includes(code)) return { label: "Fog", emoji: "🌫️" };
  if ([71, 73, 75, 77, 85, 86].includes(code))
    return { label: "Snow", emoji: "🌨️" };
  if ([95, 96, 99].includes(code))
    return { label: "Thunderstorms", emoji: "⛈️" };
  if ([51, 53, 55, 56, 57].includes(code))
    return { label: "Drizzle", emoji: "🌦️" };
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code))
    return { label: "Rain", emoji: "🌧️" };
  return { label: "Weather update", emoji: "🌡️" };
}

import type express from "express";
import { z } from "zod";
import type { StudioChangeOwner } from "./studio-change.js";
import type { BriefingForecast } from "../shared/briefing-weather.js";

export function mountBriefingWeather({
  app,
  readAuthorizedSnapshot,
  demo,
  now,
  env = process.env,
  fetchImpl = fetch,
}: {
  app: express.Express;
  readAuthorizedSnapshot: StudioChangeOwner["readAuthorizedSnapshot"];
  demo: boolean;
  now: () => Date;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}) {
  const key = env.HELM_WEATHER_API_KEY?.trim();
  const enabled = Boolean(key) || demo;
  const cache = new Map<string, { at: number; value: unknown }>();
  const requests = new Map<string, { at: number; count: number }>();
  async function provider(
    kind: "places" | "forecast",
    parameters: URLSearchParams,
  ) {
    const host =
      kind === "places"
        ? `${key ? "customer-" : ""}geocoding-api.open-meteo.com/v1/search`
        : `${key ? "customer-" : ""}api.open-meteo.com/v1/forecast`;
    const cacheKey = kind + parameters.toString();
    const cached = cache.get(cacheKey);
    if (cached && now().getTime() - cached.at < 600_000) return cached.value;
    if (key) parameters.set("apikey", key);
    const response = await fetchImpl(`https://${host}?${parameters}`, {
      signal: AbortSignal.timeout(8000),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Weather unavailable");
    const value: unknown = await response.json();
    if (cache.size >= 100) cache.delete(cache.keys().next().value!);
    cache.set(cacheKey, { at: now().getTime(), value });
    return value;
  }
  const placeSchema = z.object({
    id: z.number(),
    name: z.string(),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    country: z.string().optional(),
    admin1: z.string().optional(),
  });
  for (const kind of ["config", "places", "forecast"] as const)
    app.get(`/api/briefing-weather/${kind}`, async (req, res) => {
      const { actor } = await readAuthorizedSnapshot(req);
      if (!actor) {
        res.status(401).json({ error: "Sign in to view weather." });
        return;
      }
      if (kind === "config") {
        res.json({
          enabled,
          provider: "Open-Meteo",
          mode: !enabled
            ? "unavailable"
            : demo && !key
              ? "development"
              : "connected",
        });
        return;
      }
      if (!enabled) {
        res
          .status(503)
          .json({ error: "Weather is not connected for this studio yet." });
        return;
      }
      const window = requests.get(actor.id);
      if (
        window &&
        now().getTime() - window.at < 60_000 &&
        window.count >= 30
      ) {
        res
          .status(429)
          .json({
            error: "Please wait a minute before checking weather again.",
          });
        return;
      }
      if (requests.size > 100) requests.clear();
      requests.set(
        actor.id,
        window && now().getTime() - window.at < 60_000
          ? { ...window, count: window.count + 1 }
          : { at: now().getTime(), count: 1 },
      );
      try {
        let result: unknown;
        if (kind === "places") {
          const input = z
            .object({ q: z.string().trim().min(2).max(100) })
            .safeParse(req.query);
          if (!input.success) {
            res
              .status(400)
              .json({ error: "Enter a city with at least two characters." });
            return;
          }
          const raw = await provider(
            "places",
            new URLSearchParams({
              name: input.data.q,
              count: "5",
              language: "en",
              format: "json",
            }),
          );
          result =
            z.object({ results: z.array(placeSchema).optional() }).parse(raw)
              .results ?? [];
        } else {
          const input = z
            .object({
              latitude: z
                .string()
                .trim()
                .min(1)
                .transform(Number)
                .pipe(z.number().min(-90).max(90)),
              longitude: z
                .string()
                .trim()
                .min(1)
                .transform(Number)
                .pipe(z.number().min(-180).max(180)),
              unit: z.enum(["celsius", "fahrenheit"]),
            })
            .safeParse(req.query);
          if (!input.success) {
            res
              .status(400)
              .json({ error: "Choose a location and temperature unit." });
            return;
          }
          const raw = await provider(
            "forecast",
            new URLSearchParams({
              latitude: String(input.data.latitude),
              longitude: String(input.data.longitude),
              temperature_unit: input.data.unit,
              current: "temperature_2m,weather_code,is_day",
              daily:
                "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
              forecast_days: "3",
              timezone: "auto",
              timeformat: "unixtime",
            }),
          );
          const numberList = z.array(z.number().nullable());
          const forecast = z
            .object({
              current: z.object({
                time: z.number(),
                temperature_2m: z.number(),
                weather_code: z.number(),
                is_day: z.number(),
              }),
              daily: z.object({
                time: z.array(z.number()),
                weather_code: numberList,
                temperature_2m_max: numberList,
                temperature_2m_min: numberList,
                precipitation_probability_max: numberList,
              }),
            })
            .parse(raw);
          if (
            Math.abs(now().getTime() - forecast.current.time * 1000) >
            90 * 60_000
          )
            throw new Error("Stale forecast");
          const days = forecast.daily.time.flatMap((time, index) => {
            const code = forecast.daily.weather_code[index],
              high = forecast.daily.temperature_2m_max[index],
              low = forecast.daily.temperature_2m_min[index];
            return code == null || high == null || low == null
              ? []
              : [
                  {
                    time,
                    code,
                    high,
                    low,
                    rainChance:
                      forecast.daily.precipitation_probability_max[index] ??
                      null,
                  },
                ];
          });
          result = {
            fetchedAt: now().toISOString(),
            observedAt: new Date(forecast.current.time * 1000).toISOString(),
            temperature: forecast.current.temperature_2m,
            code: forecast.current.weather_code,
            isDay: forecast.current.is_day === 1,
            unit: input.data.unit === "celsius" ? "°C" : "°F",
            days,
          } satisfies BriefingForecast;
        }
        const current = await readAuthorizedSnapshot(req);
        if (current.actor?.id !== actor.id) {
          res.status(401).json({ error: "Sign in to view weather." });
          return;
        }
        res.json(result);
      } catch {
        res
          .status(502)
          .json({
            error:
              "Weather could not be refreshed. Your work overview is still available.",
          });
      }
    });
}

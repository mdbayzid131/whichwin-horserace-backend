import axios, { AxiosInstance, AxiosError } from "axios";
import config from "../config/index.js";

// ─────────────────────────────────────────────────────────────────────────────
// RacingApiGateway
//
// Single responsibility: all communication with apihorseracing.com (Complete Plan).
//
// Rules:
//  1. Never called from API Controllers or HTTP request handlers.
//  2. Only called from BullMQ workers / sync services.
//  3. API credentials never exposed beyond this file.
//  4. Standard { meta, data } envelope is unwrapped before returning.
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_BASE_URL   = "https://api.apihorseracing.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RETRIES        = 3;
const INITIAL_RETRY_DELAY = 1_000;

export interface ApiHorseRacingEnvelope<T = any> {
  meta?: {
    request_id?: string;
    data_as_of?: string;
    plan?: string;
    window?: string;
    date?: string;
    meetings?: number;
    count?: number;
    notice?: string;
  };
  data: T;
}

function getApiKey(): string {
  const apiKey = config.racing.apiKey;
  if (!apiKey) {
    throw new Error(
      "[RacingApiGateway] API_HORSE_RACING_KEY (or RACING_API_KEY) is not configured."
    );
  }
  return apiKey;
}

function retryDelay(attempt: number, jitter = true): number {
  const base = INITIAL_RETRY_DELAY * Math.pow(2, attempt);
  return jitter ? base + Math.random() * 500 : base;
}

function isRetryable(error: AxiosError): boolean {
  if (!error.response) return true; // Network error — always retry
  return [429, 502, 503, 504].includes(error.response.status);
}

class RacingApiGateway {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: config.racing.baseUrl || DEFAULT_BASE_URL,
      timeout: DEFAULT_TIMEOUT_MS,
      headers: { "Content-Type": "application/json" },
    });

    // Inject X-API-Key header on every request
    this.client.interceptors.request.use((cfg) => {
      cfg.headers["X-API-Key"] = getApiKey();
      return cfg;
    });
  }

  private async request<T>(
    method: "get" | "post",
    url: string,
    params?: Record<string, any>
  ): Promise<T> {
    let lastError: AxiosError | null = null;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const response = await this.client.request<ApiHorseRacingEnvelope<T> | T>({
          method,
          url,
          params,
        });

        const payload = response.data as any;
        if (payload && typeof payload === "object" && "data" in payload) {
          return payload.data as T;
        }
        return payload as T;
      } catch (err: any) {
        const axiosErr = err as AxiosError;
        lastError = axiosErr;

        if (!isRetryable(axiosErr)) {
          const status = axiosErr.response?.status;
          if (status === 404 || status === 403 || status === 422) {
            const errBody = (axiosErr.response?.data as any)?.error;
            console.warn(
              `[RacingApiGateway] ${status} for ${url}: ${errBody?.code || axiosErr.message}`
            );
          }
          break;
        }

        // 429 — respect Retry-After header or response body retry_after (default 30s)
        if (axiosErr.response?.status === 429) {
          const bodyRetry = (axiosErr.response.data as any)?.retry_after;
          const headerRetry = (axiosErr.response.headers as any)["retry-after"];
          const retryAfter = parseInt(bodyRetry ?? headerRetry ?? "30", 10) || 30;
          console.warn(
            `[RacingApiGateway] Rate limited (429) on ${url}. Waiting ${retryAfter}s...`
          );
          await new Promise((r) => setTimeout(r, retryAfter * 1000));
          continue;
        }

        if (attempt < MAX_RETRIES - 1) {
          const delay = retryDelay(attempt);
          console.warn(
            `[RacingApiGateway] ${url} failed (attempt ${attempt + 1}/${MAX_RETRIES}): ${axiosErr.message}. Retrying in ${Math.round(delay)}ms...`
          );
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    }

    const status = lastError?.response?.status ?? 0;
    const message = lastError?.message ?? "Unknown error";
    if (status !== 404 && status !== 403) {
      console.error(`[RacingApiGateway] All retries exhausted for ${url}: ${status} ${message}`);
    }
    throw lastError ?? new Error(`Request to ${url} failed after ${MAX_RETRIES} attempts`);
  }

  // ── 1. REFERENCE & RACECARDS / RESULTS ───────────────────────────────────

  async fetchCountries(): Promise<any[]> {
    return this.request<any[]>("get", "/v1/countries");
  }

  async fetchRacecardsToday(region?: string): Promise<any[]> {
    const params = region && region !== "all" ? { region: region.toUpperCase() } : undefined;
    return this.request<any[]>("get", "/v1/racecards/today", params);
  }

  async fetchRacecardsForDate(date: string, region?: string): Promise<any[]> {
    const params = region && region !== "all" ? { region: region.toUpperCase() } : undefined;
    return this.request<any[]>("get", `/v1/racecards/${date}`, params);
  }

  async fetchResults(date: string, region?: string): Promise<any[]> {
    const params = region && region !== "all" ? { region: region.toUpperCase() } : undefined;
    return this.request<any[]>("get", `/v1/results/${date}`, params);
  }

  async fetchRaceDetails(raceId: string): Promise<any> {
    return this.request<any>("get", `/v1/races/${raceId}`);
  }

  async fetchSingleRacecard(raceId: string): Promise<any> {
    return this.fetchRaceDetails(raceId);
  }

  // ── 2. HORSES & PEDIGREE (BREEDING) ──────────────────────────────────────

  async searchHorse(name: string): Promise<any> {
    return this.request("get", "/v1/horses/search", { name });
  }

  async fetchHorseProfile(horseId: string): Promise<any> {
    return this.request("get", `/v1/horses/${horseId}`);
  }

  async fetchHorseProProfile(horseId: string): Promise<any> {
    return this.fetchHorseProfile(horseId);
  }

  async fetchHorsePedigree(horseId: string): Promise<any> {
    return this.request("get", `/v1/horses/${horseId}/pedigree`);
  }

  async fetchHorseForm(horseId: string): Promise<any> {
    return this.request("get", `/v1/horses/${horseId}/form`);
  }

  // ── 3. ODDS / PRICES ─────────────────────────────────────────────────────
  // On apihorseracing.com, SP and market price paths are returned directly
  // inside GET /v1/races/{race_id} on each runner.
  async fetchOdds(raceId: string): Promise<any> {
    return this.fetchRaceDetails(raceId);
  }
}

// Singleton — one client instance, one rate-limit state
export const racingApiGateway = new RacingApiGateway();

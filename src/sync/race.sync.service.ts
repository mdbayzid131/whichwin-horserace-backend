import { RaceStatus } from "@prisma/client";
import { prisma } from "../helpers/prisma.js";
import { racingApiGateway } from "./racing-api.gateway.js";
import { CacheService } from "../cache/cache.service.js";
import { Queues, JOB_NAMES } from "../queues/queue.registry.js";

// All 37 countries from apihorseracing.com (/v1/countries) + common aliases
const COUNTRY_MAP: Record<string, { code: string; name: string }> = {
  usa:  { code: "usa", name: "United States" },
  us:   { code: "usa", name: "United States" },
  gb:   { code: "gb",  name: "Great Britain" },
  uk:   { code: "gb",  name: "Great Britain" },
  eng:  { code: "gb",  name: "Great Britain" },
  fr:   { code: "fr",  name: "France" },
  swe:  { code: "swe", name: "Sweden" },
  tur:  { code: "tur", name: "Turkey" },
  tr:   { code: "tur", name: "Turkey" },
  ire:  { code: "ire", name: "Ireland" },
  ie:   { code: "ire", name: "Ireland" },
  eire: { code: "ire", name: "Ireland" },
  rsa:  { code: "rsa", name: "South Africa" },
  za:   { code: "rsa", name: "South Africa" },
  aus:  { code: "aus", name: "Australia" },
  au:   { code: "aus", name: "Australia" },
  kor:  { code: "kor", name: "South Korea" },
  kr:   { code: "kor", name: "South Korea" },
  can:  { code: "can", name: "Canada" },
  ca:   { code: "can", name: "Canada" },
  jpn:  { code: "jpn", name: "Japan" },
  jp:   { code: "jpn", name: "Japan" },
  ger:  { code: "ger", name: "Germany" },
  deu:  { code: "ger", name: "Germany" },
  de:   { code: "ger", name: "Germany" },
  chi:  { code: "chi", name: "Chile" },
  cl:   { code: "chi", name: "Chile" },
  bel:  { code: "bel", name: "Belgium" },
  be:   { code: "bel", name: "Belgium" },
  hk:   { code: "hk",  name: "Hong Kong" },
  uae:  { code: "uae", name: "United Arab Emirates" },
  ind:  { code: "ind", name: "India" },
  in:   { code: "ind", name: "India" },
  arg:  { code: "arg", name: "Argentina" },
  ar:   { code: "arg", name: "Argentina" },
  spa:  { code: "spa", name: "Spain" },
  es:   { code: "spa", name: "Spain" },
  net:  { code: "net", name: "Netherlands" },
  nl:   { code: "net", name: "Netherlands" },
  swi:  { code: "swi", name: "Switzerland" },
  ch:   { code: "swi", name: "Switzerland" },
  uru:  { code: "uru", name: "Uruguay" },
  uy:   { code: "uru", name: "Uruguay" },
  nir:  { code: "nir", name: "Northern Ireland" },
  aut:  { code: "aut", name: "Austria" },
  at:   { code: "aut", name: "Austria" },
  br:   { code: "br",  name: "Brazil" },
  bra:  { code: "br",  name: "Brazil" },
  nor:  { code: "nor", name: "Norway" },
  no:   { code: "nor", name: "Norway" },
  sin:  { code: "sin", name: "Singapore" },
  sg:   { code: "sin", name: "Singapore" },
  mor:  { code: "mor", name: "Morocco" },
  ma:   { code: "mor", name: "Morocco" },
  per:  { code: "per", name: "Peru" },
  pe:   { code: "per", name: "Peru" },
  den:  { code: "den", name: "Denmark" },
  dk:   { code: "den", name: "Denmark" },
  ity:  { code: "ity", name: "Italy" },
  it:   { code: "ity", name: "Italy" },
  bah:  { code: "bah", name: "Bahrain" },
  bh:   { code: "bah", name: "Bahrain" },
  fin:  { code: "fin", name: "Finland" },
  fi:   { code: "fin", name: "Finland" },
  cze:  { code: "cze", name: "Czech Republic" },
  cz:   { code: "cze", name: "Czech Republic" },
  sau:  { code: "sau", name: "Saudi Arabia" },
  sa:   { code: "sau", name: "Saudi Arabia" },
  mlt:  { code: "mlt", name: "Malta" },
  mt:   { code: "mlt", name: "Malta" },
  pol:  { code: "pol", name: "Poland" },
  pl:   { code: "pol", name: "Poland" },
};

export function normalizeRegionCode(raw?: string | null): string {
  const key = (raw || "").toString().toLowerCase().trim();
  if (!key) return "gb";
  return COUNTRY_MAP[key]?.code || key;
}

export function getCountryName(region: string): string {
  const key = (region || "").toLowerCase().trim();
  return COUNTRY_MAP[key]?.name || region.toUpperCase() || "Unknown";
}

export function detectRegionAndCountry(
  card: any,
  fallbackRegion: string = "gb"
): { region: string; country: string } {
  const rawCountry = (card.country || card.country_code || card.region || card.region_code || "")
    .toString()
    .toLowerCase()
    .trim();

  if (rawCountry && COUNTRY_MAP[rawCountry]) {
    const mapped = COUNTRY_MAP[rawCountry];
    return { region: mapped.code, country: mapped.name };
  }

  const course = (card.course || card.location || "").toString().toLowerCase().trim();
  const turkishCourses = [
    "veliefendi", "istanbul", "ankara", "75. yil", "izmir", "sirinyer",
    "bursa", "osmangazi", "adana", "yesiloba", "sanliurfa", "elazig",
    "diyarbakir", "kocaeli", "kartepe", "antalya",
  ];
  if (turkishCourses.some((c) => course.includes(c))) {
    return { region: "tur", country: "Turkey" };
  }

  if (rawCountry) {
    return { region: rawCountry, country: rawCountry.toUpperCase() };
  }

  const fb = normalizeRegionCode(fallbackRegion);
  return { region: fb, country: getCountryName(fb) };
}

function parseWeight(weightStr: string | number | null | undefined): number {
  if (weightStr === null || weightStr === undefined || weightStr === "") return 0;
  if (typeof weightStr === "number") return isNaN(weightStr) ? 0 : weightStr;
  const s = weightStr.toString().trim();
  const numeric = Number(s);
  if (!isNaN(numeric)) return numeric;
  const parts = s.split("-");
  if (parts.length === 2) {
    const stones = parseInt(parts[0], 10);
    const lbs = parseInt(parts[1], 10);
    if (!isNaN(stones) && !isNaN(lbs)) return stones * 14 + lbs;
  }
  return parseFloat(s) || 0;
}

function mapStatus(card: any): RaceStatus {
  if (card.result_available === true) return "FINISHED";
  const raw = (card.stage || card.race_status || card.status || "").toString().toLowerCase();
  if (raw === "finished" || raw === "result" || raw === "settled") return "FINISHED";
  if (raw === "live" || raw === "off" || raw === "in_progress") return "LIVE";
  return "UPCOMING";
}

function parseConfiguredRegions(): Set<string> | null {
  const raw = (process.env.RACING_API_REGIONS || "ALL").trim();
  if (!raw || raw.toUpperCase() === "ALL") return null; // null = sync all 37 countries
  const set = new Set(
    raw
      .split(",")
      .map((r) => normalizeRegionCode(r))
      .filter((r) => r.length > 0)
  );
  return set.size > 0 ? set : null;
}

/**
 * Flatten apihorseracing.com meetings[] -> race[] while preserving meeting-level
 * metadata (course, country, region, date, going, surface) on each race object.
 * Also supports legacy flat racecards[]/results[] arrays if returned.
 */
function flattenMeetingsToRaces(payload: any): any[] {
  if (!payload) return [];
  const items: any[] = Array.isArray(payload)
    ? payload
    : payload.racecards || payload.results || payload.meetings || [];

  const flattened: any[] = [];
  for (const item of items) {
    if (Array.isArray(item.races)) {
      for (const race of item.races) {
        flattened.push({
          ...race,
          meeting_id: race.meeting_id || item.meeting_id,
          course_id:  race.course_id  || item.course_id,
          course:     race.course     || item.course,
          country:    race.country    || item.country,
          region:     race.region     || item.region,
          date:       race.date       || item.date,
          going:      race.going      ?? item.going,
          surface:    race.surface    ?? item.surface,
        });
      }
    } else if (item.race_id) {
      flattened.push(item);
    }
  }
  return flattened;
}

export interface RaceSyncResult {
  success: boolean;
  created: number;
  updated: number;
  skipped: number;
  durationMs: number;
  errors: string[];
}

// ─────────────────────────────────────────────────────────────────────────────
// RaceSyncService
//
// Single responsibility: sync racecards & results from apihorseracing.com → PostgreSQL.
// Supports all 37 countries (including Turkey / TUR) in a single date request.
// ─────────────────────────────────────────────────────────────────────────────
export class RaceSyncService {
  static async syncUpcoming(days = 3): Promise<RaceSyncResult> {
    const start = Date.now();
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors: string[] = [];
    const allowedRegions = parseConfiguredRegions();

    for (let i = 0; i < days; i++) {
      const date = new Date();
      date.setDate(date.getDate() + i);
      const dateStr = date.toISOString().split("T")[0];

      try {
        console.log(`[RaceSync] Syncing upcoming racecards for date: ${dateStr}`);
        const payload =
          i === 0
            ? await racingApiGateway.fetchRacecardsToday()
            : await racingApiGateway.fetchRacecardsForDate(dateStr);

        const races = flattenMeetingsToRaces(payload);
        for (const card of races) {
          const { region } = detectRegionAndCountry(card);
          if (allowedRegions && !allowedRegions.has(region)) {
            skipped++;
            continue;
          }

          try {
            // If runners is a numeric count rather than an array, fetch full race details
            let fullCard = card;
            if (!Array.isArray(card.runners) && card.race_id) {
              fullCard = {
                ...card,
                ...(await racingApiGateway.fetchRaceDetails(card.race_id)),
              };
              await new Promise((r) => setTimeout(r, 120));
            }

            const status = mapStatus(fullCard);
            const result = await RaceSyncService._upsertRacecard(fullCard, status, region);
            if (status === "FINISHED") {
              await RaceSyncService._upsertResults(fullCard);
            }
            if (result === "created") created++;
            else updated++;
          } catch (err: any) {
            errors.push(`Race ${card.race_id} (${region}): ${err.message}`);
          }
        }
      } catch (err: any) {
        errors.push(`Racecards date ${dateStr}: ${err.message}`);
      }
    }

    await CacheService.invalidateRace();
    return {
      success: errors.length === 0,
      created,
      updated,
      skipped,
      durationMs: Date.now() - start,
      errors,
    };
  }

  static async syncResults(days = 3): Promise<RaceSyncResult> {
    const start = Date.now();
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const errors: string[] = [];
    const allowedRegions = parseConfiguredRegions();

    for (let i = 0; i < days; i++) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const dateStr = date.toISOString().split("T")[0];

      try {
        console.log(`[RaceSync] Syncing race results for date: ${dateStr}`);
        const payload = await racingApiGateway.fetchResults(dateStr);
        const races = flattenMeetingsToRaces(payload);

        for (const card of races) {
          const { region } = detectRegionAndCountry(card);
          if (allowedRegions && !allowedRegions.has(region)) {
            skipped++;
            continue;
          }

          try {
            let fullCard = card;
            if (!Array.isArray(card.runners) && card.race_id) {
              fullCard = {
                ...card,
                ...(await racingApiGateway.fetchRaceDetails(card.race_id)),
              };
              await new Promise((r) => setTimeout(r, 120));
            }

            const result = await RaceSyncService._upsertRacecard(fullCard, "FINISHED", region);
            await RaceSyncService._upsertResults(fullCard);
            if (result === "created") created++;
            else updated++;
          } catch (err: any) {
            errors.push(`Result race ${card.race_id} (${region}): ${err.message}`);
          }
        }
      } catch (err: any) {
        errors.push(`Results date ${dateStr}: ${err.message}`);
      }
    }

    await CacheService.invalidateRace();
    return {
      success: errors.length === 0,
      created,
      updated,
      skipped,
      durationMs: Date.now() - start,
      errors,
    };
  }

  static async enqueueEnrichment(
    raceId: string,
    externalId: string,
    raceStatus?: string
  ): Promise<void> {
    try {
      if (raceStatus !== "FINISHED") {
        await Queues.odds.add(JOB_NAMES.SYNC_LIVE_ODDS, { raceId, externalId }, { priority: 2 });
      }

      const entries = await prisma.raceEntry.findMany({
        where: { raceId },
        include: { horse: true, jockey: true, trainer: true },
      });

      for (const entry of entries) {
        if (entry.horse?.externalId) {
          await Queues.horse.add(
            JOB_NAMES.SYNC_HORSES,
            { horseId: entry.horseId, externalId: entry.horse.externalId },
            { priority: 3 }
          );
        }
        if (entry.jockeyId) {
          await Queues.jockey.add(
            JOB_NAMES.SYNC_JOCKEYS,
            { jockeyId: entry.jockeyId, externalId: entry.jockey?.externalId || entry.jockeyId },
            { priority: 3 }
          );
        }
        if (entry.trainerId) {
          await Queues.trainer.add(
            JOB_NAMES.SYNC_TRAINERS,
            { trainerId: entry.trainerId, externalId: entry.trainer?.externalId || entry.trainerId },
            { priority: 3 }
          );
        }
      }
    } catch (e: any) {
      console.error(`[RaceSyncService] Failed to enqueue enrichment for race ${raceId}:`, e.message);
    }
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  private static async _upsertRacecard(
    card: any,
    status: RaceStatus,
    region: string
  ): Promise<"created" | "updated"> {
    const externalId = card.race_id?.toString();
    if (!externalId) throw new Error("Missing race_id");

    const { region: detectedRegion, country: detectedCountry } = detectRegionAndCountry(card, region);
    const runners: any[] = Array.isArray(card.runners) ? card.runners : [];

    const prizeRaw = card.prize ?? card.prize_money ?? card.purse;
    const raceData = {
      externalId,
      name:              card.race_name || card.name || "Unknown Race",
      date:              new Date(card.date),
      time:              card.off_time || card.time || "",
      location:          card.course || "Unknown Course",
      country:           detectedCountry,
      region:            detectedRegion,
      surface:           card.surface || null,
      distance:          card.distance || (card.distance_f ? `${card.distance_f}f` : null),
      distanceF:         card.distance_f?.toString() || null,
      distanceRound:     card.distance_round || null,
      prize:             prizeRaw != null ? prizeRaw.toString() : null,
      raceClass:         card.class?.toString() || null,
      raceType:          card.run_type || card.type || null,
      ageBand:           card.age_band || card.age || null,
      sexRestriction:    card.sex_restriction || null,
      fieldSize:         card.field_size ?? (runners.length > 0 ? runners.length : null),
      pattern:           card.pattern || null,
      ratingBand:        card.rating_band || null,
      status,
      courseId:          card.course_id?.toString() || null,
      offDt:             card.off_utc || card.off_dt || null,
      goingDetailed:     card.going_detailed || card.going || null,
      railMovements:     card.rail_movements || null,
      stalls:            card.stalls || null,
      weather:           card.weather || null,
      jumps:             card.jumps || null,
      bigRace:           card.big_race ?? null,
      isAbandoned:       card.is_abandoned ?? null,
      tip:               card.tip || null,
      verdict:           card.verdict || null,
      winningTimeDetail: card.winning_time_detail || card.winning_time || null,
      comments:          card.comments || null,
      nonRunners:        card.non_runners || null,
    };

    const existing = await prisma.race.findUnique({
      where: { externalId },
      select: { id: true },
    });

    if (!existing) {
      await prisma.race.create({ data: raceData });
    } else {
      await prisma.race.update({ where: { externalId }, data: raceData });
    }

    for (const runner of runners) {
      await RaceSyncService._upsertRunner(externalId, runner, detectedRegion);
    }

    const raceId = existing
      ? existing.id
      : (await prisma.race.findUnique({ where: { externalId }, select: { id: true } }))?.id;
    if (raceId) {
      await RaceSyncService.enqueueEnrichment(raceId, externalId, status);
    }

    return existing ? "updated" : "created";
  }

  private static async _upsertRunner(
    raceExternalId: string,
    runner: any,
    raceRegion: string
  ): Promise<void> {
    const race = await prisma.race.findUnique({
      where: { externalId: raceExternalId },
      select: { id: true },
    });
    if (!race || !runner.horse) return;

    const breeding = runner.breeding && typeof runner.breeding === "object" ? runner.breeding : {};
    const sireName = runner.sire || breeding.sire || null;
    const sireExtId = (runner.sire_id ?? breeding.sire_id)?.toString() || null;
    const damName = runner.dam || breeding.dam || null;
    const damExtId = (runner.dam_id ?? breeding.dam_id)?.toString() || null;
    const damSireName = runner.damsire || breeding.damsire || breeding.dam_sire || null;
    const damSireExtId = (runner.damsire_id ?? breeding.damsire_id ?? breeding.dam_sire_id)?.toString() || null;

    // ── 1. Sire ────────────────────────────────────────────────────────────
    let sireModelId: string | null = null;
    if (sireName) {
      const extId = sireExtId || `sire-${sireName.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
      let sire = await prisma.sire.findFirst({
        where: { OR: [{ name: sireName }, { externalId: extId }] },
      });
      if (!sire) {
        try {
          sire = await prisma.sire.create({ data: { name: sireName, externalId: extId } });
        } catch {
          sire = await prisma.sire.findFirst({
            where: { OR: [{ name: sireName }, { externalId: extId }] },
          });
        }
      }
      if (sire) sireModelId = sire.id;
    }

    // ── 2. Dam ─────────────────────────────────────────────────────────────
    let damModelId: string | null = null;
    if (damName) {
      const extId = damExtId || `dam-${damName.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
      let dam = await prisma.dam.findFirst({
        where: { OR: [{ name: damName }, { externalId: extId }] },
      });
      if (!dam) {
        try {
          dam = await prisma.dam.create({ data: { name: damName, externalId: extId } });
        } catch {
          dam = await prisma.dam.findFirst({
            where: { OR: [{ name: damName }, { externalId: extId }] },
          });
        }
      }
      if (dam) damModelId = dam.id;
    }

    // ── 3. DamSire ─────────────────────────────────────────────────────────
    let damSireModelId: string | null = null;
    if (damSireName) {
      const extId =
        damSireExtId || `damsire-${damSireName.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
      let damSire = await prisma.damSire.findFirst({
        where: { OR: [{ name: damSireName }, { externalId: extId }] },
      });
      if (!damSire) {
        try {
          damSire = await prisma.damSire.create({
            data: { name: damSireName, externalId: extId },
          });
        } catch {
          damSire = await prisma.damSire.findFirst({
            where: { OR: [{ name: damSireName }, { externalId: extId }] },
          });
        }
      }
      if (damSire) damSireModelId = damSire.id;
    }

    // ── 4. Horse ───────────────────────────────────────────────────────────
    const horseExtId = runner.horse_id?.toString() || null;
    let horse = await prisma.horse.findFirst({
      where: horseExtId
        ? { OR: [{ externalId: horseExtId }, { name: runner.horse }] }
        : { name: runner.horse },
      select: {
        id: true,
        externalId: true,
        sireModelId: true,
        damModelId: true,
        damSireModelId: true,
      },
    });

    const horseData = {
      externalId:     horseExtId,
      name:           runner.horse,
      age:            runner.age ? parseInt(runner.age, 10) : null,
      sex:            runner.sex || null,
      sireName,
      damName,
      damSireName,
      sireId:         sireExtId,
      damId:          damExtId,
      damSireId:      damSireExtId,
      owner:          runner.owner || null,
      trainer:        runner.trainer || null,
      country:        runner.region || raceRegion || null,
      colour:         runner.colour || null,
      breeder:        runner.breeder || null,
      damRegion:      runner.dam_region || null,
      sireRegion:     runner.sire_region || null,
      damSireRegion:  runner.damsire_region || null,
      sireModelId,
      damModelId,
      damSireModelId,
    };

    if (!horse) {
      horse = await prisma.horse.create({
        data: horseData,
        select: {
          id: true,
          externalId: true,
          sireModelId: true,
          damModelId: true,
          damSireModelId: true,
        },
      });
    } else {
      const patch: any = {};
      if (!horse.externalId && horseExtId) patch.externalId = horseExtId;
      if (!horse.sireModelId && sireModelId) patch.sireModelId = sireModelId;
      if (!horse.damModelId && damModelId) patch.damModelId = damModelId;
      if (!horse.damSireModelId && damSireModelId) patch.damSireModelId = damSireModelId;
      if (Object.keys(patch).length > 0) {
        await prisma.horse.update({ where: { id: horse.id }, data: patch });
      }
    }

    // ── 5. Trainer ─────────────────────────────────────────────────────────
    let trainer = null;
    if (runner.trainer) {
      trainer = await prisma.trainer.findFirst({
        where: runner.trainer_id
          ? { OR: [{ externalId: runner.trainer_id.toString() }, { name: runner.trainer }] }
          : { name: runner.trainer },
        select: { id: true },
      });
      if (!trainer) {
        try {
          trainer = await prisma.trainer.create({
            data: {
              externalId: runner.trainer_id?.toString() || null,
              name:       runner.trainer,
              location:   runner.trainer_location || null,
            },
            select: { id: true },
          });
        } catch {
          trainer = await prisma.trainer.findFirst({
            where: { name: runner.trainer },
            select: { id: true },
          });
        }
      }
    }

    // ── 6. Owner ───────────────────────────────────────────────────────────
    let owner = null;
    if (runner.owner) {
      owner = await prisma.owner.findFirst({
        where: runner.owner_id
          ? { OR: [{ externalId: runner.owner_id.toString() }, { name: runner.owner }] }
          : { name: runner.owner },
        select: { id: true },
      });
      if (!owner) {
        try {
          owner = await prisma.owner.create({
            data: {
              externalId: runner.owner_id?.toString() || null,
              name:       runner.owner,
            },
            select: { id: true },
          });
        } catch {
          owner = await prisma.owner.findFirst({
            where: { name: runner.owner },
            select: { id: true },
          });
        }
      }
    }

    // ── 7. Jockey ──────────────────────────────────────────────────────────
    let jockey = null;
    if (runner.jockey) {
      jockey = await prisma.jockey.findFirst({
        where: runner.jockey_id
          ? { OR: [{ externalId: runner.jockey_id.toString() }, { name: runner.jockey }] }
          : { name: runner.jockey },
        select: { id: true },
      });
      if (!jockey) {
        try {
          jockey = await prisma.jockey.create({
            data: {
              externalId: runner.jockey_id?.toString() || null,
              name:       runner.jockey,
            },
            select: { id: true },
          });
        } catch {
          jockey = await prisma.jockey.findFirst({
            where: { name: runner.jockey },
            select: { id: true },
          });
        }
      }
    }

    // ── 8. Race Entry ──────────────────────────────────────────────────────
    const rawWeight = runner.lbs ?? runner.weight;
    const entryData = {
      raceId:          race.id,
      horseId:         horse.id,
      jockeyId:        jockey?.id || null,
      trainerId:       trainer?.id || null,
      ownerId:         owner?.id || null,
      jockeyName:      runner.jockey || null,
      trainerName:     runner.trainer || null,
      ownerName:       runner.owner || null,
      weight:          parseWeight(rawWeight),
      weightStr:       rawWeight != null ? rawWeight.toString() : null,
      draw:            runner.draw != null ? parseInt(runner.draw, 10) : null,
      number:          (runner.cloth ?? runner.number)?.toString() || null,
      sexCode:         runner.sex_code || null,
      colour:          runner.colour || null,
      age:             runner.age ? parseInt(runner.age, 10) : null,
      comment:         runner.comment || null,
      spotlight:       runner.spotlight || null,
      headgear:        runner.headgear || null,
      headgearRun:     runner.headgear_run || null,
      windSurgery:     runner.wind_surgery || null,
      windSurgeryRun:  runner.wind_surgery_run || null,
      ofr:             (runner.official_rating ?? runner.ofr)?.toString() || null,
      rpr:             runner.rpr?.toString() || null,
      ts:              (runner.speed_figure ?? runner.ts)?.toString() || null,
      silkUrl:         runner.silk_url || runner.silk || null,
      lastRun:         (runner.last_run_days ?? runner.last_run)?.toString() || null,
      form:            runner.form || null,
      trainerRtf:      runner.trainer_rtf || null,
      trainerLocation: runner.trainer_location || null,
    };

    await prisma.raceEntry.upsert({
      where:  { raceId_horseId: { raceId: race.id, horseId: horse.id } },
      update: entryData,
      create: entryData,
    });
  }

  private static async _upsertResults(card: any): Promise<void> {
    const externalId = card.race_id?.toString();
    if (!externalId) return;
    const race = await prisma.race.findUnique({ where: { externalId }, select: { id: true } });
    if (!race) return;

    const prizeRaw = card.prize ?? card.prize_money ?? card.purse;
    const prizeVal = prizeRaw ? parseFloat(prizeRaw.toString().replace(/[^0-9.]/g, "")) : 0;
    const runners: any[] = Array.isArray(card.runners) ? card.runners : [];

    for (const runner of runners) {
      if (runner.position === null || runner.position === undefined) continue;
      const pos = parseInt(runner.position, 10);
      if (isNaN(pos)) continue;

      const horse = await prisma.horse.findFirst({
        where: runner.horse_id
          ? { OR: [{ externalId: runner.horse_id.toString() }, { name: runner.horse }] }
          : { name: runner.horse },
        select: { id: true },
      });
      if (!horse) continue;

      const jockey = runner.jockey
        ? await prisma.jockey.findFirst({
            where: runner.jockey_id
              ? { OR: [{ externalId: runner.jockey_id.toString() }, { name: runner.jockey }] }
              : { name: runner.jockey },
            select: { id: true },
          })
        : null;

      let earnings = 0;
      if (prizeVal > 0) {
        if (pos === 1) earnings = prizeVal * 0.60;
        else if (pos === 2) earnings = prizeVal * 0.20;
        else if (pos === 3) earnings = prizeVal * 0.12;
        else if (pos === 4) earnings = prizeVal * 0.08;
      }

      const resultData = {
        jockeyId: jockey?.id || null,
        position: pos,
        time:     card.winning_time || null,
        sp:       (runner.sp_decimal ?? runner.sp)?.toString() || null,
        earnings: earnings || null,
        btn:      (runner.beaten_distance ?? runner.btn)?.toString() || null,
        ovrBtn:   runner.ovr_btn?.toString() || null,
        or:       (runner.official_rating ?? runner.or)?.toString() || null,
        rpr:      runner.rpr?.toString() || null,
        tsr:      (runner.speed_figure ?? runner.tsr)?.toString() || null,
      };

      await prisma.raceResult.upsert({
        where: { raceId_horseId: { raceId: race.id, horseId: horse.id } },
        update: resultData,
        create: {
          raceId:  race.id,
          horseId: horse.id,
          ...resultData,
        },
      });

      // Update horse career & rolling form stats locally from RaceResult
      const allResults = await prisma.raceResult.findMany({
        where: { horseId: horse.id },
        include: { race: { select: { date: true } } },
      });
      const now = Date.now();
      const ms30d = 30 * 24 * 60 * 60 * 1000;
      const ms90d = 90 * 24 * 60 * 60 * 1000;
      const r30 = allResults.filter((r) => now - new Date(r.race.date).getTime() <= ms30d);
      const r90 = allResults.filter((r) => now - new Date(r.race.date).getTime() <= ms90d);

      await prisma.horse.update({
        where: { id: horse.id },
        data: {
          wins:          allResults.filter((r) => r.position === 1).length,
          seconds:       allResults.filter((r) => r.position === 2).length,
          thirds:        allResults.filter((r) => r.position === 3).length,
          fourths:       allResults.filter((r) => r.position === 4).length,
          totalRaces:    allResults.length,
          totalEarnings: allResults.reduce((s, r) => s + (r.earnings ?? 0), 0),
          runsLast30d:   r30.length,
          winsLast30d:   r30.filter((r) => r.position === 1).length,
          runsLast90d:   r90.length,
          winsLast90d:   r90.filter((r) => r.position === 1).length,
          lastRaceDate:  new Date(card.date),
        },
      });
    }
  }
}

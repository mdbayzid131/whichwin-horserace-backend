import { prisma } from "../../../helpers/prisma.js";
import { racingApiGateway } from "../../../sync/racing-api.gateway.js";

function calculatePower(
  total: number,
  first: number,
  second: number,
  third: number,
  fourth: number
): number {
  if (!total || total <= 0) return 0;
  return parseFloat(((first * 4 + second * 3 + third * 2 + fourth * 1) / total).toFixed(4));
}

function summarizeResults(results: Array<{ position: number; earnings?: number | null; race?: { date: Date } }>) {
  const total = results.length;
  const wins = results.filter((r) => r.position === 1).length;
  const seconds = results.filter((r) => r.position === 2).length;
  const thirds = results.filter((r) => r.position === 3).length;
  const fourths = results.filter((r) => r.position === 4).length;
  const totalEarnings = results.reduce((sum, r) => sum + (r.earnings ?? 0), 0);

  const now = Date.now();
  const ms30d = 30 * 24 * 60 * 60 * 1000;
  const ms90d = 90 * 24 * 60 * 60 * 1000;
  const r30 = results.filter((r) => r.race?.date && now - new Date(r.race.date).getTime() <= ms30d);
  const r90 = results.filter((r) => r.race?.date && now - new Date(r.race.date).getTime() <= ms90d);

  return {
    total,
    wins,
    seconds,
    thirds,
    fourths,
    totalEarnings,
    runsLast30d: r30.length,
    winsLast30d: r30.filter((r) => r.position === 1).length,
    runsLast90d: r90.length,
    winsLast90d: r90.filter((r) => r.position === 1).length,
  };
}

function parseSpDecimal(val: any): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return isNaN(val) ? null : val;
  const s = val.toString().trim();
  if (s.includes("/")) {
    const [num, den] = s.split("/").map(Number);
    if (num > 0 && den > 0) return parseFloat((num / den + 1).toFixed(3));
  }
  const parsed = parseFloat(s);
  return isNaN(parsed) ? null : parsed;
}

export class EnrichmentService {
  // ─────────────────────────────────────────────────────────────────────────────
  // HORSE ENRICHMENT (API profile/pedigree + DB-aggregated career stats)
  // ─────────────────────────────────────────────────────────────────────────────
  static async enrichHorse(horseId: string, externalId: string): Promise<boolean> {
    try {
      console.log(`[Enrichment] Enriching horse: ${horseId} (API ID: ${externalId})`);

      const existingHorse = await prisma.horse.findUnique({
        where: { id: horseId },
        select: {
          enrichedAt: true,
          sireName: true,
          damName: true,
          damSireName: true,
          sex: true,
        },
      });

      const enrichedRecently =
        existingHorse?.enrichedAt &&
        Date.now() - new Date(existingHorse.enrichedAt).getTime() < 7 * 24 * 60 * 60 * 1000;
      const hasPedigree =
        Boolean(existingHorse?.sireName && existingHorse?.damName && existingHorse?.damSireName);

      let profile: any = {};
      if (!enrichedRecently && externalId && !externalId.startsWith("horse-")) {
        try {
          profile = (await racingApiGateway.fetchHorseProfile(externalId)) || {};
        } catch {
          // Profile may be unavailable on lower tiers or missing; proceed with DB stats
        }
      }

      let pedigree: any = {};
      if (!hasPedigree && !enrichedRecently && externalId && !externalId.startsWith("horse-")) {
        try {
          pedigree = (await racingApiGateway.fetchHorsePedigree(externalId)) || {};
        } catch {
          // Pedigree endpoint optional if already populated from runner
        }
      }

      const pedObj = pedigree?.pedigree && typeof pedigree.pedigree === "object" ? pedigree.pedigree : pedigree;
      const sireName = profile.sire || pedObj?.sire?.name || (typeof pedObj?.sire === "string" ? pedObj.sire : undefined);
      const sireExtId = (profile.sire_id ?? pedObj?.sire?.bloodstock_id ?? pedObj?.sire_id)?.toString() || undefined;
      const damName = profile.dam || pedObj?.dam?.name || (typeof pedObj?.dam === "string" ? pedObj.dam : undefined);
      const damExtId = (profile.dam_id ?? pedObj?.dam?.bloodstock_id ?? pedObj?.dam_id)?.toString() || undefined;
      const damSireName =
        profile.damsire || pedObj?.damsire?.name || pedObj?.dam_sire?.name ||
        (typeof pedObj?.damsire === "string" ? pedObj.damsire : undefined);
      const damSireExtId =
        (profile.damsire_id ?? pedObj?.damsire?.bloodstock_id ?? pedObj?.dam_sire?.bloodstock_id ?? pedObj?.damsire_id ?? pedObj?.dam_sire_id)?.toString() ||
        undefined;

      // Aggregate career stats from our PostgreSQL RaceResult table
      const dbResults = await prisma.raceResult.findMany({
        where: { horseId },
        include: { race: { select: { date: true } } },
      });
      const stats = summarizeResults(dbResults);

      await prisma.horse.updateMany({
        where: { id: horseId },
        data: {
          age: profile.dob
            ? new Date().getFullYear() - new Date(profile.dob).getFullYear()
            : profile.age
            ? parseInt(profile.age, 10)
            : undefined,
          sex: profile.sex || undefined,
          sexCode: profile.sex_code || undefined,
          dob: profile.dob || undefined,
          breeder: profile.breeder || undefined,
          sireId: sireExtId,
          sireName,
          damId: damExtId,
          damName,
          damSireId: damSireExtId,
          damSireName,
          totalRaces: stats.total,
          wins: stats.wins,
          seconds: stats.seconds,
          thirds: stats.thirds,
          fourths: stats.fourths,
          totalEarnings: stats.totalEarnings,
          runsLast30d: stats.runsLast30d,
          winsLast30d: stats.winsLast30d,
          runsLast90d: stats.runsLast90d,
          winsLast90d: stats.winsLast90d,
          enrichedAt: new Date(),
          enrichedSource: "db+api",
        },
      });

      // Recompute pedigree offspring stats from DB
      const horse = await prisma.horse.findUnique({
        where: { id: horseId },
        select: {
          sireId: true,
          sireName: true,
          damId: true,
          damName: true,
          damSireId: true,
          damSireName: true,
        },
      });

      const sName = sireName || horse?.sireName;
      const sExt = sireExtId || horse?.sireId || (sName ? `sire-${sName.toLowerCase().replace(/[^a-z0-9]/g, "-")}` : "");
      if (sName && sExt) await EnrichmentService.enrichSire(sExt, sName);

      const dName = damName || horse?.damName;
      const dExt = damExtId || horse?.damId || (dName ? `dam-${dName.toLowerCase().replace(/[^a-z0-9]/g, "-")}` : "");
      if (dName && dExt) await EnrichmentService.enrichDam(dExt, dName);

      const dsName = damSireName || horse?.damSireName;
      const dsExt =
        damSireExtId ||
        horse?.damSireId ||
        (dsName ? `damsire-${dsName.toLowerCase().replace(/[^a-z0-9]/g, "-")}` : "");
      if (dsName && dsExt) await EnrichmentService.enrichDamSire(dsExt, dsName);

      return true;
    } catch (error: any) {
      console.error(`[Enrichment] Failed to enrich horse ${horseId}:`, error.message);
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // PEDIGREE ENRICHMENT (DB-aggregated offspring 1st–4th stats)
  // ─────────────────────────────────────────────────────────────────────────────
  static async enrichSire(externalId: string, name: string): Promise<boolean> {
    try {
      let sire = await prisma.sire.findFirst({
        where: { OR: [{ externalId }, { name }] },
      });
      if (!sire) {
        try {
          sire = await prisma.sire.create({ data: { name, externalId } });
        } catch {
          sire = (await prisma.sire.findFirst({ where: { OR: [{ externalId }, { name }] } }))!;
        }
      }

      const offspringResults = await prisma.raceResult.findMany({
        where: {
          horse: {
            OR: [{ sireModelId: sire.id }, { sireName: { equals: name, mode: "insensitive" } }],
          },
        },
        select: { position: true },
      });

      const stats = summarizeResults(offspringResults);
      const power = calculatePower(stats.total, stats.wins, stats.seconds, stats.thirds, stats.fourths);
      const winRate = stats.total > 0 ? stats.wins / stats.total : 0;
      const placeRate =
        stats.total > 0 ? (stats.wins + stats.seconds + stats.thirds) / stats.total : 0;

      await prisma.sire.update({
        where: { id: sire.id },
        data: {
          externalId,
          totalOffspring: stats.total,
          wins: stats.wins,
          seconds: stats.seconds,
          thirds: stats.thirds,
          fourths: stats.fourths,
          winRate,
          placeRate,
          power,
          enrichedAt: new Date(),
        },
      });

      await prisma.horse.updateMany({
        where: { sireName: { equals: name, mode: "insensitive" } },
        data: { sirePower: power, sirePlaceRate: placeRate, sireModelId: sire.id },
      });

      return true;
    } catch (e: any) {
      console.error(`[PedigreeEnrichment] Sire ${name} failed:`, e.message);
      return false;
    }
  }

  static async enrichDam(externalId: string, name: string): Promise<boolean> {
    try {
      let dam = await prisma.dam.findFirst({
        where: { OR: [{ externalId }, { name }] },
      });
      if (!dam) {
        try {
          dam = await prisma.dam.create({ data: { name, externalId } });
        } catch {
          dam = (await prisma.dam.findFirst({ where: { OR: [{ externalId }, { name }] } }))!;
        }
      }

      const progenyResults = await prisma.raceResult.findMany({
        where: {
          horse: {
            OR: [{ damModelId: dam.id }, { damName: { equals: name, mode: "insensitive" } }],
          },
        },
        select: { position: true },
      });

      const stats = summarizeResults(progenyResults);
      const power = calculatePower(stats.total, stats.wins, stats.seconds, stats.thirds, stats.fourths);
      const winRate = stats.total > 0 ? stats.wins / stats.total : 0;
      const placeRate =
        stats.total > 0 ? (stats.wins + stats.seconds + stats.thirds) / stats.total : 0;

      await prisma.dam.update({
        where: { id: dam.id },
        data: {
          externalId,
          totalProgeny: stats.total,
          wins: stats.wins,
          seconds: stats.seconds,
          thirds: stats.thirds,
          fourths: stats.fourths,
          winRate,
          placeRate,
          power,
          enrichedAt: new Date(),
        },
      });

      await prisma.horse.updateMany({
        where: { damName: { equals: name, mode: "insensitive" } },
        data: { damPower: power, damPlaceRate: placeRate, damModelId: dam.id },
      });

      return true;
    } catch (e: any) {
      console.error(`[PedigreeEnrichment] Dam ${name} failed:`, e.message);
      return false;
    }
  }

  static async enrichDamSire(externalId: string, name: string): Promise<boolean> {
    try {
      let damSire = await prisma.damSire.findFirst({
        where: { OR: [{ externalId }, { name }] },
      });
      if (!damSire) {
        try {
          damSire = await prisma.damSire.create({ data: { name, externalId } });
        } catch {
          damSire = (await prisma.damSire.findFirst({ where: { OR: [{ externalId }, { name }] } }))!;
        }
      }

      const offspringResults = await prisma.raceResult.findMany({
        where: {
          horse: {
            OR: [
              { damSireModelId: damSire.id },
              { damSireName: { equals: name, mode: "insensitive" } },
            ],
          },
        },
        select: { position: true },
      });

      const stats = summarizeResults(offspringResults);
      const power = calculatePower(stats.total, stats.wins, stats.seconds, stats.thirds, stats.fourths);
      const winRate = stats.total > 0 ? stats.wins / stats.total : 0;
      const placeRate =
        stats.total > 0 ? (stats.wins + stats.seconds + stats.thirds) / stats.total : 0;

      await prisma.damSire.update({
        where: { id: damSire.id },
        data: {
          externalId,
          totalOffspring: stats.total,
          wins: stats.wins,
          seconds: stats.seconds,
          thirds: stats.thirds,
          fourths: stats.fourths,
          winRate,
          placeRate,
          power,
          enrichedAt: new Date(),
        },
      });

      await prisma.horse.updateMany({
        where: { damSireName: { equals: name, mode: "insensitive" } },
        data: { damSirePower: power, damSirePlaceRate: placeRate, damSireModelId: damSire.id },
      });

      return true;
    } catch (e: any) {
      console.error(`[PedigreeEnrichment] DamSire ${name} failed:`, e.message);
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // JOCKEY ENRICHMENT (DB-aggregated from RaceResult)
  // ─────────────────────────────────────────────────────────────────────────────
  static async enrichJockey(jockeyId: string, _externalId: string): Promise<boolean> {
    try {
      console.log(`[Enrichment] Aggregating DB stats for jockey: ${jockeyId}`);

      const results = await prisma.raceResult.findMany({
        where: { jockeyId },
        include: { race: { select: { date: true } } },
      });
      const stats = summarizeResults(results);

      await prisma.jockey.updateMany({
        where: { id: jockeyId },
        data: {
          totalRides: stats.total,
          wins: stats.wins,
          seconds: stats.seconds,
          thirds: stats.thirds,
          fourths: stats.fourths,
          ridesLast30d: stats.runsLast30d,
          winsLast30d: stats.winsLast30d,
          enrichedAt: new Date(),
          enrichedSource: "db",
        },
      });

      return true;
    } catch (e: any) {
      console.error(`[Enrichment] Failed to enrich jockey ${jockeyId}:`, e.message);
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // TRAINER ENRICHMENT (DB-aggregated from RaceEntry + RaceResult)
  // ─────────────────────────────────────────────────────────────────────────────
  static async enrichTrainer(trainerId: string, _externalId: string): Promise<boolean> {
    try {
      console.log(`[Enrichment] Aggregating DB stats for trainer: ${trainerId}`);

      const entries = await prisma.raceEntry.findMany({
        where: { trainerId },
        select: { raceId: true, horseId: true },
      });

      const results =
        entries.length > 0
          ? await prisma.raceResult.findMany({
              where: {
                OR: entries.map((e) => ({ raceId: e.raceId, horseId: e.horseId })),
              },
              include: { race: { select: { date: true } } },
            })
          : [];

      const stats = summarizeResults(results);

      await prisma.trainer.updateMany({
        where: { id: trainerId },
        data: {
          totalRuns: stats.total,
          wins: stats.wins,
          seconds: stats.seconds,
          thirds: stats.thirds,
          fourths: stats.fourths,
          runsLast30d: stats.runsLast30d,
          winsLast30d: stats.winsLast30d,
          enrichedAt: new Date(),
          enrichedSource: "db",
        },
      });

      return true;
    } catch (e: any) {
      console.error(`[Enrichment] Failed to enrich trainer ${trainerId}:`, e.message);
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // ODDS ENRICHMENT (from apihorseracing.com /v1/races/{race_id})
  // ─────────────────────────────────────────────────────────────────────────────
  static async syncOdds(raceId: string, externalId: string): Promise<boolean> {
    try {
      console.log(`[OddsSync] Syncing odds for race: ${raceId} (API ID: ${externalId})`);

      const raceDetails = await racingApiGateway.fetchRaceDetails(externalId);
      const runners: any[] = Array.isArray(raceDetails?.runners) ? raceDetails.runners : [];
      if (runners.length === 0) return false;

      await prisma.odds.deleteMany({ where: { raceId } });

      const entries = await prisma.raceEntry.findMany({
        where: { raceId },
        include: { horse: true },
      });

      for (const entry of entries) {
        const extId = entry.horse.externalId;
        const horseName = entry.horse.name.trim().toLowerCase();

        const runner = runners.find(
          (r) =>
            (extId && r.horse_id?.toString() === extId) ||
            (r.horse && r.horse.toString().trim().toLowerCase() === horseName)
        );
        if (!runner) continue;

        const spDecimal = parseSpDecimal(runner.sp_decimal ?? runner.sp);
        let latestMarketPrice: number | null = null;
        if (Array.isArray(runner.price_path) && runner.price_path.length > 0) {
          const last = runner.price_path[runner.price_path.length - 1];
          latestMarketPrice = parseSpDecimal(last?.decimal ?? last?.price);
        } else if (runner.price_path && typeof runner.price_path === "object") {
          latestMarketPrice = parseSpDecimal(
            runner.price_path.sp_decimal ?? runner.price_path.touched ?? runner.price_path.opening_decimal
          );
        }

        const winOdds = latestMarketPrice ?? spDecimal;
        if (winOdds == null && spDecimal == null) continue;

        await prisma.odds.create({
          data: {
            raceId,
            horseId: entry.horse.externalId,
            horseName: entry.horse.name,
            bookmaker: "SP / Market",
            winOdds,
            sp: spDecimal,
            source: "apihorseracing",
          },
        });

        await prisma.oddsHistory.create({
          data: {
            raceId,
            horseId: entry.horse.externalId,
            horseName: entry.horse.name,
            bookmaker: "SP / Market",
            winOdds,
          },
        });
      }

      await prisma.race.update({
        where: { id: raceId },
        data: { oddsSyncedAt: new Date() },
      });

      return true;
    } catch (e: any) {
      console.error(`[OddsSync] Failed to sync odds for race ${raceId}:`, e.message);
      return false;
    }
  }
}

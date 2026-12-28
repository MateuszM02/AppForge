// Stages 2 and 3 of repo_search: an embedding model drops junk from a large candidate pool, then a cross-encoder reads
// the need and each remaining repo together and keeps the best few for the LLM. The models are passed in
// (encoders.ts in the app, fakes in tests), so this file is plain ranking logic.

/** The fields ranking needs; upstream's Candidate type has all of them. */
export interface RankCandidate {
  fullName: string;
  description: string | null;
  topics: string[];
  stars: number;
  forks: number;
  pushedAt: string | null;
  license?: string | null;
}

export interface RankSettings {
  /** Stage 2: drop candidates below this embedding similarity, and pass at most rerankPool (K) on. */
  minSimilarity: number;
  rerankPool: number;
  /** Stage 3: drop candidates below this cross-encoder score, and keep at most finalists (N). */
  minRerankScore: number;
  /** The cross-encoder's share of the final score (the rest is popularity, credibility and recency). */
  rerankWeight: number;
  /** minmax: stretch this search's reranker scores to 0-1 before the blend, for a model that squeezes them (gte). */
  rerankScale?: 'minmax';
  finalists: number;
  /** The user asked for small / little-known projects: no popularity prior. */
  includeSmallProjects?: boolean;
  pushedWithinDays?: number | null;
  /** Allowed SPDX license IDs; applied before slicing to finalists so matching repos aren't crowded out. */
  license?: string[];
}

export interface RankDeps {
  /** Normalized embedding vectors. */
  embed(texts: string[]): Promise<Float32Array[]>;
  /** Relevance in (0,1) of each doc to the query. */
  rerank(query: string, docs: string[]): Promise<number[]>;
  /** README beginnings by lowercase fullName (optional). */
  readmeHeads?(fullNames: string[]): Promise<Map<string, string>>;
}

export interface RankStats {
  pool: number;
  belowSimilarity: number;
  reranked: number;
  belowRerankScore: number;
  finalists: number;
  /** fullNames sent to the cross-encoder. */
  shortlist: string[];
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** What stage 2 embeds: short on purpose (name, description, topics), so even thousands of repos are quick. */
export function repoText(c: RankCandidate): string {
  return [c.fullName.replace('/', ' / '), (c.description ?? '').slice(0, 300), c.topics.slice(0, 10).join(' ')].filter(Boolean).join('. ');
}

// RepoRadar's funnel priors (upstream/src/lib/funnel/narrow.ts): log-star prominence, credibility (keeps 0-star repos
// down) and recency. Neutral when the user asked for small projects.
const prominence = (stars: number, small: boolean) => (small ? 0.8 : clamp01(Math.log10(Math.max(stars, 0) + 1) / 5));
const credibility = (stars: number, forks: number, small: boolean) => (small ? 1 : clamp01(Math.log10(Math.max(stars, 0) + 2 * Math.max(forks, 0) + 1) / 2.2));
function recency(pushedAt: string | null, within: number | null | undefined): number {
  const days = pushedAt ? (Date.now() - Date.parse(pushedAt)) / 86400_000 : Infinity;
  if (within) return days <= within ? 1 : 0.2;
  return days < 30 ? 1 : days < 90 ? 0.8 : days < 180 ? 0.6 : days < 365 ? 0.4 : 0.2;
}

/** Stage 2's order: embedding similarity blended with popularity (also how search.ts picks the repos whose topics it
 * searches next). */
export const gateScore = (sim: number, c: RankCandidate, small = false) => 0.65 * sim + 0.2 * prominence(c.stars, small) + 0.15 * credibility(c.stars, c.forks, small);

export async function rankCandidates<C extends RankCandidate>(need: string, candidates: C[], s: RankSettings, deps: RankDeps) {
  const small = s.includeSmallProjects === true;
  const [queryVec, ...vecs] = await deps.embed([need, ...candidates.map(repoText)]);
  const passed = candidates.map((c, i) => ({ c, sim: vecs[i]!.reduce((d, x, k) => d + x * queryVec![k]!, 0) })).filter((x) => x.sim >= s.minSimilarity);
  // In a pool of thousands, pure similarity fills the shortlist with small repos named after the need's words
  // ("habit-tracker" x 60) and pushes out the established projects. So two thirds of the K slots go by similarity
  // blended with the popularity priors, and one third to the most-starred repos above the floor.
  const blend = (x: (typeof passed)[number]) => gateScore(x.sim, x.c, small);
  passed.sort((a, b) => blend(b) - blend(a));
  const nBlend = s.rerankPool - Math.floor(s.rerankPool / 3);
  const rest = passed.slice(nBlend);
  if (!small) rest.sort((a, b) => b.c.stars - a.c.stars);
  const shortlist = [...passed.slice(0, nBlend), ...rest.slice(0, s.rerankPool - nBlend)];

  const heads = (await deps.readmeHeads?.(shortlist.map((x) => x.c.fullName)).catch(() => null)) ?? new Map<string, string>();
  const docs = shortlist.map((x) => {
    const head = heads.get(x.c.fullName.toLowerCase());
    return head ? `${repoText(x.c)}. ${head.slice(0, 500)}` : repoText(x.c);
  });
  const ce = await deps.rerank(need, docs);
  const [lo, hi] = [Math.min(...ce), Math.max(...ce)];
  const scaled = (x: number) => (s.rerankScale === 'minmax' && hi > lo ? (x - lo) / (hi - lo) : x);
  const allowedLicenses = s.license?.length ? new Set(s.license.map((l) => l.trim().toLowerCase())) : null;
  const rankedAll = shortlist
    .map((x, i) => ({ candidate: x.c, similarity: x.sim, rerankScore: ce[i] ?? 0 }))
    .filter((r) => r.rerankScore >= s.minRerankScore)
    // Weights fitted on cached Qwen3-Reranker scores of tests/search-gold.json: the reranker alone scored nDCG 0.20,
    // as it rates small keyword-perfect repos near 1, so prominence carries most of the score (0.15 / 0.5 scored 0.60
    // with the 4B and 0.56 with the 0.6B, against 0.53 and 0.46 with ms-marco's 0.35 / 0.5).
    .map((r) => ({ ...r, score: s.rerankWeight * scaled(r.rerankScore) + 0.5 * prominence(r.candidate.stars, small) + 0.1 * credibility(r.candidate.stars, r.candidate.forks, small) + 0.05 * recency(r.candidate.pushedAt, s.pushedWithinDays) }))
    .sort((a, b) => b.score - a.score);
  const licenseFiltered = allowedLicenses
    ? rankedAll.filter((r) => allowedLicenses.has((r.candidate.license ?? '').toLowerCase()))
    : rankedAll;
  const ranked = licenseFiltered.slice(0, s.finalists);
  const stats: RankStats = {
    pool: candidates.length,
    belowSimilarity: candidates.length - passed.length,
    reranked: shortlist.length,
    belowRerankScore: shortlist.filter((_, i) => (ce[i] ?? 0) < s.minRerankScore).length,
    finalists: ranked.length,
    shortlist: shortlist.map((x) => x.c.fullName),
  };
  return { ranked, stats };
}

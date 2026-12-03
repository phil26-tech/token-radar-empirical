// Empirical Peer-Calibrated Token Launch Radar Model (v1)
//
// Derives implied launch valuations purely from the sealed snapshot's own figures — zero hardcoded
// protocol names. Category base multiples are calibrated via Empirical Bayes shrinkage over all
// live-token, non-CEX protocols in the snapshot that report both mcap_usd and tvl_usd, then
// adjusted by continuous functions of TVL scale elasticity, 7-day TVL momentum, pre-token operating
// maturity, and multi-chain footprint.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelParams {
  winsor_low: number;
  winsor_high: number;
  bayes_prior_k: number;
  scale_anchor_usd: number;
  scale_exponent: number;
  scale_min: number;
  scale_max: number;
  momentum_weight: number;
  momentum_scale_pct: number;
  maturity_floor: number;
  maturity_cap_days: number;
  unknown_age_days: number;
  chain_log_weight: number;
  airdrop_share: number;
}

export const DEFAULT_PARAMS: ModelParams = {
  winsor_low: 0.03,
  winsor_high: 1.8,
  bayes_prior_k: 5,
  scale_anchor_usd: 50_000_000,
  scale_exponent: -0.08,
  scale_min: 0.78,
  scale_max: 1.22,
  momentum_weight: 0.28,
  momentum_scale_pct: 35,
  maturity_floor: 0.65,
  maturity_cap_days: 730,
  unknown_age_days: 365,
  chain_log_weight: 0.04,
  airdrop_share: 0.07,
};

export interface CategoryBenchmark {
  category: string;
  peer_count: number;
  raw_p25: number | null;
  raw_median: number | null;
  raw_p75: number | null;
  p25: number;
  p50: number;
  p75: number;
  top_peers: { slug: string; name: string; tvl_usd: number; mcap_usd: number; ratio: number }[];
}

export interface FarmStepDetail {
  title: string;
  action: string;
  cost: string;
  time: string;
  risk: string;
}

export interface ValuationBreakdown {
  global_median: number;
  category_peer_count: number;
  category_raw_median: number | null;
  category_mult: number;
  p25_mult: number;
  p75_mult: number;
  scale_mult: number;
  momentum_mult: number;
  maturity_mult: number;
  chain_mult: number;
  effective_mult: number;
  bear_value_usd: number;
  bull_value_usd: number;
  airdrop_pool_usd: number;
  est_airdrop_per_1k: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: null;
  listed_at: string | null;
  gecko_id: null;
  symbol: null;
  in_watchlist: boolean;
  tier: 'Watchlist' | 'Early Radar';
  age_days: number | null;
  implied_value_usd: number;
  valuation: ValuationBreakdown;
  farm_steps: string[];
  farm_plan: FarmStepDetail[];
  farm_summary: {
    primary_chain: string;
    recommended_capital_usd: number;
    est_gas_total_usd: number;
    hold_days: number;
    weekly_minutes: number;
  };
}

export interface LivePeerRow {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  change_7d: number | null;
  symbol: string | null;
  listed_at: string | null;
}

export interface RadarDataset {
  as_of: string;
  source: string;
  floor_usd: number;
  model_name: string;
  params: ModelParams;
  global_benchmarks: {
    peer_count: number;
    p25: number;
    p50: number;
    p75: number;
  };
  category_benchmarks: Record<string, CategoryBenchmark>;
  summary: {
    total_snapshot: number;
    watchlist_count: number;
    ranked_count: number;
    early_count: number;
    live_peer_count: number;
    total_implied_usd: number;
    total_pretoken_tvl_usd: number;
    avg_effective_mult: number;
  };
  rows: BoardRow[];
  live_peers: LivePeerRow[];
}

const DAY_MS = 86_400_000;
const VERSIONED_RE = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const DERIV_WORD_RE = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX_RE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;
const EXCLUDED_CATEGORIES = new Set([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const round4 = (x: number): number => Math.round(x * 1e4) / 1e4;

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0.25;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isCleanEarlyCandidate(p: SnapshotProtocol, floorUsd: number): boolean {
  if (!isPreToken(p)) return false;
  if (p.tvl_usd >= floorUsd) return false;
  if (EXCLUDED_CATEGORIES.has(p.category ?? '')) return false;
  if (VERSIONED_RE.test(p.name) || DERIV_WORD_RE.test(p.name) || EXCHANGE_PREFIX_RE.test(p.name)) return false;
  return true;
}

/** Fit global and Empirical-Bayes category MCAP/TVL benchmarks from live-token peers in the snapshot. */
export function fitPeerBenchmarks(
  snapshot: Snapshot,
  params: ModelParams,
): {
  global: { peer_count: number; p25: number; p50: number; p75: number };
  byCategory: Record<string, CategoryBenchmark>;
  livePeers: LivePeerRow[];
} {
  const livePeers: LivePeerRow[] = [];
  const rawByCat = new Map<string, { ratio: number; peer: LivePeerRow }[]>();

  for (const p of snapshot.protocols) {
    if (p.category === 'CEX') continue;
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    if (p.gecko_id === null && p.symbol === null) continue;
    const cat = p.category ?? 'Uncategorized';
    const rawRatio = p.mcap_usd / p.tvl_usd;
    const winsRatio = clamp(rawRatio, params.winsor_low, params.winsor_high);
    const peer: LivePeerRow = {
      slug: p.slug,
      name: p.name,
      category: cat,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      ratio: round4(rawRatio),
      change_7d: p.change_7d,
      symbol: p.symbol,
      listed_at: p.listed_at,
    };
    livePeers.push(peer);
    let bucket = rawByCat.get(cat);
    if (!bucket) {
      bucket = [];
      rawByCat.set(cat, bucket);
    }
    bucket.push({ ratio: winsRatio, peer });
  }

  livePeers.sort((a, b) => b.mcap_usd - a.mcap_usd || (a.slug < b.slug ? -1 : 1));
  const allRatios = livePeers
    .map((p) => clamp(p.mcap_usd / p.tvl_usd, params.winsor_low, params.winsor_high))
    .sort((a, b) => a - b);

  const gP25 = quantile(allRatios, 0.25);
  const gP50 = quantile(allRatios, 0.5);
  const gP75 = quantile(allRatios, 0.75);
  const k = params.bayes_prior_k;

  const byCategory: Record<string, CategoryBenchmark> = {};
  for (const [cat, items] of rawByCat.entries()) {
    const sorted = items.map((x) => x.ratio).sort((a, b) => a - b);
    const n = sorted.length;
    const rawP25 = quantile(sorted, 0.25);
    const rawP50 = quantile(sorted, 0.5);
    const rawP75 = quantile(sorted, 0.75);
    const shrink = (obs: number, prior: number) => (n * obs + k * prior) / (n + k);
    const topPeers = [...items]
      .sort((a, b) => b.peer.tvl_usd - a.peer.tvl_usd)
      .slice(0, 4)
      .map((x) => ({
        slug: x.peer.slug,
        name: x.peer.name,
        tvl_usd: x.peer.tvl_usd,
        mcap_usd: x.peer.mcap_usd,
        ratio: x.peer.ratio,
      }));
    byCategory[cat] = {
      category: cat,
      peer_count: n,
      raw_p25: round4(rawP25),
      raw_median: round4(rawP50),
      raw_p75: round4(rawP75),
      p25: round4(shrink(rawP25, gP25)),
      p50: round4(shrink(rawP50, gP50)),
      p75: round4(shrink(rawP75, gP75)),
      top_peers: topPeers,
    };
  }

  return {
    global: { peer_count: livePeers.length, p25: round4(gP25), p50: round4(gP50), p75: round4(gP75) },
    byCategory,
    livePeers,
  };
}

/** Chain-aware gas & minimum capital calibration derived purely from chains[] and tvl_usd. */
function chainProfile(chains: string[], tvlUsd: number): {
  primary: string;
  secondary: string | null;
  txGasUsd: number;
  minCapitalUsd: number;
  bridgeNote: string;
} {
  const primary = chains[0] ?? 'its primary chain';
  const secondary = chains.length > 1 ? chains[1]! : null;
  const lc = primary.toLowerCase();

  let txGasUsd = 0.25;
  let baseCap = 250;
  let bridgeNote = `Bridge native gas and USDC onto ${primary} via its canonical or major aggregator bridge`;

  if (lc === 'ethereum') {
    txGasUsd = 12;
    baseCap = 1500;
    bridgeNote = 'Fund an Ethereum mainnet wallet with ETH for gas and USDC/ETH directly from an exchange or L2 bridge';
  } else if (lc === 'bitcoin') {
    txGasUsd = 5;
    baseCap = 1000;
    bridgeNote = 'Fund a self-custodial Bitcoin wallet with native BTC to cover channel open/close on-chain fees';
  } else if (lc === 'bittensor') {
    txGasUsd = 0.5;
    baseCap = 500;
    bridgeNote = 'Fund a Bittensor wallet with native TAO to stake or delegate across active subnets';
  } else if (lc === 'solana') {
    txGasUsd = 0.02;
    baseCap = 200;
    bridgeNote = 'Fund a Solana wallet with 0.15 SOL for rent/priority fees plus USDC or SOL';
  } else if (lc === 'tron' || lc === 'stellar' || lc === 'ton' || lc === 'sui' || lc === 'aptos') {
    txGasUsd = 0.1;
    baseCap = 200;
    bridgeNote = `Fund a native ${primary} wallet with a small gas reserve plus stablecoins`;
  } else if (lc === 'base' || lc === 'arbitrum' || lc === 'optimism' || lc === 'polygon' || lc === 'avalanche') {
    txGasUsd = 0.15;
    baseCap = 250;
    bridgeNote = `Bridge USDC and $5 of native gas token onto ${primary} during off-peak hours`;
  }

  // Scale capital up modestly on mega-TVL protocols to avoid dust-tier filtering
  const tvlCap = tvlUsd >= 1_000_000_000 ? 1000 : tvlUsd >= 250_000_000 ? 500 : tvlUsd >= 50_000_000 ? 300 : 150;
  const minCapitalUsd = Math.max(baseCap, tvlCap);
  return { primary, secondary, txGasUsd, minCapitalUsd, bridgeNote };
}

function fmtUsdShort(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${Math.round(n).toLocaleString('en-US')}`;
  return `$${n}`;
}

function fmtGas(g: number): string {
  return g < 1 ? `$${g.toFixed(2)}` : `$${Math.round(g)}`;
}

/** Build a concrete, quantified 5-step farm plan tailored to category, chains, TVL, momentum, and age. */
export function buildFarmPlan(
  p: SnapshotProtocol,
  age: number | null,
  estAirdropPer1k: number,
): {
  steps: FarmStepDetail[];
  strings: string[];
  summary: BoardRow['farm_summary'];
} {
  const cat = p.category ?? 'Uncategorized';
  const c = cat.toLowerCase();
  const cp = chainProfile(p.chains, p.tvl_usd);
  const cap = cp.minCapitalUsd;
  const gas = cp.txGasUsd;
  const holdDays = age === null ? 45 : age < 150 ? 60 : age < 365 ? 45 : 30;
  const weeklyMin = c.includes('derivative') || c.includes('dex') || c.includes('prediction') ? 15 : 8;

  // Step 1: Wallet & Chain Onboarding
  const step1: FarmStepDetail = {
    title: `Onboard capital on ${cp.primary}`,
    action: `${cp.bridgeNote} using a dedicated wallet holding $${cap.toLocaleString('en-US')} principal plus ${fmtGas(gas * 6)} gas buffer so protocol interactions stay cleanly isolated from cold storage.`,
    cost: `$${cap.toLocaleString('en-US')} working capital + ${fmtGas(gas * 2)} onboarding/bridge gas`,
    time: '10 minutes one-time setup',
    risk: 'Verify contract addresses on official docs before signing approvals',
  };

  // Step 2: Primary Category-Specific Position
  let s2Title = `Deploy core ${cat} position`;
  let s2Action = `Deposit $${cap.toLocaleString('en-US')} of USDC into ${p.name}'s highest-liquidity pool on ${cp.primary} and hold the receipt token in your wallet.`;
  let s2Cost = `$${cap.toLocaleString('en-US')} locked principal + ${fmtGas(gas * 2)} approve/deposit gas`;
  let s2Risk = 'Monitor smart-contract audits and keep exposure <= 10% of farm bankroll';

  if (c.includes('risk curator') || c.includes('capital allocator')) {
    s2Title = `Supply curated vault on ${cp.primary}`;
    s2Action = `Deposit $${cap.toLocaleString('en-US')} of USDC or WETH into a flagship ${p.name} curated vault on ${cp.primary} (check vault cap and underlying lending market) to accrue curator points alongside base APY.`;
    s2Risk = 'Review underlying collateral whitelist and withdrawal queue liquidity before depositing';
  } else if (c.includes('rwa')) {
    s2Title = `Mint or hold ${p.name} RWA yield token`;
    s2Action = `Mint or swap into $${cap.toLocaleString('en-US')} of ${p.name}'s yield-bearing RWA token on ${cp.primary} and keep it unstaked or inside an approved partner vault to qualify for TVL-weighted snapshots.`;
    s2Cost = `$${cap.toLocaleString('en-US')} principal + 0.05%-0.20% mint/swap spread + ${fmtGas(gas * 2)} gas`;
    s2Risk = 'Verify redemption T+1 settlement terms and issuer KYC/transfer restrictions';
  } else if (c.includes('cdp') || c.includes('stablecoin')) {
    s2Title = `Mint and hold stablecoin / CDP position`;
    s2Action = `Deposit $${cap.toLocaleString('en-US')} of blue-chip collateral on ${cp.primary} via ${p.name}, mint stablecoins at a conservative <= 45% LTV (or stake in the stability pool), and hold across snapshots.`;
    s2Risk = 'Maintain >= 220% collateralization ratio to avoid liquidation on 30% spot drawdowns';
  } else if (c.includes('lending') || c.includes('collateral')) {
    s2Title = `Supply collateral and small borrow loop`;
    s2Action = `Supply $${cap.toLocaleString('en-US')} of USDC/ETH into ${p.name} on ${cp.primary} and optionally borrow 25%-35% against it (re-deploying conservatively) so both supply-side and borrow-side activity register.`;
    s2Risk = 'Keep health factor above 2.0 and monitor borrow APR vs net incentive rate';
  } else if (c.includes('dex')) {
    s2Title = `Provide concentrated liquidity and organic swap volume`;
    s2Action = `Seed a wide-range LP position with $${cap.toLocaleString('en-US')} in ${p.name}'s deepest blue-chip pair on ${cp.primary}, plus execute 3-4 genuine spot swaps ($100-$300 each) across separate days.`;
    s2Cost = `$${cap.toLocaleString('en-US')} LP capital + ~0.10%-0.30% swap fees + ${fmtGas(gas * 3)} gas`;
    s2Risk = 'Use correlated or wide-band pairs to cap impermanent loss under 2%';
  } else if (c.includes('derivative') || c.includes('perpetual') || c.includes('basis')) {
    s2Title = `Deposit margin vault and run delta-neutral volume`;
    s2Action = `Deposit $${cap.toLocaleString('en-US')} of USDC into ${p.name} on ${cp.primary}; allocate 60% to the LP/basis vault and use 40% for low-leverage (1x-2x) maker limit orders hedged against spot to build fee volume.`;
    s2Cost = `$${cap.toLocaleString('en-US')} margin + ~0.04%-0.08% taker/maker fees + ${fmtGas(gas * 2)} gas`;
    s2Risk = 'Keep leverage <= 2x and watch funding-rate flips on basis positions';
  } else if (c.includes('yield')) {
    s2Title = `Stake in flagship ${p.name} yield vault`;
    s2Action = `Deposit $${cap.toLocaleString('en-US')} into ${p.name}'s primary auto-compounding or points-multiplier vault on ${cp.primary}, avoiding illiquid exotic LP vaults with thin exit depth.`;
    s2Risk = 'Check strategy performance fee and withdrawal cooldown before committing capital';
  } else if (c.includes('payment')) {
    s2Title = `Open active payment channel / liquidity route`;
    s2Action = `Commit $${cap.toLocaleString('en-US')} into an active ${p.name} routing or payment channel on ${cp.primary} and route periodic real peer-to-peer transfers to maintain verifiable uptime.`;
    s2Risk = 'Keep channel backup state synced to prevent force-close fee loss';
  } else if (c.includes('chain') || c.includes('restaking') || c.includes('staking')) {
    s2Title = `Delegate stake or lock security collateral`;
    s2Action = `Stake or restake $${cap.toLocaleString('en-US')} via ${p.name} on ${cp.primary} across 2 active operators/curators so delegation weight compounds across epoch snapshots.`;
    s2Risk = 'Verify unbonding window (typically 7-21 days) and operator slashing history';
  }

  const step2: FarmStepDetail = {
    title: s2Title,
    action: s2Action,
    cost: s2Cost,
    time: '15 minutes initial deployment',
    risk: s2Risk,
  };

  // Step 3: Multi-chain OR Weekly Activity Cadence (aware of secondary chain's own gas profile)
  const secGas = cp.secondary
    ? cp.secondary.toLowerCase() === 'ethereum'
      ? 12
      : cp.secondary.toLowerCase() === 'bitcoin'
        ? 5
        : 0.25
    : gas;
  const secHighFee = cp.secondary !== null && secGas >= 5 && cap < 1500;
  const step3: FarmStepDetail =
    cp.secondary && !secHighFee
      ? {
          title: `Activate secondary chain (${cp.secondary}) & weekly cadence`,
          action: `Allocate 25% ($${Math.round(cap * 0.25).toLocaleString('en-US')}) onto ${p.name}'s ${cp.secondary} deployment (gas ~${fmtGas(secGas)}/tx) and perform one organic action (compound, top-up, or rebalance) every 7 days across 4 distinct weeks.`,
          cost: `${fmtGas(gas * 2 + secGas * 2)} recurring gas over 4 weeks`,
          time: `${weeklyMin} minutes per week`,
          risk: 'Avoid identical-amount same-minute transactions across wallets (Sybil hygiene)',
        }
      : {
          title: `Maintain weekly organic cadence on ${cp.primary}`,
          action: `Keep activity concentrated on lower-fee ${cp.primary} (avoiding unnecessary ${cp.secondary ? `${cp.secondary} L1 gas overhead` : 'fragmented gas spend'}) and execute one genuine action — compounding, adjusting collateral, or swapping — every 7 days for 4+ weeks.`,
          cost: `${fmtGas(gas * 4)} total recurring gas over 4 weeks`,
          time: `${weeklyMin} minutes per week`,
          risk: 'Avoid wash-trading loops or zero-duration deposit/withdraw cycles',
        };

  // Step 4: Momentum & TVL-Aware Hold Window + Dilution Guard
  const ch7 = p.change_7d;
  const tvlStr = fmtUsdShort(p.tvl_usd);
  let s4Action: string;
  let s4Risk: string;
  if (ch7 !== null && ch7 <= -8) {
    s4Action = `Because 7d TVL moved ${ch7.toFixed(1)}% (currently ${tvlStr}), stage entry in two 50% tranches 14 days apart and hold for ${holdDays} days while confirming no exploit, pause, or depeg drove the outflow.`;
    s4Risk = `Elevated outflow alert (${ch7.toFixed(1)}% 7d): exit immediately if protocol TVL drops another 25%`;
  } else if (ch7 !== null && ch7 >= 10) {
    s4Action = `With 7d TVL surging +${ch7.toFixed(1)}% (currently ${tvlStr}), lock in your ${holdDays}-day snapshot tenure early before rapid inflows dilute points per $1,000 (model est. ${fmtUsdShort(Math.round(estAirdropPer1k))} per $1k TVL at 7% pool).`;
    s4Risk = 'Fast TVL growth compresses per-dollar points; review yield dilution bi-weekly';
  } else {
    s4Action = `Hold the active position continuously for at least ${holdDays} days (current pool ${tvlStr}, model est. ${fmtUsdShort(Math.round(estAirdropPer1k))} per $1k TVL at 7% pool) so multi-epoch time-weighted multipliers accrue.`;
    s4Risk = 'Withdrawing before epoch close frequently forfeits accrued unvested points';
  }

  const step4: FarmStepDetail = {
    title: `Hold ${holdDays}-day snapshot window & track TVL`,
    action: s4Action,
    cost: `$0 extra fee ($${cap.toLocaleString('en-US')} capital opportunity cost over ${holdDays}d)`,
    time: `${holdDays} days continuous hold (5 min/week check)`,
    risk: s4Risk,
  };

  // Step 5: Claim Verification & Clean Unwind
  const step5: FarmStepDetail = {
    title: 'Verify TGE eligibility, claim safely & revoke',
    action: `Log every tx hash and snapshot date; upon token generation event, verify eligibility only through ${p.name}'s official domain, claim once gas is low, then unwind principal and revoke unused ERC-20 allowances.`,
    cost: `${fmtGas(gas * 2)} claim + unwind/revoke gas (never pay third-party claim fees)`,
    time: '15 minutes at TGE / exit',
    risk: 'Ignore unsolicited airdrop DMs or lookalike claim sites; revoke infinite approvals post-exit',
  };

  const steps = [step1, step2, step3, step4, step5];
  const strings = steps.map((st) => {
    let line = `${st.title}: ${st.action} Cost: ${st.cost}. Time: ${st.time}.`;
    if (line.length > 600) line = `${line.slice(0, 596)}...`;
    return line;
  });

  return {
    steps,
    strings,
    summary: {
      primary_chain: cp.primary,
      recommended_capital_usd: cap,
      est_gas_total_usd: Math.round(gas * 10 * 100) / 100,
      hold_days: holdDays,
      weekly_minutes: weeklyMin,
    },
  };
}

/** Compute empirical implied value and full factor decomposition for one pre-token protocol. */
export function valueProtocol(
  p: SnapshotProtocol,
  asOf: string,
  globalBench: { peer_count: number; p25: number; p50: number; p75: number },
  catBench: CategoryBenchmark | undefined,
  params: ModelParams,
): { implied: number; age: number | null; breakdown: ValuationBreakdown } {
  const age = ageDays(asOf, p.listed_at);
  const catMult = catBench ? catBench.p50 : globalBench.p50;
  const p25Mult = catBench ? catBench.p25 : globalBench.p25;
  const p75Mult = catBench ? catBench.p75 : globalBench.p75;

  const scaleMult = clamp(
    Math.pow(Math.max(1, p.tvl_usd) / params.scale_anchor_usd, params.scale_exponent),
    params.scale_min,
    params.scale_max,
  );
  const momentumMult =
    p.change_7d === null
      ? 1
      : 1 + params.momentum_weight * Math.tanh(p.change_7d / params.momentum_scale_pct);
  const effAge = age ?? params.unknown_age_days;
  const maturityMult =
    params.maturity_floor +
    (1 - params.maturity_floor) * (Math.min(effAge, params.maturity_cap_days) / params.maturity_cap_days);
  const chainMult = 1 + params.chain_log_weight * Math.log2(Math.max(1, p.chains.length));

  const adjFactor = scaleMult * momentumMult * maturityMult * chainMult;
  const effectiveMult = catMult * adjFactor;
  const implied = Math.max(1, Math.round(p.tvl_usd * effectiveMult));
  const bear = Math.max(1, Math.round(p.tvl_usd * p25Mult * adjFactor));
  const bull = Math.max(implied, Math.round(p.tvl_usd * p75Mult * adjFactor));
  const airdropPool = Math.max(1, Math.round(implied * params.airdrop_share));
  const estPer1k = Math.round((airdropPool / Math.max(1, p.tvl_usd / 1000)) * 100) / 100;

  return {
    implied,
    age,
    breakdown: {
      global_median: globalBench.p50,
      category_peer_count: catBench?.peer_count ?? 0,
      category_raw_median: catBench?.raw_median ?? null,
      category_mult: round4(catMult),
      p25_mult: round4(p25Mult),
      p75_mult: round4(p75Mult),
      scale_mult: round4(scaleMult),
      momentum_mult: round4(momentumMult),
      maturity_mult: round4(maturityMult),
      chain_mult: round4(chainMult),
      effective_mult: round4(effectiveMult),
      bear_value_usd: bear,
      bull_value_usd: bull,
      airdrop_pool_usd: airdropPool,
      est_airdrop_per_1k: estPer1k,
    },
  };
}

/** Build the complete ranked board and dashboard dataset from snapshot.json. */
export function buildRadar(snapshot: Snapshot, params: ModelParams = DEFAULT_PARAMS): RadarDataset {
  const { global: globalBench, byCategory, livePeers } = fitPeerBenchmarks(snapshot, params);
  const wlSet = new Set(snapshot.watchlist);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));

  const selected = new Map<string, SnapshotProtocol>();
  // 1. Guarantee 100% coverage of the 40 watchlist protocols (the floor)
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p) selected.set(slug, p);
  }
  // 2. Include all clean below-floor pre-token protocols (the Early Radar)
  for (const p of snapshot.protocols) {
    if (!selected.has(p.slug) && isCleanEarlyCandidate(p, snapshot.floor_usd)) {
      selected.set(p.slug, p);
    }
  }

  const scored = [...selected.values()].map((p) => {
    const cat = p.category ?? 'Uncategorized';
    const { implied, age, breakdown } = valueProtocol(p, snapshot.as_of, globalBench, byCategory[cat], params);
    const farm = buildFarmPlan(p, age, breakdown.est_airdrop_per_1k);
    return { p, cat, implied, age, breakdown, farm };
  });

  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

  const rows: BoardRow[] = scored.map((s, idx) => ({
    rank: idx + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.cat,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: null,
    listed_at: s.p.listed_at,
    gecko_id: null,
    symbol: null,
    in_watchlist: wlSet.has(s.p.slug),
    tier: wlSet.has(s.p.slug) ? 'Watchlist' : 'Early Radar',
    age_days: s.age,
    implied_value_usd: s.implied,
    valuation: s.breakdown,
    farm_steps: s.farm.strings,
    farm_plan: s.farm.steps,
    farm_summary: s.farm.summary,
  }));

  const totalImplied = rows.reduce((acc, r) => acc + r.implied_value_usd, 0);
  const totalTvl = rows.reduce((acc, r) => acc + r.tvl_usd, 0);
  const earlyCount = rows.filter((r) => !r.in_watchlist).length;

  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_name: 'Peer-Calibrated Empirical Bayes v1',
    params,
    global_benchmarks: globalBench,
    category_benchmarks: byCategory,
    summary: {
      total_snapshot: snapshot.protocols.length,
      watchlist_count: snapshot.watchlist.length,
      ranked_count: rows.length,
      early_count: earlyCount,
      live_peer_count: livePeers.length,
      total_implied_usd: totalImplied,
      total_pretoken_tvl_usd: totalTvl,
      avg_effective_mult: round4(totalTvl > 0 ? totalImplied / totalTvl : 0),
    },
    rows,
    live_peers: livePeers,
  };
}

export function parseSnapshot(rawText: string): Snapshot {
  const data = JSON.parse(rawText) as Snapshot;
  if (!data || !Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error('Invalid snapshot.json structure');
  }
  return data;
}

export function validateBoard(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `row count ${rows.length} outside [100, 4000]`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (!known.has(r.slug)) return `unknown slug ${r.slug}`;
    if (seen.has(r.slug)) return `duplicate slug ${r.slug}`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `rank mismatch at ${i}: got ${r.rank}`;
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) return `not sorted descending at ${r.slug}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `bad implied_value at ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `bad farm_steps count at ${r.slug}`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `farm step length ${t.length} at ${r.slug}`;
    }
  }
  for (const w of snapshot.watchlist) {
    if (!seen.has(w)) return `missing watchlist slug ${w}`;
  }
  if (rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd) return 'all implied values identical';
  return null;
}

import { APP_TIERS, type AppTier } from '../../engine/nodes/AppServerNode';
import { SQL_TIERS, type SqlTier } from '../../engine/nodes/SqlDbNode';
import type { NodeType } from '../schema/LevelSpec';
import { PRICES } from './Prices';

/** Tier ladders, smallest first, with what each rung buys and costs. The Inspector's tier selector reads these. */

export interface TierOption {
  tier: string;
  monthlyCost: number;
  /** What it buys, for the selector: "800 RPS". */
  capacity: string;
}

const APP: TierOption[] = (Object.keys(APP_TIERS) as AppTier[]).map((tier) => ({
  tier,
  monthlyCost: PRICES.appServer[tier],
  capacity: `${(APP_TIERS[tier] * 50).toLocaleString('en-US')} RPS`,
}));

const SQL: TierOption[] = (Object.keys(SQL_TIERS) as SqlTier[]).map((tier) => ({
  tier,
  monthlyCost: PRICES.sqlDb[tier],
  capacity: `${SQL_TIERS[tier].readRps.toLocaleString('en-US')} reads / ${SQL_TIERS[tier].writeRps.toLocaleString('en-US')} writes`,
}));

/** The tier ladder of a node type, or an empty list for types that come in one size. */
export const tiersOf = (type: NodeType | string): readonly TierOption[] => (type === 'app-server' ? APP : type === 'sql-db' ? SQL : []);

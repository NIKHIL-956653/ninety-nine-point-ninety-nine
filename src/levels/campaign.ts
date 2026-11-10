import type { LevelSpec } from './schema/LevelSpec';
import { theCashier } from './worlds/w0-foundations/L0_1_TheCashier';
import { biggerMachine } from './worlds/w0-foundations/L0_2_BiggerMachine';
import { moreCounters } from './worlds/w0-foundations/L0_3_MoreCounters';
import { theMiddleman } from './worlds/w0-foundations/L0_4_TheMiddleman';
import { oneLedgerLevel } from './worlds/w0-foundations/L0_5_OneLedger';
import { twoKindsOfHeavy } from './worlds/w0-foundations/L0_6_TwoKindsOfHeavy';
import { theSlaContract } from './worlds/w0-foundations/L0_7_TheSlaContract';
import { phonebook } from './worlds/w1-front-door/L1_1_Phonebook';
import { zones } from './worlds/w1-front-door/L1_2_Zones';
import { endpoints } from './worlds/w1-front-door/L1_3_Endpoints';
import { putVsPatch } from './worlds/w1-front-door/L1_4_PutVsPatch';
import { paginated } from './worlds/w1-front-door/L1_5_Paginated';
import { keysInTheUrl } from './worlds/w1-front-door/L1_6_KeysInTheUrl';
import { statusCodes } from './worlds/w1-front-door/L1_7_StatusCodes';

/** World numbers and their names, for the map. */
export const WORLDS: Record<number, string> = { 0: 'AlienBank — Foundations', 1: 'The Front Door — DNS and REST' };

/** Every level, in play order. A level is unlocked when the one before it is passed. */
export const CAMPAIGN: readonly LevelSpec[] = [
  theCashier, biggerMachine, moreCounters, theMiddleman, oneLedgerLevel, twoKindsOfHeavy, theSlaContract,
  phonebook, zones, endpoints, putVsPatch, paginated, keysInTheUrl, statusCodes,
];

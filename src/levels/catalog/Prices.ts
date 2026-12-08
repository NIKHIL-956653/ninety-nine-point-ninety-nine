/** The price list (blueprint, "Shared node catalog and price list"), in $ per month. Tune the economy here and nowhere else. */
export const PRICES = {
  appServer: { S: 40, M: 80, L: 160, XL: 320, '2XL': 640 },
  sqlDb: { S: 100, M: 200, L: 400, XL: 800 },
  documentDb: 150,
  keyValue: 60,
  columnar: 300,
  graphDb: 200,
  loadBalancer: 25,
  staticRouter: 0,
  gpuWorker: 400,
  authGate: 20,
} as const;

/** Pre-placed infrastructure the player is not asked to pay for (World 0's ledgers). */
export const FREE = 0;

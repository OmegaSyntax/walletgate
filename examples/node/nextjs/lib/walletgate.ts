import { Gateway } from "walletgate";

const globalForWalletgate = globalThis as unknown as { walletgate?: Gateway };

export const gateway =
  globalForWalletgate.walletgate ??
  Gateway.fromEnv(process.env, {
    onPaid: async (order) => {
      console.log("deliver", order.ref, "for order", order.id);
    },
  });

globalForWalletgate.walletgate = gateway;

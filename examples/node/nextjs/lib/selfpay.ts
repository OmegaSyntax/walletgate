import { Gateway } from "selfpay";

const globalForSelfpay = globalThis as unknown as { selfpay?: Gateway };

export const gateway =
  globalForSelfpay.selfpay ??
  Gateway.fromEnv(process.env, {
    onPaid: async (order) => {
      console.log("deliver", order.ref, "for order", order.id);
    },
  });

globalForSelfpay.selfpay = gateway;

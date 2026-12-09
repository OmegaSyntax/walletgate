import { NextResponse } from "next/server";
import { SelfpayError } from "selfpay";
import { gateway } from "../../../lib/selfpay";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  try {
    const order = await gateway.createOrder({ usd: 4, coin: String(body.coin ?? ""), ref: "ebook-42" });
    return NextResponse.json(order);
  } catch (e) {
    if (e instanceof SelfpayError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}

export async function GET() {
  return NextResponse.json(gateway.listChains());
}

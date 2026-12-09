import { NextResponse } from "next/server";
import { gateway } from "../../../../lib/walletgate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const order = await gateway.checkOrder(id);
  return order ? NextResponse.json(order) : NextResponse.json({ error: "not found" }, { status: 404 });
}

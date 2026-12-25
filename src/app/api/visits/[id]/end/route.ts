import { NextResponse } from "next/server";
import { z } from "zod";
import { getRequestAuth } from "@/lib/supabase/request";
import { endLiveVisit } from "@/lib/video/end-visit";

// Staff-only: kick everyone out of the room, then record who ended it.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { supabase, user } = await getRequestAuth(req);
  if (!user) return NextResponse.json({ error: "Please sign in" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("role").eq("id", user.id).single();
  if (!me || !["staff", "admin"].includes(me.role)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });

  const { data: visit } = await supabase.from("visits").select("id, status, daily_room").eq("id", id.data).maybeSingle();
  if (!visit) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (visit.status !== "live") return NextResponse.json({ error: "This visit is not live." }, { status: 409 });

  const result = await endLiveVisit(supabase, visit);
  if (result === "call_failed") return NextResponse.json({ error: "Could not end the call. Try again." }, { status: 502 });
  if (result === "record_failed") return NextResponse.json({ error: "Could not record the end of the visit." }, { status: 500 });
  if (result === "cleanup_failed") {
    return NextResponse.json({ error: "The visit was ended, but we could not confirm everyone was disconnected." }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}

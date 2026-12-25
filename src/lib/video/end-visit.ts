import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getVideoProvider } from "./daily";

export type EndResult = "ended" | "call_failed" | "record_failed" | "cleanup_failed";

// Ends a live visit for everyone. `supabase` must be the signed-in staff member's client: end_visit checks their role
// and facility and records who ended it.
export async function endLiveVisit(supabase: SupabaseClient, visit: { id: string; daily_room: string | null }): Promise<EndResult> {
  const provider = getVideoProvider();
  const room = visit.daily_room;

  // Disconnect people first. If this fails the visit stays live, so staff can still see it and try again.
  if (provider && room) {
    try {
      await provider.deleteRoom(room);
    } catch (e) {
      console.error("could not delete room", e);
      return "call_failed";
    }
  }
  const { error } = await supabase.rpc("end_visit", { p_visit: visit.id });
  if (error) return "record_failed";

  // Someone may have rejoined (and recreated the room) before the visit was marked ended. New joins are refused from
  // here on, so deleting the room once more leaves nobody in an unmonitored call.
  if (provider && room) {
    for (let attempt = 1; ; attempt++) {
      try {
        await provider.deleteRoom(room);
        break;
      } catch (e) {
        console.error("could not delete room after ending visit", e);
        if (attempt === 3) return "cleanup_failed";
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  }
  return "ended";
}

// Used when staff cut off a resident or a connection: joining is already blocked, this removes people already in a call.
export async function endLiveVisitsFor(supabase: SupabaseClient, by: { residentId: string } | { contactId: string }) {
  const query = supabase.from("visits").select("id, daily_room, contacts!inner(resident_id)").eq("status", "live");
  const { data, error } = await ("residentId" in by ? query.eq("contacts.resident_id", by.residentId) : query.eq("contact_id", by.contactId));
  if (error) return console.error("could not look up live visits", error);
  for (const visit of data) {
    const result = await endLiveVisit(supabase, visit);
    if (result !== "ended") console.error("could not end live visit", visit.id, result);
  }
}

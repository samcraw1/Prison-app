"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type JoinInfo = { url: string; token: string; endsAt: string };

// Staff watching a visit. This is Daily's ready-made screen; families and residents use CallRoom.
export function VideoRoom({ visitId, backHref }: { visitId: string; backHref: string }) {
  const router = useRouter();
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const [joined, setJoined] = useState(false);
  const [info, setInfo] = useState<JoinInfo>();
  const [remaining, setRemaining] = useState<number>();

  useEffect(() => {
    let frame: { destroy: () => Promise<void>; join: (o: { url: string; token: string }) => Promise<unknown>; on: (e: string, cb: () => void) => unknown } | undefined;
    let cancelled = false;

    (async () => {
      const res = await fetch(`/api/visits/${visitId}/join`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (cancelled) return;
      if (!res.ok) return setError(body.error ?? "Could not join the visit.");
      setInfo(body);

      const { default: Daily } = await import("@daily-co/daily-js");
      if (cancelled || !container.current) return;
      frame = Daily.createFrame(container.current, {
        showLeaveButton: true,
        showFullscreenButton: true,
        iframeStyle: { width: "100%", height: "100%", border: "0", borderRadius: "12px" },
      }) as unknown as typeof frame;
      frame!.on("left-meeting", () => router.replace(backHref));
      await frame!.join({ url: body.url, token: body.token });
      if (!cancelled) setJoined(true);
    })().catch(() => !cancelled && setError("Could not start the video call."));

    return () => {
      cancelled = true;
      frame?.destroy().catch(() => {});
    };
  }, [visitId, backHref, router]);

  useEffect(() => {
    if (!info) return;
    const tick = () => setRemaining(Math.max(0, Math.floor((new Date(info.endsAt).getTime() - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [info]);

  if (error) {
    return (
      <div className="space-y-4">
        <p role="alert" className="rounded-xl bg-red-50 px-4 py-3 text-red-800">{error}</p>
        <a href={backHref} className="inline-block rounded-xl border border-slate-300 bg-white px-5 py-3">Go back</a>
      </div>
    );
  }

  const mm = remaining === undefined ? "" : `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-sm text-slate-600">
        <span>{joined ? "Watching (staff view, silent)" : "Connecting…"}</span>
        {mm && <span>Time left: <strong>{mm}</strong></span>}
      </div>
      <div ref={container} className="h-[60vh] min-h-80 w-full overflow-hidden rounded-xl bg-slate-900" />
    </div>
  );
}

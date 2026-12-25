"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DailyCall, DailyParticipant } from "@daily-co/daily-js";
import { Button, ErrorText } from "@/components/ui";

// The call screen for families and residents. We draw it ourselves instead of using Daily's ready-made one (which staff
// still use to watch, see VideoRoom) because Daily's shows a people counter that includes hidden staff.

type JoinInfo = { url: string; token: string; endsAt: string };
type Phase = "joining" | "waiting" | "connected" | "ended";
type Kind = "audio" | "video";
type Ended = { text: string; retry?: boolean };

// What Daily reports, checked on real calls: "no-room" when the room is deleted (only staff actions do that during a
// visit), and "ejected" when the token runs out at the end of the slot.
const STAFF_ENDED: Ended = { text: "This visit was ended by facility staff." };
const TIME_UP: Ended = { text: "Time is up. This visit has ended." };
const ENDED: Record<string, Ended> = {
  "no-room": STAFF_ENDED,
  ejected: TIME_UP,
  "exp-token": TIME_UP,
  "exp-room": TIME_UP,
};

const track = (p: DailyParticipant | undefined, kind: Kind) => {
  const t = p?.tracks[kind];
  return t?.state === "playable" ? t.persistentTrack : undefined;
};

function blockedMessage(p: DailyParticipant | undefined, kind: Kind) {
  const why = p?.tracks[kind].blocked;
  const name = kind === "video" ? "camera" : "microphone";
  if (!why) return;
  if (why.byDeviceMissing) return `We can't find a ${name}.`;
  if (why.byDeviceInUse) return `Your ${name} is being used by another app. Close it, then reload this page.`;
  if (why.byPermissions) return `Your ${name} is blocked. Allow it in your browser's settings, then reload this page.`;
}

// Daily allows one call at a time per page, so a new one waits until the previous one is fully closed.
let closing: Promise<unknown> = Promise.resolve();

export function CallRoom({ visitId, backHref, large = false }: { visitId: string; backHref: string; large?: boolean }) {
  const router = useRouter();
  const call = useRef<DailyCall | null>(null);
  // Read by the async join below: buttons pressed while connecting must still count once the call starts.
  const left = useRef(false);
  const want = useRef({ audio: true, video: true });
  const [phase, setPhase] = useState<Phase>("joining");
  const [ended, setEnded] = useState<Ended>();
  const [endsAt, setEndsAt] = useState<string>();
  const [on, setOn] = useState({ audio: true, video: true });
  const [people, setPeople] = useState<{ local?: DailyParticipant; remote?: DailyParticipant }>({});
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [chosen, setChosen] = useState<Partial<Record<Kind, string>>>({});

  useEffect(() => {
    let cancelled = false;
    let co: DailyCall | undefined;
    left.current = false;

    const finish = (end: Ended) => {
      if (cancelled || left.current) return;
      setEnded((first) => first ?? end); // Daily sends the reason first, then a plain "left" event.
      setPhase("ended");
    };
    const refresh = () => {
      if (cancelled || !co) return;
      const { local, ...rest } = co.participants();
      // Hidden staff never appear in this list. Skip our own other devices, and prefer the newest connection in case
      // the other person dropped out and came back.
      const others = Object.values(rest)
        .filter((p) => p.user_id !== local?.user_id)
        .sort((a, b) => Number(b.joined_at ?? 0) - Number(a.joined_at ?? 0));
      setPeople({ local: local && { ...local }, remote: others[0] && { ...others[0] } });
      if (local?.joined_at) setPhase((p) => (p === "ended" ? p : others.length ? "connected" : "waiting"));
    };
    const listDevices = async () => {
      const list = await co?.enumerateDevices();
      if (cancelled || !list || !co) return;
      setDevices(list.devices as MediaDeviceInfo[]);
      const { mic, camera } = await co.getInputDevices();
      if (!cancelled) {
        setChosen({
          audio: "deviceId" in mic ? mic.deviceId : undefined,
          video: "deviceId" in camera ? camera.deviceId : undefined,
        });
      }
    };

    (async () => {
      const res = await fetch(`/api/visits/${visitId}/join`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (cancelled || left.current) return;
      if (!res.ok) return finish({ text: body.error ?? "Could not join the visit.", retry: res.status >= 500 });
      const info: JoinInfo = body;
      setEndsAt(info.endsAt);

      const { default: Daily } = await import("@daily-co/daily-js");
      await closing;
      if (cancelled || left.current) return;
      co = Daily.createCallObject();
      call.current = co;
      co.on("participant-joined", refresh)
        .on("participant-updated", refresh)
        .on("participant-left", refresh)
        .on("available-devices-updated", listDevices)
        .on("left-meeting", () => finish({ text: "This visit has ended." }))
        .on("error", (e) => finish(ENDED[e.error?.type ?? ""] ?? { text: "The call was disconnected.", retry: true }));

      const start = { ...want.current };
      await co.join({ url: info.url, token: info.token, startAudioOff: !start.audio, startVideoOff: !start.video });
      if (cancelled) return;
      // Daily allows join() after leave(), so make sure someone who left meanwhile really is out.
      if (left.current) return void (await co.leave());
      // Daily drops these calls until it has loaded, so apply anything pressed since join() started.
      if (want.current.audio !== start.audio) co.setLocalAudio(want.current.audio);
      if (want.current.video !== start.video) co.setLocalVideo(want.current.video);
      refresh();
      await listDevices();
    })().catch((e) => {
      console.error("call failed", e);
      finish({ text: "Could not start the video call.", retry: true });
    });

    return () => {
      cancelled = true;
      call.current = null;
      if (co) {
        const old = co;
        closing = old.leave().catch(() => {}).then(() => old.destroy()).catch(() => {});
      }
    };
  }, [visitId]);

  const toggle = (kind: Kind) => {
    const next = !want.current[kind];
    want.current[kind] = next;
    setOn({ ...want.current });
    if (kind === "audio") call.current?.setLocalAudio(next);
    else call.current?.setLocalVideo(next);
  };
  const choose = (kind: Kind, id: string) => {
    setChosen((c) => ({ ...c, [kind]: id }));
    call.current?.setInputDevicesAsync(kind === "audio" ? { audioDeviceId: id } : { videoDeviceId: id }).catch(() => {});
  };
  const leave = () => {
    left.current = true;
    call.current?.leave().catch(() => {}); // Turns the camera and mic off now, not when the next page has loaded.
    router.replace(backHref);
  };

  const text = large ? "text-2xl" : "";
  if (phase === "ended" && ended) {
    return (
      <div className="space-y-4">
        <p role="alert" className={`rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-900 ${text}`}>{ended.text}</p>
        <div className="flex flex-wrap gap-3">
          {ended.retry && <Button className={text} onClick={() => window.location.reload()}>Try again</Button>}
          <Button variant="secondary" className={text} onClick={leave}>Back to visits</Button>
        </div>
      </div>
    );
  }

  const { local, remote } = people;
  const selfVideo = on.video ? track(local, "video") : undefined;
  const remoteVideo = track(remote, "video");
  const problems = [blockedMessage(local, "video"), blockedMessage(local, "audio")].filter(Boolean);
  return (
    <div className="space-y-3">
      <div className={`flex items-center justify-between text-slate-600 ${large ? "text-2xl" : "text-sm"}`}>
        <span role="status">{{ joining: "Connecting…", waiting: "Waiting", connected: "Connected", ended: "" }[phase]}</span>
        {endsAt && <TimeLeft endsAt={endsAt} />}
      </div>

      <div className="relative h-[60vh] min-h-80 w-full overflow-hidden rounded-xl bg-slate-900 text-white">
        {remoteVideo ? (
          <Video track={remoteVideo} label={`Video of ${remote!.user_name}`} className="h-full w-full object-contain" />
        ) : (
          <p className={`flex h-full items-center justify-center px-6 text-center ${large ? "text-2xl" : "text-lg"}`}>
            {phase === "joining" ? "Connecting…" : remote ? `${remote.user_name}'s camera is off` : "Waiting for the other person to join…"}
          </p>
        )}
        <Sound track={track(remote, "audio")} />
        {remote && (
          <p className={`absolute bottom-3 left-3 max-w-[60%] truncate rounded-md bg-slate-900/80 px-2.5 py-1 ${large ? "text-xl" : "text-sm"}`}>
            {remote.user_name}{!track(remote, "audio") && " (muted)"}
          </p>
        )}
        {selfVideo && (
          <Video track={selfVideo} label="Video of you" className="absolute right-3 top-3 w-1/4 min-w-24 max-w-44 -scale-x-100 rounded-lg border border-white/40" />
        )}
      </div>

      {problems.map((p) => <ErrorText key={p}>{p}</ErrorText>)}

      <div className="flex flex-wrap justify-center gap-3">
        <Button variant="secondary" className={text} onClick={() => toggle("audio")}>{on.audio ? "Mute" : "Unmute"}</Button>
        <Button variant="secondary" className={text} onClick={() => toggle("video")}>{on.video ? "Turn camera off" : "Turn camera on"}</Button>
        <Button variant="danger" className={text} onClick={leave}>Leave visit</Button>
      </div>

      {phase !== "joining" && (
        <details className={large ? "text-lg" : "text-sm"}>
          <summary className="cursor-pointer text-slate-600">Choose camera or microphone</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {(["video", "audio"] as const).map((kind) => (
              <label key={kind} className="block text-slate-700">
                {kind === "video" ? "Camera" : "Microphone"}
                {/* Off while the device is off, because switching devices could turn it back on. */}
                <select
                  value={chosen[kind] ?? ""}
                  disabled={!on[kind]}
                  onChange={(e) => choose(kind, e.target.value)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900 disabled:opacity-50"
                >
                  {!chosen[kind] && <option value="">Not available</option>}
                  {devices.filter((d) => d.kind === `${kind}input`).map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || `Device ${i + 1}`}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </details>
      )}
      <p className={`text-slate-500 ${large ? "text-lg" : "text-xs"}`}>This visit may be monitored by facility staff.</p>
    </div>
  );
}

// Only shows the time. Daily removes people when the slot ends, so a wrong clock on this device can't cut a visit short.
function TimeLeft({ endsAt }: { endsAt: string }) {
  const [seconds, setSeconds] = useState<number>();
  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.floor((new Date(endsAt).getTime() - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [endsAt]);
  if (seconds === undefined) return null;
  return (
    <span className={seconds <= 60 ? "text-red-700" : ""}>
      Time left: <strong>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</strong>
    </span>
  );
}

function Video({ track, label, className }: { track: MediaStreamTrack; label: string; className: string }) {
  const el = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    el.current!.srcObject = new MediaStream([track]);
  }, [track]);
  // Muted because sound plays separately below; browsers also only autoplay muted video reliably.
  return <video ref={el} aria-label={label} autoPlay playsInline muted className={className} />;
}

function Sound({ track }: { track?: MediaStreamTrack }) {
  const el = useRef<HTMLAudioElement>(null);
  const [blocked, setBlocked] = useState(false);
  const play = () => el.current?.play().then(() => setBlocked(false), (e: Error) => setBlocked(e.name === "NotAllowedError"));
  useEffect(() => {
    el.current!.srcObject = track ? new MediaStream([track]) : null;
    if (track) play();
  }, [track]);
  return (
    <>
      <audio ref={el} />
      {/* Some browsers block sound until the person presses something on the page. */}
      {blocked && <Button className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2" onClick={play}>Turn on sound</Button>}
    </>
  );
}

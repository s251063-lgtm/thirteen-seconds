import { useEffect, useRef, useState } from "react";
import type { Game, Hud as HudState } from "../game/Game";
import { cn } from "../utils/cn";

export const clock = (s: number) => {
  const t = Math.ceil(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** Two standing figures; each throw knocks one flat. */
function Bodies({ throws }: { throws: number }) {
  return (
    <div className="flex items-end gap-1" role="img" aria-label={`${throws} of 2 throws taken`}>
      {[0, 1].map((i) => {
        const down = i < throws;
        return (
          <svg
            key={i}
            viewBox="0 0 24 48"
            className={cn("h-12 w-6 origin-bottom transition-all duration-500", down ? "mr-9 rotate-90 text-danger" : "text-bone")}
            fill="currentColor"
          >
            <circle cx="12" cy="6" r="5" />
            <path d="M5 14h14l1 15h-3.4l-.6-7v25h-3.2V32h-1.6v15H8V22l-.6 7H4z" />
          </svg>
        );
      })}
    </div>
  );
}

function Message({ m }: { m: HudState["message"] }) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    setOn(true);
    const t = setTimeout(() => setOn(false), 3600);
    return () => clearTimeout(t);
  }, [m?.key]);
  if (!m) return null;
  return (
    <p
      aria-live="polite"
      className={cn(
        "text-center text-lg font-semibold text-balance transition-opacity duration-500 sm:text-xl",
        on ? "opacity-100" : "opacity-0",
        m.tone === "danger" ? "text-danger" : m.tone === "good" ? "text-go" : "text-bone",
      )}
    >
      {m.text}
    </p>
  );
}

function GatePrompt({ h }: { h: HudState }) {
  const g = h.gate;
  if (!g || h.held) return null;
  const id = String(g.id).padStart(2, "0");
  if (g.kind === "ready")
    return (
      <div className="flex items-center gap-3 text-bone">
        {!h.touch && <kbd className="grid h-10 w-10 place-items-center rounded-sm bg-go font-stencil text-xl text-ink">E</kbd>}
        <span className="text-xl font-bold">Seal gate {id}</span>
      </div>
    );
  return (
    <div className={cn("flex items-baseline gap-3", g.kind === "locked" ? "text-danger" : "text-hazard")}>
      <span className="font-stencil text-5xl leading-none tabular-nums">{g.seconds}</span>
      <span className="text-lg font-bold">{g.kind === "locked" ? `Gate ${id} locked until it reopens` : `Gate ${id} recharging`}</span>
    </div>
  );
}

function Touch({ game, h }: { game: Game; h: HudState }) {
  const base = useRef<HTMLDivElement>(null);
  const [nub, setNub] = useState({ x: 0, y: 0 });
  const move = (e: React.PointerEvent) => {
    const r = base.current!.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
    const l = Math.hypot(x, y);
    if (l > 1) (x /= l), (y /= l);
    setNub({ x, y });
    game.stick = { x, y: -y };
  };
  const stop = () => {
    setNub({ x: 0, y: 0 });
    game.stick = { x: 0, y: 0 };
  };
  useEffect(() => stop, []);
  const btn = "pointer-events-auto grid touch-none select-none place-items-center rounded-full border-2 font-bold active:scale-95";
  return (
    <>
      <div
        ref={base}
        className="pointer-events-auto absolute bottom-24 left-6 h-32 w-32 touch-none rounded-full border-2 border-bone/40 bg-ink/40"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          move(e);
        }}
        onPointerMove={(e) => e.buttons > 0 && move(e)}
        onPointerUp={stop}
        onPointerCancel={stop}
      >
        <div
          className="absolute left-1/2 top-1/2 h-14 w-14 rounded-full bg-bone/80"
          style={{ transform: `translate(calc(-50% + ${nub.x * 40}px), calc(-50% + ${nub.y * 40}px))` }}
        />
      </div>
      <div className="absolute bottom-24 right-5 flex items-end gap-3">
        <div className="flex flex-col gap-3">
          {h.taser > 0 && (
            <button className={cn(btn, "h-16 w-16", h.target ? "border-volt bg-volt text-ink" : "border-volt bg-ink/60 text-volt")} onPointerDown={() => game.fire()}>
              Fire
            </button>
          )}
          <button
            className={cn(btn, "h-16 w-16", h.gate?.kind === "ready" ? "border-go bg-go text-ink" : "border-bone/40 bg-ink/60 text-bone/60")}
            onPointerDown={() => game.interact()}
          >
            Seal
          </button>
        </div>
        <button className={cn(btn, "h-24 w-24 border-hazard bg-hazard text-lg text-ink")} onPointerDown={() => game.jump()}>
          Jump
        </button>
      </div>
      <button
        className="pointer-events-auto absolute right-4 top-4 h-11 rounded-sm bg-ink/70 px-4 font-bold text-bone"
        onClick={() => game.pause()}
      >
        Pause
      </button>
    </>
  );
}

export function Hud({ game, h }: { game: Game; h: HudState }) {
  const map = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    game.minimap = map.current;
    return () => {
      game.minimap = null;
    };
  }, [game]);
  const breach = h.breach > 0;
  const low = !breach && h.time <= 60;

  return (
    <div className="pointer-events-none absolute inset-0 select-none text-bone [text-shadow:0_1px_8px_rgb(0_0_0/.8)]">
      <div className={cn("absolute inset-x-0 top-5 flex flex-col items-center gap-2 px-24 transition-opacity sm:px-6", h.held && "opacity-0")}>
        <div className={cn("font-stencil text-6xl leading-none tabular-nums sm:text-7xl", breach ? "text-hazard" : low ? "text-danger" : "text-bone")}>
          {breach ? Math.ceil(h.breach) : clock(h.time)}
        </div>
        <div className="text-base font-semibold">{breach ? "until it breaks out" : "until rescue"}</div>
      </div>

      <div className={cn("absolute inset-x-6", h.touch ? "top-48" : "top-36 sm:top-38")}>
        <Message m={h.message} />
      </div>

      {!h.held && (
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
          {h.taser > 0 ? (
            <div className={cn("h-9 w-9 rounded-full border-2 transition-all duration-150", h.target ? "scale-75 border-volt bg-volt/25" : "border-bone/50")} />
          ) : (
            <div className="h-1.5 w-1.5 rounded-full bg-bone/80" />
          )}
        </div>
      )}

      <div className={cn("absolute inset-x-0 flex justify-center px-4", h.touch ? "bottom-64" : "bottom-28 sm:bottom-16")}>
        <GatePrompt h={h} />
      </div>

      <div className="absolute bottom-5 left-5 flex items-end gap-5">
        <Bodies throws={h.throws} />
        <div className="hidden w-28 sm:block">
          <div className="mb-1 flex justify-between text-sm font-semibold">
            <span>Dive</span>
            {h.taser > 0 && <span className="text-volt">Taser</span>}
          </div>
          <div className="h-1.5 bg-bone/25">
            <div className={cn("h-full", h.dive >= 1 ? "bg-hazard" : "bg-bone/70")} style={{ width: `${h.dive * 100}%` }} />
          </div>
        </div>
      </div>

      <div className={cn("absolute right-5 flex flex-col items-end gap-1", h.touch ? "top-20" : "bottom-5")}>
        {!breach && (
          <div className={cn("text-xl font-bold tabular-nums", h.dist < 12 ? "text-danger" : "text-bone")}>{Math.round(h.dist)} m</div>
        )}
        <canvas ref={map} width={216} height={184} className={cn("bg-ink/60", h.touch ? "w-24" : "w-40 sm:w-52")} aria-label="Facility map" />
      </div>

      {h.touch && <Touch game={game} h={h} />}
    </div>
  );
}

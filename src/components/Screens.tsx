import type { ReactNode } from "react";
import type { Game, Hud, Quality } from "../game/Game";
import { cn } from "../utils/cn";
import { clock } from "./Hud";

const focus = "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-bone";

export function Primary({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      autoFocus
      onClick={onClick}
      className={cn("h-14 rounded-sm bg-hazard px-9 text-xl font-extrabold text-ink transition-colors hover:bg-bone active:translate-y-px", focus)}
    >
      {children}
    </button>
  );
}
function Secondary({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={cn("h-14 rounded-sm border-2 border-bone/50 px-7 text-xl font-bold text-bone transition-colors hover:border-bone hover:bg-bone hover:text-ink", focus)}
    >
      {children}
    </button>
  );
}

function Controls({ touch }: { touch: boolean }) {
  const rows: [string, string][] = touch
    ? [["Stick", "Run"], ["Jump", "Jump, tap again in the air to dive"], ["Seal", "Close the nearest gate"], ["Drag", "Look around"]]
    : [["WASD", "Run"], ["Space", "Jump"], ["Space again", "Dive in mid-air"], ["E", "Seal the nearest gate"], ["Click", "Fire the taser"], ["F", "Torch"]];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 text-base">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="font-extrabold text-hazard">{k}</dt>
          <dd className="text-bone">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function SettingsPanel({ game }: { game: Game }) {
  const s = game.settings;
  const slider = (label: string, v: number, min: number, max: number, set: (n: number) => void) => (
    <label className="grid grid-cols-[7rem_1fr] items-center gap-3">
      <span className="font-semibold">{label}</span>
      <input type="range" min={min} max={max} step={0.05} value={v} onChange={(e) => set(Number(e.target.value))} className={cn("h-6 w-full accent-hazard", focus)} />
    </label>
  );
  return (
    <div className="space-y-2 text-base">
      <div className="grid grid-cols-[7rem_1fr] items-center gap-3">
        <span className="font-semibold">Graphics</span>
        <div className="flex" role="radiogroup" aria-label="Graphics quality">
          {(["low", "medium", "high", "ultra"] as Quality[]).map((q) => (
            <button
              key={q}
              role="radio"
              aria-checked={s.quality === q}
              onClick={() => game.setSettings({ quality: q })}
              className={cn(
                "h-9 flex-1 border-y-2 border-r-2 border-bone/40 px-1 text-sm font-bold capitalize first:border-l-2",
                s.quality === q ? "bg-bone text-ink" : "text-bone hover:bg-bone/20",
                focus,
              )}
            >
              {q}
            </button>
          ))}
        </div>
      </div>
      {slider("Look speed", s.sens, 0.3, 2.5, (sens) => game.setSettings({ sens }))}
      {slider("Volume", s.volume, 0, 1, (volume) => game.setSettings({ volume }))}
    </div>
  );
}

export function Loading({ h }: { h: Hud }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-ink text-bone">
      <div className="w-72">
        <div className="font-stencil text-7xl tabular-nums text-hazard">{Math.max(0, Math.round(13 * (1 - h.progress)))}</div>
        <div className="mt-3 h-1.5 bg-bone/20">
          <div className="h-full bg-hazard transition-[width] duration-200" style={{ width: `${h.progress * 100}%` }} />
        </div>
        <p className="mt-3 text-base">Building the facility</p>
      </div>
    </div>
  );
}

export function Menu({ game, h }: { game: Game; h: Hud }) {
  return (
    <div className="absolute inset-0 overflow-y-auto bg-linear-to-r from-ink/95 via-ink/60 to-transparent text-bone">
      <div className="flex min-h-full max-w-xl flex-col justify-center gap-5 px-6 py-6 sm:px-14">
        <div>
          <h1 className="font-stencil text-[clamp(3.2rem,8vw,6rem)] leading-[0.86] text-bone">
            Thirteen
            <br />
            Seconds
          </h1>
          <p className="mt-4 max-w-md text-lg leading-snug">
            Seal a gate and nobody can open it, not even you. It lifts by itself 13 seconds later. Keep running. The second time it throws you, you die.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-5">
          <Primary onClick={() => game.start()}>Enter the facility</Primary>
          {h.best > 0 && <span className="text-lg font-semibold">Longest run {clock(h.best)}</span>}
        </div>
        <Controls touch={h.touch} />
        <SettingsPanel game={game} />
      </div>
    </div>
  );
}

export function Pause({ game, h }: { game: Game; h: Hud }) {
  return (
    <div className="absolute inset-0 overflow-y-auto bg-ink/85 text-bone">
      <div className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-7 px-6 py-10">
        <h2 className="font-stencil text-6xl">Paused</h2>
        <div className="flex flex-wrap gap-3">
          <Primary onClick={() => game.resume()}>Keep running</Primary>
          <Secondary onClick={() => game.toMenu()}>Quit</Secondary>
        </div>
        <Controls touch={h.touch} />
        <SettingsPanel game={game} />
      </div>
    </div>
  );
}

export function End({ game, h }: { game: Game; h: Hud }) {
  const won = h.phase === "won";
  return (
    <div className={cn("absolute inset-0 flex animate-[fade_.8s_ease-out] flex-col justify-end text-bone", won ? "bg-linear-to-t from-ink/90 to-transparent" : "bg-linear-to-t from-ink via-ink/50 to-transparent")}>
      <div className="flex flex-col gap-6 p-6 sm:p-14">
        <h2 className={cn("font-stencil text-[clamp(3.4rem,11vw,8rem)] leading-[0.86]", won ? "text-go" : "text-danger")}>{won ? "You lived" : "Thrown twice"}</h2>
        <p className="text-xl">
          {won
            ? `Three full minutes, ${h.throws === 0 ? "and it never laid a hand on you." : "and only one throw taken."}`
            : `You lasted ${clock(Math.floor(h.survived))}. Rescue was ${clock(180 - Math.floor(h.survived))} away.`}
        </p>
        <div className="flex flex-wrap gap-3">
          <Primary onClick={() => game.start()}>Run again</Primary>
          <Secondary onClick={() => game.toMenu()}>Main menu</Secondary>
        </div>
      </div>
    </div>
  );
}

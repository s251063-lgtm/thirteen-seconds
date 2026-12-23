import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Hud } from "./components/Hud";
import { End, Loading, Menu, Pause } from "./components/Screens";
import { getGame } from "./game/Game";

let booted: Promise<void> | null = null;

export default function App() {
  const game = getGame();
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const h = useSyncExternalStore(game.subscribe, game.snapshot);

  useEffect(() => {
    host.current?.appendChild(game.canvas);
    booted ??= game.init();
    booted.catch((e) => {
      console.error(e);
      setError(true);
    });
  }, [game]);

  return (
    <main className="fixed inset-0 overflow-hidden bg-ink font-sans">
      <div ref={host} className="absolute inset-0" />
      {error ? (
        <div className="absolute inset-0 grid place-items-center bg-ink p-8 text-center text-xl text-bone">
          <p className="max-w-md">The 3D view could not start. Turn on hardware acceleration in your browser settings, then reload this page.</p>
        </div>
      ) : (
        <>
          {h.phase === "loading" && <Loading h={h} />}
          {h.phase === "menu" && <Menu game={game} h={h} />}
          {(h.phase === "playing" || h.phase === "paused") && <Hud game={game} h={h} />}
          {h.phase === "paused" && <Pause game={game} h={h} />}
          {(h.phase === "dead" || h.phase === "won") && <End game={game} h={h} />}
        </>
      )}
    </main>
  );
}

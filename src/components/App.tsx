import { useState } from "preact/hooks";
import { LaunchGameSession } from "../sources";
import { Game } from "./Game";
import { Launcher } from "./Launcher";

export function App() {
  const [selectedSession, setSelectedSession] =
    useState<LaunchGameSession | null>(null);

  return (
    <div class="app-root">
      {selectedSession ? (
        <Game
          game={selectedSession.game}
          source={selectedSession.source}
          onExit={() => setSelectedSession(null)}
        />
      ) : (
        <Launcher onSelectGame={setSelectedSession} />
      )}
    </div>
  );
}

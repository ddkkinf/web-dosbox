import { useCallback, useState } from "preact/hooks";
import { LaunchGameSession } from "../sources";
import {
  detectTouchPrimaryDevice,
  releaseMobileLandscape,
  requestMobileLandscape,
} from "../utils/mobile-orientation";
import { Game } from "./Game";
import { Launcher } from "./Launcher";

export function App() {
  const [selectedSession, setSelectedSession] =
    useState<LaunchGameSession | null>(null);

  const handleSelectGame = useCallback((session: LaunchGameSession) => {
    if (detectTouchPrimaryDevice()) {
      void requestMobileLandscape();
    }
    setSelectedSession(session);
  }, []);

  const handleExitGame = useCallback(() => {
    if (detectTouchPrimaryDevice()) {
      releaseMobileLandscape();
    }
    setSelectedSession(null);
  }, []);

  return (
    <div class="app-root">
      {selectedSession ? (
        <Game
          game={selectedSession.game}
          source={selectedSession.source}
          onExit={handleExitGame}
        />
      ) : (
        <Launcher onSelectGame={handleSelectGame} />
      )}
    </div>
  );
}

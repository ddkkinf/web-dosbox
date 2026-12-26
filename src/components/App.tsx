import { useCallback, useState } from "preact/hooks";
import { getDosCore } from "../cores";
import { LaunchGameSession } from "../sources";
import {
  detectTouchPrimaryDevice,
  releaseMobileLandscape,
  requestMobileLandscape,
} from "../utils/mobile-orientation";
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

  const ActiveCoreComponent = selectedSession
    ? getDosCore(selectedSession.coreId).Component
    : null;

  return (
    <div class="app-root">
      {selectedSession && ActiveCoreComponent ? (
        <ActiveCoreComponent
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

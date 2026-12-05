import { GameConfig } from "../../config/games";

/**
 * Fix 1: Vertical letterbox mouse scale (640x400 viewport inside 640x480 VGA mode, Y=40..439).
 * DOSBox unlocked absolute mouse mode computes `mouse.y = (motion.y / 479) * max_y (439)`.
 * Multiplying raw Y by 479/439 restores exact 1:1 vertical tracking.
 */
export const HIGH_REWARD_VERTICAL_SCALE = 479 / 439;

export function getHighRewardMouseYScale(game: GameConfig): number {
  return game.mouseYScale ?? HIGH_REWARD_VERTICAL_SCALE;
}

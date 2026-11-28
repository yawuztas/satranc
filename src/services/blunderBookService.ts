/**
 * Kişisel Hata Defteri (Personal Blunder Book & True SM-2 Spaced Repetition Service)
 * Delegates persistence through UserRepository so cloud sync (Supabase) can plug in cleanly.
 */
import {
  userRepository,
  type UserBlunderRecord,
  type SaveBlunderInput,
} from './userRepository';
import {
  isDueForReview,
  ALL_MISTAKE_CATEGORIES,
  type MistakeCategory,
} from '../utils/spacedRepetition';

export type BlunderRecord = UserBlunderRecord;
export type { SaveBlunderInput };

export const blunderBookService = {
  getAll(): BlunderRecord[] {
    return userRepository.getBlunders();
  },

  getDue(now: number = Date.now()): BlunderRecord[] {
    return userRepository.getBlunders().filter((b) => isDueForReview(b, now));
  },

  getDueCount(now: number = Date.now()): number {
    return this.getDue(now).length;
  },

  save(blunder: SaveBlunderInput): BlunderRecord {
    return userRepository.saveBlunder(blunder);
  },

  recordAttempt(id: string, success: boolean, solveMs?: number): BlunderRecord | null {
    return userRepository.recordBlunderAttempt(id, success, solveMs);
  },

  delete(id: string): void {
    userRepository.deleteBlunder(id);
  },

  clear(): void {
    userRepository.clearBlunders();
  },

  getCount(): number {
    return userRepository.getBlunders().length;
  },

  getCategoryCounts(): Record<MistakeCategory, number> {
    const counts = {} as Record<MistakeCategory, number>;
    for (const cat of ALL_MISTAKE_CATEGORIES) counts[cat] = 0;
    for (const item of userRepository.getBlunders()) {
      counts[item.category] = (counts[item.category] || 0) + item.occurrenceCount;
    }
    return counts;
  },
};

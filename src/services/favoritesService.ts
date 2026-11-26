const STORAGE_KEY = 'satranc_favorite_openings_v1';

export const favoritesService = {
  getAll(): string[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  },

  isFavorite(openingId: string): boolean {
    return this.getAll().includes(openingId);
  },

  toggle(openingId: string): string[] {
    const current = this.getAll();
    const exists = current.includes(openingId);
    const next = exists
      ? current.filter((id) => id !== openingId)
      : [openingId, ...current];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
    return next;
  },

  getCount(): number {
    return this.getAll().length;
  },
};

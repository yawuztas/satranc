import { userRepository } from './userRepository';

export const favoritesService = {
  getAll(): string[] {
    return userRepository.getFavoriteOpeningIds();
  },

  isFavorite(openingId: string): boolean {
    return this.getAll().includes(openingId);
  },

  toggle(openingId: string): string[] {
    return userRepository.toggleFavoriteOpeningId(openingId);
  },

  getCount(): number {
    return this.getAll().length;
  },
};

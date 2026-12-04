export const PAGE_SIZES_IN = {
  letter: { width: 8.5, height: 11 },
  a4: { width: 210 / 25.4, height: 297 / 25.4 },
} as const;

export type PageSize = keyof typeof PAGE_SIZES_IN;

export const PHOTO_SIDE: number, PHOTO_BYTES: number, THUMBNAIL_SIDE: number, THUMBNAIL_BYTES: number, LOGO_SIDE: number;
export class PhotoError extends Error {}
export type PreparedPhoto = { image: File; thumbnail: File | null };
export function fitInside(width: number, height: number, side: number): { width: number; height: number };
export function preparePhoto(file: File, kind?: "photo" | "banner" | "logo"): Promise<PreparedPhoto>;

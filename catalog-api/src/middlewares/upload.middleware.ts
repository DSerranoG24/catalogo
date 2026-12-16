import multer from "multer";
import { NextFunction, Request, Response } from "express";
import { detectImageMimeType, imageDimensions } from "../utils/image-validation";

const storage = multer.memoryStorage();

/** P-1 (docs/product-photos.md): the panel compresses the photos before sending them (under 300 KB). Anything heavier than this is refused. */
export const PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;
const THUMBNAIL_MAX_BYTES = 150 * 1024, THUMBNAIL_MAX_SIDE = 400;
export const PHOTO_TOO_LARGE_MESSAGE = "La foto pesa más de 1,5 MB. Recarga la página y vuelve a elegirla: el panel la reduce antes de subirla.";

const upload = multer({
  storage,
  limits: {
    fileSize: PHOTO_MAX_BYTES, files: 2,
  },
  fileFilter: (_req, file, cb) => {
    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      return cb(Object.assign(new Error("Tipo de imagen no permitido"), { code: "INVALID_IMAGE_TYPE" }));
    }

    cb(null, true);
  },
});

/** Request of an upload: `file` is the photo, as with multer's single(); `thumbnail`, the small copy that came with it (P-1). */
export type PhotoRequest = Request & { thumbnail?: Buffer };

/**
 * One photo in `image` and, optionally, its thumbnail in `thumbnail` (a panel before P-1 does not send it). A thumbnail that is not an image of
 * the same type, of up to 400 px and 150 KB, is ignored: the lists show the photo until the script of docs/product-photos.md creates it.
 */
export function uploadPhoto(req: PhotoRequest, res: Response, next: NextFunction) {
  upload.fields([{ name: "image", maxCount: 1 }, { name: "thumbnail", maxCount: 1 }])(req, res, (error: unknown) => {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).set("Cache-Control", "private, no-store").json({ success: false, error: "IMAGE_TOO_LARGE", message: PHOTO_TOO_LARGE_MESSAGE });
    }
    if (error) return next(error);
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    req.file = files?.image?.[0];
    const thumbnail = files?.thumbnail?.[0]?.buffer;
    if (req.file && thumbnail && thumbnail.length <= THUMBNAIL_MAX_BYTES && detectImageMimeType(thumbnail) === req.file.mimetype) {
      const size = imageDimensions(thumbnail);
      if (size && Math.max(size.width, size.height) <= THUMBNAIL_MAX_SIDE) req.thumbnail = thumbnail;
    }
    next();
  });
}

export function validateImageContent(req: Request, res: Response, next: NextFunction) {
  if (!req.file) return next();

  if (detectImageMimeType(req.file.buffer) !== req.file.mimetype) {
    return res.status(400).json({
      success: false,
      error: "INVALID_IMAGE_CONTENT",
      message: "El contenido del archivo no coincide con su tipo de imagen.",
    });
  }

  next();
}

export function validateBannerDimensions(req: Request, res: Response, next: NextFunction) {
  if (!req.file) return next();
  const size = imageDimensions(req.file.buffer);
  if (!size || Math.max(size.width, size.height) > 2400) {
    return res.status(400).json({ success: false, error: "INVALID_BANNER_DIMENSIONS", message: "La imagen debe ser válida y medir como máximo 2400 px en su lado mayor." });
  }
  next();
}
